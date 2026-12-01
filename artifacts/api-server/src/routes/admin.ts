import { and, asc, desc, eq, sql } from "drizzle-orm";
import { Router, type IRouter, type Request, type Response } from "express";
import {
  committeeCredentialsTable,
  committeeDelegationsTable,
  committeeSessionsTable,
  committeesTable,
  db,
  interventionsTable,
} from "@workspace/db";
import {
  createAdminToken,
  decryptPassword,
  encryptPassword,
  hashPassword,
  isCommitteeId,
  passwordUsedByOtherCommittee,
  verifyAdminBootstrapPassword,
} from "../lib/auth";
import {
  clearLoginFailures,
  loginThrottleRemaining,
  recordLoginFailure,
} from "../lib/login-throttle";
import { requireAdminAuth } from "../lib/require-auth";
import { initialCommittees, type CommitteeId } from "../data/mun-rosters";
import { getCommitteeTimerResponse } from "./committee";

const router: IRouter = Router();

function readPassword(body: unknown): string | null {
  if (!body || typeof body !== "object" || !("password" in body)) {
    return null;
  }
  return typeof body.password === "string" ? body.password : null;
}

function getLoginThrottleKey(req: Request): string {
  return `${req.ip || "unknown"}:admin`;
}

function rejectIfThrottled(key: string, res: Response): boolean {
  const retryAfter = loginThrottleRemaining(key);
  if (!retryAfter) {
    return false;
  }
  res.set("Retry-After", String(retryAfter));
  res.status(429).json({ error: "Too many sign-in attempts. Try again later." });
  return true;
}

function readCommitteeId(value: string | string[] | undefined): CommitteeId | null {
  return typeof value === "string" && isCommitteeId(value) ? value : null;
}

function readPositiveInteger(value: string | string[] | undefined): number | null {
  if (typeof value !== "string" || !/^[1-9]\d*$/.test(value)) {
    return null;
  }
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function readBodyObject(body: unknown): Record<string, unknown> | null {
  return body && typeof body === "object" && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : null;
}

function readQueryInteger(value: unknown, fallback: number, max: number): number {
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw !== "string" || !/^\d+$/.test(raw)) {
    return fallback;
  }
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) ? Math.min(parsed, max) : fallback;
}

router.post("/admin/login", (req, res) => {
  const password = readPassword(req.body);
  if (!process.env.MUN_ADMIN_BOOTSTRAP_PASSWORD) {
    res.status(503).json({ error: "Administrator access is not configured." });
    return;
  }

  const throttleKey = getLoginThrottleKey(req);
  if (rejectIfThrottled(throttleKey, res)) {
    return;
  }
  if (
    !password ||
    password.length > 128 ||
    !verifyAdminBootstrapPassword(password)
  ) {
    recordLoginFailure(throttleKey);
    if (rejectIfThrottled(throttleKey, res)) {
      return;
    }
    res.status(401).json({ error: "Invalid administrator password." });
    return;
  }

  clearLoginFailures(throttleKey);
  res.json(createAdminToken());
});

router.get("/admin/dashboard", requireAdminAuth, async (_req, res) => {
  const sessions = await db.select().from(committeeSessionsTable);
  const sessionByCommittee = new Map(
    sessions.map((session) => [session.committeeId, session]),
  );
  const committees = await Promise.all(
    initialCommittees.map(async ({ id, abbreviation, name }) => {
      const session = sessionByCommittee.get(id);
      const timer = await getCommitteeTimerResponse(id);
      let speakerCountry: string | null = null;
      if (timer.speakerDelegationId !== null) {
        const [speaker] = await db
          .select({ country: committeeDelegationsTable.country })
          .from(committeeDelegationsTable)
          .where(eq(committeeDelegationsTable.id, timer.speakerDelegationId))
          .limit(1);
        speakerCountry = speaker?.country ?? null;
      }
      return {
        id,
        abbreviation,
        name,
        active: Boolean(session?.sessionId),
        sessionId: session?.sessionId ?? null,
        sessionStartedAt: session?.startedAt?.toISOString() ?? null,
        lastSeenAt: session?.lastSeenAt?.toISOString() ?? null,
        timer: { ...timer, speakerCountry },
      };
    }),
  );
  res.json({ committees });
});

router.delete(
  "/admin/committees/:committeeId/session",
  requireAdminAuth,
  async (req, res) => {
    const committeeId = readCommitteeId(req.params.committeeId);
    if (!committeeId) {
      res.status(404).json({ error: "Committee not found." });
      return;
    }
    const sessionId = readBodyObject(req.body)?.sessionId;
    if (typeof sessionId !== "string" || sessionId.length > 64) {
      res.status(400).json({ error: "The active session id is required." });
      return;
    }
    const [session] = await db
      .update(committeeSessionsTable)
      .set({ sessionId: null, lastSeenAt: new Date() })
      .where(
        and(
          eq(committeeSessionsTable.committeeId, committeeId),
          eq(committeeSessionsTable.sessionId, sessionId),
        ),
      )
      .returning({ committeeId: committeeSessionsTable.committeeId });
    res.json({ committeeId, released: Boolean(session) });
  },
);

router.get(
  "/admin/committees/:committeeId/delegations",
  requireAdminAuth,
  async (req, res) => {
    const committeeId = readCommitteeId(req.params.committeeId);
    if (!committeeId) {
      res.status(404).json({ error: "Committee not found." });
      return;
    }
    const delegations = await db
      .select({
        id: committeeDelegationsTable.id,
        country: committeeDelegationsTable.country,
        notes: committeeDelegationsTable.notes,
      })
      .from(committeeDelegationsTable)
      .where(eq(committeeDelegationsTable.committeeId, committeeId))
      .orderBy(asc(committeeDelegationsTable.country));
    res.json({ committeeId, delegations });
  },
);

