import { randomUUID } from "node:crypto";
import { and, asc, eq, sql } from "drizzle-orm";
import {
  Router,
  type IRouter,
  type Request,
  type Response,
} from "express";
import {
  committeeCredentialsTable,
  committeeDelegationsTable,
  committeeSessionsTable,
  committeeTimersTable,
  db,
  interventionsTable,
} from "@workspace/db";
import {
  createCommitteeToken,
  isCommitteeId,
  verifyPassword,
} from "../lib/auth";
import {
  clearLoginFailures,
  loginThrottleRemaining,
  recordLoginFailure,
} from "../lib/login-throttle";
import {
  getAuthClaims,
  requireCommitteeAuth,
} from "../lib/require-auth";
import type { CommitteeId } from "../data/mun-rosters";

const router: IRouter = Router();

function getCommitteeId(value: string | string[] | undefined): CommitteeId | null {
  return typeof value === "string" && isCommitteeId(value) ? value : null;
}

function loginThrottleKey(req: Request, committeeId: string): string {
  return `${req.ip || "unknown"}:committee:${committeeId}`;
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

function readPassword(body: unknown): string | null {
  if (!body || typeof body !== "object" || !("password" in body)) {
    return null;
  }
  return typeof body.password === "string" ? body.password : null;
}

function committeeClaims(
  res: Response,
  committeeId: CommitteeId,
): Extract<ReturnType<typeof getAuthClaims>, { role: "committee" }> | null {
  const claims = getAuthClaims(res);
  return claims.role === "committee" && claims.committeeId === committeeId
    ? claims
    : null;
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

router.post("/committees/:committeeId/login", async (req, res) => {
  const committeeId = getCommitteeId(req.params.committeeId);
  const password = readPassword(req.body);
  if (!committeeId) {
    res.status(404).json({ error: "Committee not found." });
    return;
  }
  if (!password || password.length > 128) {
    res.status(400).json({ error: "Enter a valid committee access code." });
    return;
  }

  const throttleKey = loginThrottleKey(req, committeeId);
  if (rejectIfThrottled(throttleKey, res)) {
    return;
  }

  const [credential] = await db
    .select({
      passwordHash: committeeCredentialsTable.passwordHash,
      version: committeeCredentialsTable.version,
    })
    .from(committeeCredentialsTable)
    .where(eq(committeeCredentialsTable.committeeId, committeeId))
    .limit(1);

  if (!credential || !verifyPassword(password, credential.passwordHash)) {
    recordLoginFailure(throttleKey);
    if (rejectIfThrottled(throttleKey, res)) {
      return;
    }
    res.status(401).json({ error: "Invalid committee or access code." });
    return;
  }

  const sessionId = randomUUID();
  const now = new Date();
  const acquisition = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${committeeId}))`);
    const [currentCredential] = await tx
      .select({
        passwordHash: committeeCredentialsTable.passwordHash,
        version: committeeCredentialsTable.version,
      })
      .from(committeeCredentialsTable)
      .where(eq(committeeCredentialsTable.committeeId, committeeId))
      .limit(1);
    if (
      !currentCredential ||
      currentCredential.version !== credential.version ||
      currentCredential.passwordHash !== credential.passwordHash
    ) {
      return "credential-changed";
    }

    const [activeSession] = await tx
      .select({ sessionId: committeeSessionsTable.sessionId })
      .from(committeeSessionsTable)
      .where(eq(committeeSessionsTable.committeeId, committeeId))
      .limit(1);
    if (activeSession?.sessionId) {
      return "occupied";
    }

    await tx
      .insert(committeeSessionsTable)
      .values({
        committeeId,
        sessionId,
        startedAt: now,
        lastSeenAt: now,
      })
      .onConflictDoUpdate({
        target: committeeSessionsTable.committeeId,
        set: { sessionId, startedAt: now, lastSeenAt: now },
      });
    return "acquired";
  });

  if (acquisition !== "acquired") {
    res.status(409).json({
      error:
        acquisition === "occupied"
          ? "This committee is already active on another device."
          : "The committee access code changed. Please try again.",
    });
    return;
  }

  clearLoginFailures(throttleKey);
  res.json(
    createCommitteeToken(
      committeeId,
      credential.version,
      sessionId,
    ),
  );
});

router.post(
  "/committees/:committeeId/logout",
  requireCommitteeAuth,
  async (req, res) => {
    const committeeId = getCommitteeId(req.params.committeeId);
    if (!committeeId) {
      res.status(404).json({ error: "Committee not found." });
      return;
    }
    const claims = committeeClaims(res, committeeId);
    if (!claims) {
      res.status(403).json({ error: "This session cannot access that committee." });
      return;
    }

    await db
      .update(committeeSessionsTable)
      .set({ sessionId: null, lastSeenAt: new Date() })
      .where(
        and(
          eq(committeeSessionsTable.committeeId, committeeId),
          eq(committeeSessionsTable.sessionId, claims.sessionId),
        ),
      );
    res.json({ signedOut: true });
  },
);

router.post(
  "/committees/:committeeId/heartbeat",
  requireCommitteeAuth,
  (req, res) => {
    const committeeId = getCommitteeId(req.params.committeeId);
    const claims = committeeId ? committeeClaims(res, committeeId) : null;
    if (!committeeId || !claims) {
      res.status(403).json({ error: "This session cannot access that committee." });
      return;
    }
    res.json({ committeeId, lastSeenAt: new Date().toISOString() });
  },
);

router.get(
  "/committees/:committeeId/delegations",
  requireCommitteeAuth,
  async (req, res) => {
    const committeeId = getCommitteeId(req.params.committeeId);
    if (!committeeId || !committeeClaims(res, committeeId)) {
      res.status(403).json({ error: "This session cannot access that committee." });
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
  "/committees/:committeeId/delegations/:delegationId/note",
  requireCommitteeAuth,
  async (req, res) => {
    const committeeId = getCommitteeId(req.params.committeeId);
    const delegationId = readPositiveInteger(req.params.delegationId);
    if (!committeeId || !committeeClaims(res, committeeId)) {
      res.status(403).json({ error: "This session cannot access that committee." });
      return;
    }
    const body = readBodyObject(req.body);
    const note = body?.note;
    if (typeof note !== "string" || note.length > 3000) {
      res.status(400).json({ error: "Notes must be 0–3000 characters long." });
      return;
    }
    if (!delegationId) {
      res.status(400).json({ error: "Invalid delegation." });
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

async function readAndFinalizeTimer(committeeId: CommitteeId) {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${committeeId}))`);
    const [timer] = await tx
      .select()
      .from(committeeTimersTable)
      .where(eq(committeeTimersTable.committeeId, committeeId))
      .limit(1);
    if (!timer) {
      throw new Error(`Timer state is missing for committee ${committeeId}.`);
    }

    const now = new Date();
    if (
      timer.status !== "running" ||
      !timer.deadlineAt ||
      timer.deadlineAt.getTime() > now.getTime()
    ) {
      return timer;
    }

    if (timer.currentInterventionId) {
      const [intervention] = await tx
        .select()
        .from(interventionsTable)
        .where(eq(interventionsTable.id, timer.currentInterventionId))
        .limit(1);
      if (intervention?.status === "running" && intervention.resumedAt) {
        const segment = Math.max(
          0,
          Math.floor(
            (timer.deadlineAt.getTime() -
              intervention.resumedAt.getTime()) /
              1000,
          ),
        );
        await tx
          .update(interventionsTable)
          .set({
            status: "finished",
            resumedAt: null,
            endedAt: timer.deadlineAt,
            durationSeconds: intervention.durationSeconds + segment,
          })
          .where(eq(interventionsTable.id, intervention.id));
      }
    }

    const [finished] = await tx
      .update(committeeTimersTable)
      .set({
        status: "finished",
        remainingSeconds: 0,
        deadlineAt: null,
        currentInterventionId: null,
        updatedAt: now,
      })
      .where(eq(committeeTimersTable.committeeId, committeeId))
      .returning();
    if (!finished) {
      throw new Error(`Unable to finalize timer for committee ${committeeId}.`);
    }
    return finished;
  });
}

export async function getCommitteeTimerResponse(committeeId: CommitteeId) {
  const timer = await readAndFinalizeTimer(committeeId);
  const remainingSeconds =
    timer.status === "running" && timer.deadlineAt
      ? Math.max(
          0,
          Math.ceil((timer.deadlineAt.getTime() - Date.now()) / 1000),
        )
      : timer.remainingSeconds;
  let speakerDelegationId: number | null = null;
  if (timer.currentInterventionId) {
    const [intervention] = await db
      .select({ delegationId: interventionsTable.delegationId })
      .from(interventionsTable)
      .where(eq(interventionsTable.id, timer.currentInterventionId))
      .limit(1);
    speakerDelegationId = intervention?.delegationId ?? null;
  }
  return {
    committeeId,
    durationSeconds: timer.durationSeconds,
    remainingSeconds,
    status: timer.status,
    deadlineAt: timer.deadlineAt?.toISOString() ?? null,
    speakerDelegationId,
    updatedAt: timer.updatedAt.toISOString(),
  };
}

router.get(
  "/committees/:committeeId/timer",
  requireCommitteeAuth,
  async (req, res) => {
    const committeeId = getCommitteeId(req.params.committeeId);
    if (!committeeId || !committeeClaims(res, committeeId)) {
      res.status(403).json({ error: "This session cannot access that committee." });
      return;
    }
    res.json(await getCommitteeTimerResponse(committeeId));
  },
);