router.put(
  "/admin/committees/:committeeId/delegations/:delegationId/note",
  requireAdminAuth,
  async (req, res) => {
    const committeeId = readCommitteeId(req.params.committeeId);
    const delegationId = readPositiveInteger(req.params.delegationId);
    const note = readBodyObject(req.body)?.note;
    if (!committeeId) {
      res.status(404).json({ error: "Committee not found." });
      return;
    }
    if (!delegationId || typeof note !== "string" || note.length > 3000) {
      res.status(400).json({ error: "Invalid delegation note." });
      return;
    }
    const [delegation] = await db
      .update(committeeDelegationsTable)
      .set({ notes: note, updatedAt: new Date() })
      .where(
        and(
          eq(committeeDelegationsTable.id, delegationId),
          eq(committeeDelegationsTable.committeeId, committeeId),
        ),
      )
      .returning({
        id: committeeDelegationsTable.id,
        country: committeeDelegationsTable.country,
        notes: committeeDelegationsTable.notes,
      });
    if (!delegation) {
      res.status(404).json({ error: "Delegation not found in this committee." });
      return;
    }
    res.json(delegation);
  },
);

router.get(
  "/admin/committees/:committeeId/interventions",
  requireAdminAuth,
  async (req, res) => {
    const committeeId = readCommitteeId(req.params.committeeId);
    if (!committeeId) {
      res.status(404).json({ error: "Committee not found." });
      return;
    }

    await getCommitteeTimerResponse(committeeId);
    const offset = readQueryInteger(req.query.offset, 0, 1000000);
    const limit = readQueryInteger(req.query.limit, 100, 100);
    const rows = await db
      .select({
        id: interventionsTable.id,
        country: committeeDelegationsTable.country,
        status: interventionsTable.status,
        startedAt: interventionsTable.startedAt,
        resumedAt: interventionsTable.resumedAt,
        endedAt: interventionsTable.endedAt,
        durationSeconds: interventionsTable.durationSeconds,
      })
      .from(interventionsTable)
      .innerJoin(
        committeeDelegationsTable,
        eq(interventionsTable.delegationId, committeeDelegationsTable.id),
      )
      .where(eq(interventionsTable.committeeId, committeeId))
      .orderBy(desc(interventionsTable.startedAt), desc(interventionsTable.id))
      .limit(limit)
      .offset(offset);
    const now = Date.now();
    const items = rows.map((row) => ({
      id: row.id,
      country: row.country,
      status: row.status,
      startedAt: row.startedAt.toISOString(),
      endedAt: row.endedAt?.toISOString() ?? null,
      durationSeconds:
        row.durationSeconds +
        (row.status === "running" && row.resumedAt
          ? Math.max(0, Math.floor((now - row.resumedAt.getTime()) / 1000))
          : 0),
    }));
    res.json({
      committeeId,
      items,
      nextOffset: rows.length === limit ? offset + rows.length : null,
    });
  },
);

router.get(
  "/admin/committees/:committeeId/password",
  requireAdminAuth,
  async (req, res) => {
    const committeeId = readCommitteeId(req.params.committeeId);
    if (!committeeId) {
      res.status(404).json({ error: "Committee not found." });
      return;
    }
    const [credential] = await db
      .select({ passwordCiphertext: committeeCredentialsTable.passwordCiphertext })
      .from(committeeCredentialsTable)
      .where(eq(committeeCredentialsTable.committeeId, committeeId))
      .limit(1);
    if (!credential?.passwordCiphertext) {
      res.json({ committeeId, configured: false, password: null });
      return;
    }
    res.json({
      committeeId,
      configured: true,
      password: decryptPassword(credential.passwordCiphertext),
    });
  },
);

router.put(
  "/admin/committees/:committeeId/password",
  requireAdminAuth,
  async (req, res) => {
    const committeeId = readCommitteeId(req.params.committeeId);
    const password = readPassword(req.body);
    if (!committeeId) {
      res.status(404).json({ error: "Committee not found." });
      return;
    }
    if (!password || password.length < 8 || password.length > 128) {
      res.status(400).json({
        error: "Committee access codes must be 8–128 characters long.",
      });
      return;
    }

    const passwordHash = hashPassword(password);
    const passwordCiphertext = encryptPassword(password);
    const updated = await db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext('committee-passwords'))`,
      );
      const existingCredentials = await tx
        .select({
          committeeId: committeeCredentialsTable.committeeId,
          passwordHash: committeeCredentialsTable.passwordHash,
        })
        .from(committeeCredentialsTable);
      if (
        passwordUsedByOtherCommittee(
          password,
          committeeId,
          existingCredentials,
        )
      ) {
        return false;
      }

      await tx
        .insert(committeeCredentialsTable)
        .values({ committeeId, passwordHash, passwordCiphertext })
        .onConflictDoUpdate({
          target: committeeCredentialsTable.committeeId,
          set: {
            passwordHash,
            passwordCiphertext,
            version: sql`${committeeCredentialsTable.version} + 1`,
            updatedAt: new Date(),
          },
        });
      await tx
        .update(committeeSessionsTable)
        .set({ sessionId: null, lastSeenAt: new Date() })
        .where(eq(committeeSessionsTable.committeeId, committeeId));
      return true;
    });
    if (!updated) {
      res.status(409).json({
        error: "Each committee must have a different access code.",
      });
      return;
    }

    res.json({ committeeId, updated: true });
  },
);

export default router;