router.put(
  "/committees/:committeeId/timer",
  requireCommitteeAuth,
  async (req, res) => {
    const committeeId = getCommitteeId(req.params.committeeId);
    if (!committeeId || !committeeClaims(res, committeeId)) {
      res.status(403).json({ error: "This session cannot access that committee." });
      return;
    }
    const body = readBodyObject(req.body);
    const action = body?.action;
    if (
      action !== "start" &&
      action !== "pause" &&
      action !== "reset" &&
      action !== "set-duration"
    ) {
      res.status(400).json({ error: "Invalid timer action." });
      return;
    }

    const delegationId =
      typeof body?.delegationId === "number" &&
      Number.isSafeInteger(body.delegationId) &&
      body.delegationId > 0
        ? body.delegationId
        : null;
    const durationSeconds = body?.durationSeconds;
    if (
      action === "set-duration" &&
      (typeof durationSeconds !== "number" ||
        !Number.isSafeInteger(durationSeconds) ||
        durationSeconds < 0 ||
        durationSeconds > 359999)
    ) {
      res.status(400).json({ error: "Timer duration must be from 0 to 359999 seconds." });
      return;
    }

    const normalizedDurationSeconds =
      typeof durationSeconds === "number" ? durationSeconds : null;
    await readAndFinalizeTimer(committeeId);
    const actionError = await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${committeeId}))`);
      const [timer] = await tx
        .select()
        .from(committeeTimersTable)
        .where(eq(committeeTimersTable.committeeId, committeeId))
        .limit(1);
      if (!timer) {
        throw new Error(`Timer state is missing for committee ${committeeId}.`);
      }
      const now = new Date();

      if (action === "start") {
        if (timer.status === "running") {
          return;
        }
        if (timer.status === "paused" && timer.currentInterventionId) {
          await tx
            .update(interventionsTable)
            .set({ status: "running", resumedAt: now })
            .where(eq(interventionsTable.id, timer.currentInterventionId));
          await tx
            .update(committeeTimersTable)
            .set({
              status: "running",
              deadlineAt: new Date(
                now.getTime() + timer.remainingSeconds * 1000,
              ),
              updatedAt: now,
            })
            .where(eq(committeeTimersTable.committeeId, committeeId));
          return;
        }
        if (!delegationId) {
          return {
            status: 400,
            error: "Select a country before starting a speech.",
          };
        }
        const [delegation] = await tx
          .select({ id: committeeDelegationsTable.id })
          .from(committeeDelegationsTable)
          .where(
            and(
              eq(committeeDelegationsTable.id, delegationId),
              eq(committeeDelegationsTable.committeeId, committeeId),
            ),
          )
          .limit(1);
        if (!delegation) {
          return {
            status: 400,
            error: "Select a country from this committee.",
          };
        }
        const baseSeconds =
          timer.status === "idle" || timer.status === "finished"
            ? timer.durationSeconds
            : timer.remainingSeconds;
        const [intervention] = await tx
          .insert(interventionsTable)
          .values({
            committeeId,
            delegationId,
            status: baseSeconds > 0 ? "running" : "finished",
            startedAt: now,
            resumedAt: baseSeconds > 0 ? now : null,
            endedAt: baseSeconds > 0 ? null : now,
          })
          .returning({ id: interventionsTable.id });
        if (!intervention) {
          throw new Error("Unable to create the speaking log.");
        }
        await tx
          .update(committeeTimersTable)
          .set({
            status: baseSeconds > 0 ? "running" : "finished",
            remainingSeconds: baseSeconds,
            deadlineAt:
              baseSeconds > 0
                ? new Date(now.getTime() + baseSeconds * 1000)
                : null,
            currentInterventionId:
              baseSeconds > 0 ? intervention.id : null,
            updatedAt: now,
          })
          .where(eq(committeeTimersTable.committeeId, committeeId));
        return;
      }

      if (action === "pause") {
        if (timer.status !== "running" || !timer.deadlineAt) {
          return;
        }
        const remaining = Math.max(
          0,
          Math.ceil((timer.deadlineAt.getTime() - now.getTime()) / 1000),
        );
        const intervention = timer.currentInterventionId
          ? (
              await tx
                .select()
                .from(interventionsTable)
                .where(
                  eq(interventionsTable.id, timer.currentInterventionId),
                )
                .limit(1)
            )[0]
          : undefined;
        const elapsed = intervention?.resumedAt
          ? Math.max(
              0,
              Math.floor(
                (Math.min(now.getTime(), timer.deadlineAt.getTime()) -
                  intervention.resumedAt.getTime()) /
                  1000,
              ),
            )
          : 0;

        if (remaining === 0) {
          if (intervention) {
            await tx
              .update(interventionsTable)
              .set({
                status: "finished",
                resumedAt: null,
                endedAt: timer.deadlineAt,
                durationSeconds: intervention.durationSeconds + elapsed,
              })
              .where(eq(interventionsTable.id, intervention.id));
          }
          await tx
            .update(committeeTimersTable)
            .set({
              status: "finished",
              remainingSeconds: 0,
              deadlineAt: null,
              currentInterventionId: null,
              updatedAt: now,
            })
            .where(eq(committeeTimersTable.committeeId, committeeId));
          return;
        }
        if (intervention) {
          await tx
            .update(interventionsTable)
            .set({
              status: "paused",
              resumedAt: null,
              durationSeconds: intervention.durationSeconds + elapsed,
            })
            .where(eq(interventionsTable.id, intervention.id));
        }
        await tx
          .update(committeeTimersTable)
          .set({
            status: "paused",
            remainingSeconds: remaining,
            deadlineAt: null,
            updatedAt: now,
          })
          .where(eq(committeeTimersTable.committeeId, committeeId));
        return;
      }

      if (action === "reset") {
        if (timer.currentInterventionId) {
          const [intervention] = await tx
            .select()
            .from(interventionsTable)
            .where(eq(interventionsTable.id, timer.currentInterventionId))
            .limit(1);
          if (intervention) {
            const elapsed = intervention.resumedAt
              ? Math.max(
                  0,
                  Math.floor((now.getTime() - intervention.resumedAt.getTime()) / 1000),
                )
              : 0;
            await tx
              .update(interventionsTable)
              .set({
                status: "cancelled",
                resumedAt: null,
                endedAt: now,
                durationSeconds: intervention.durationSeconds + elapsed,
              })
              .where(eq(interventionsTable.id, intervention.id));
          }
        }
        await tx
          .update(committeeTimersTable)
          .set({
            status: "idle",
            remainingSeconds: timer.durationSeconds,
            deadlineAt: null,
            currentInterventionId: null,
            updatedAt: now,
          })
          .where(eq(committeeTimersTable.committeeId, committeeId));
        return;
      }

      if (timer.status === "running") {
        return {
          status: 409,
          error: "Pause the timer before editing its length.",
        };
      }
      if (normalizedDurationSeconds === null) {
        throw new Error("Validated timer duration is unexpectedly missing.");
      }
      if (timer.currentInterventionId) {
        await tx
          .update(interventionsTable)
          .set({ status: "cancelled", endedAt: now, resumedAt: null })
          .where(eq(interventionsTable.id, timer.currentInterventionId));
      }
      await tx
        .update(committeeTimersTable)
        .set({
          durationSeconds: normalizedDurationSeconds,
          remainingSeconds: normalizedDurationSeconds,
          status: "idle",
          deadlineAt: null,
          currentInterventionId: null,
          updatedAt: now,
        })
        .where(eq(committeeTimersTable.committeeId, committeeId));
      return null;
    });
    if (actionError) {
      res.status(actionError.status).json({ error: actionError.error });
      return;
    }
    res.json(await getCommitteeTimerResponse(committeeId));
  },
);

export default router;
