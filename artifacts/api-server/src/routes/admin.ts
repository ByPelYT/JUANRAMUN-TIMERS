import { Router, type IRouter, type Request, type Response } from "express";
import { supabase, throwOnSupabaseError, type DayIssueRow } from "@workspace/db";
import {
  createAdminToken,
  decryptPassword,
  encryptPassword,
  fingerprintPassword,
  hashPassword,
  isCommitteeId,
  verifyAdminBootstrapPassword,
} from "../lib/auth";
import {
  clearLoginFailures,
  loginThrottleRemaining,
  recordLoginFailure,
} from "../lib/login-throttle";
import { requireAdminAuth } from "../lib/require-auth";
import {
  addOrReactivateCommitteeDelegation,
  archiveCommitteeDelegation,
  normalizeCommitteeCountryName,
} from "../data/committee-organization";
import { initialCommittees, type CommitteeId } from "../data/mun-rosters";
import { getCommitteeTimerResponse } from "./committee";
import {
  rollbackCommitteeAuthAccount,
  upsertCommitteeAuthAccount,
} from "../lib/supabase-auth";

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
  const sessionsResult = await supabase
    .from("committee_sessions")
    .select("committee_id,session_id,started_at,last_seen_at");
  throwOnSupabaseError(sessionsResult.error, "Unable to load committee sessions");
  const sessions = sessionsResult.data;
  if (!sessions) {
    throw new Error("Supabase returned no committee session data.");
  }
  const sessionByCommittee = new Map(
    sessions.map((session) => [session.committee_id, session]),
  );
  const committees = await Promise.all(
    initialCommittees.map(async ({ id, abbreviation, name }) => {
      const session = sessionByCommittee.get(id);
      const timer = await getCommitteeTimerResponse(id);
      let speakerCountry: string | null = null;
      if (timer.speakerDelegationId !== null) {
        const speakerResult = await supabase
          .from("committee_delegations")
          .select("country")
          .eq("id", timer.speakerDelegationId)
          .maybeSingle();
        throwOnSupabaseError(
          speakerResult.error,
          "Unable to load current speaker country",
        );
        speakerCountry = speakerResult.data?.country ?? null;
      }
      return {
        id,
        abbreviation,
        name,
        active: Boolean(session?.session_id),
        sessionId: session?.session_id ?? null,
        sessionStartedAt: session?.started_at ?? null,
        lastSeenAt: session?.last_seen_at ?? null,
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
    const sessionResult = await supabase
      .from("committee_sessions")
      .update({
        session_id: null,
        last_seen_at: new Date().toISOString(),
      })
      .eq("committee_id", committeeId)
      .eq("session_id", sessionId)
      .select("committee_id")
      .maybeSingle();
    throwOnSupabaseError(sessionResult.error, "Unable to release committee session");
    res.json({ committeeId, released: Boolean(sessionResult.data) });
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
    const result = await supabase
      .from("committee_delegations")
      .select("id,country,notes")
      .eq("committee_id", committeeId)
      .eq("is_active", true)
      .order("country", { ascending: true });
    throwOnSupabaseError(result.error, "Unable to load committee delegations");
    res.json({ committeeId, delegations: result.data });
  },
);

router.get(
  "/admin/committees/:committeeId/archived-delegations",
  requireAdminAuth,
  async (req, res) => {
    const committeeId = readCommitteeId(req.params.committeeId);
    if (!committeeId) {
      res.status(404).json({ error: "Committee not found." });
      return;
    }
    const result = await supabase
      .from("committee_delegations")
      .select("id,country,notes")
      .eq("committee_id", committeeId)
      .eq("is_active", false)
      .order("archived_at", { ascending: false });
    throwOnSupabaseError(result.error, "Unable to load archived committee delegations");
    res.json({ committeeId, delegations: result.data });
  },
);

router.delete(
  "/admin/committees/:committeeId/delegations/:delegationId",
  requireAdminAuth,
  async (req, res) => {
    const committeeId = readCommitteeId(req.params.committeeId);
    const delegationId = readPositiveInteger(req.params.delegationId);
    if (!committeeId) {
      res.status(404).json({ error: "Committee not found." });
      return;
    }
    if (!delegationId) {
      res.status(400).json({ error: "Invalid delegation." });
      return;
    }

    const archived = await archiveCommitteeDelegation(
      async (args) => await supabase.rpc("mun_archive_committee_delegation", args),
      committeeId,
      delegationId,
    );
    if (!archived) {
      res.status(404).json({ error: "Delegation not found in this committee." });
      return;
    }
    res.json({ committeeId, delegationId, archived: true });
  },
);

router.post(
  "/admin/committees/:committeeId/delegations",
  requireAdminAuth,
  async (req, res) => {
    const committeeId = readCommitteeId(req.params.committeeId);
    if (!committeeId) {
      res.status(404).json({ error: "Committee not found." });
      return;
    }
    const country = normalizeCommitteeCountryName(
      readBodyObject(req.body)?.country,
    );
    if (!country) {
      res.status(400).json({
        error: "Country must contain 1–100 characters after trimming.",
      });
      return;
    }

    const result = await addOrReactivateCommitteeDelegation(
      async (args) =>
        await supabase.rpc("mun_add_or_reactivate_committee_delegation", args),
      committeeId,
      country,
    );
    if (result.status === "duplicate") {
      res.status(409).json({
        error: "This country is already active in the selected committee.",
      });
      return;
    }
    res.status(result.status === "created" ? 201 : 200).json({
      committeeId,
      delegation: result.delegation,
      reactivated: result.status === "reactivated",
    });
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
    const result = await supabase
      .from("committee_delegations")
      .update({ notes: note, updated_at: new Date().toISOString() })
      .eq("id", delegationId)
      .eq("committee_id", committeeId)
      .select("id,country,notes")
      .maybeSingle();
    throwOnSupabaseError(result.error, "Unable to save delegation note");
    const delegation = result.data;
    if (!delegation) {
      res.status(404).json({ error: "Delegation not found in this committee." });
      return;
    }
    res.json(delegation);
  },
);

router.get("/admin/days", requireAdminAuth, async (_req, res) => {
  const result = await supabase
    .from("conference_days")
    .select("id,day_number,label,created_at")
    .order("day_number", { ascending: true });
  throwOnSupabaseError(result.error, "Unable to load conference days");
  res.json({ days: result.data ?? [] });
});

router.post("/admin/days", requireAdminAuth, async (req, res) => {
  const body = readBodyObject(req.body);
  const label =
    typeof body?.label === "string" ? body.label.trim().slice(0, 60) : "";
  if (!label) {
    res.status(400).json({ error: "A day label is required." });
    return;
  }
  const lastResult = await supabase
    .from("conference_days")
    .select("day_number")
    .order("day_number", { ascending: false })
    .limit(1);
  throwOnSupabaseError(lastResult.error, "Unable to determine the next day");
  const nextDay = (lastResult.data?.[0]?.day_number ?? 0) + 1;
  if (nextDay > 3) {
    res.status(409).json({ error: "The conference has exactly three days." });
    return;
  }
  const insert = await supabase
    .from("conference_days")
    .insert({ day_number: nextDay, label })
    .select("id,day_number,label,created_at")
    .single();
  throwOnSupabaseError(insert.error, "Unable to add conference day");
  res.status(201).json(insert.data);
});

router.get("/admin/attendance", requireAdminAuth, async (req, res) => {
  const dayId = readQueryInteger(req.query.dayId, 0, 1000000);
  if (!dayId) {
    res.status(400).json({ error: "A valid day is required." });
    return;
  }
  const dayResult = await supabase
    .from("conference_days")
    .select("id")
    .eq("id", dayId)
    .in("day_number", [1, 2, 3])
    .maybeSingle();
  throwOnSupabaseError(dayResult.error, "Unable to validate conference day");
  if (!dayResult.data) {
    res.status(400).json({ error: "Select conference day 1, 2, or 3." });
    return;
  }
  const result = await supabase
    .from("delegation_attendance")
    .select("id,committee_id,delegation_id,day_id,status,updated_at,created_at")
    .eq("day_id", dayId);
  throwOnSupabaseError(result.error, "Unable to load attendance");
  res.json({ dayId, attendance: result.data ?? [] });
});

router.put("/admin/attendance", requireAdminAuth, async (req, res) => {
  const body = readBodyObject(req.body);
  const dayId =
    typeof body?.dayId === "number" && Number.isSafeInteger(body.dayId)
      ? body.dayId
      : null;
  const committeeId =
    typeof body?.committeeId === "string" && isCommitteeId(body.committeeId)
      ? body.committeeId
      : null;
  const delegationId =
    typeof body?.delegationId === "number" &&
    Number.isSafeInteger(body.delegationId)
      ? body.delegationId
      : null;
  const status =
    typeof body?.status === "string" &&
    ["present", "absent", "late", "excused"].includes(body.status)
      ? body.status as "present" | "absent" | "late" | "excused"
      : null;
  if (!dayId || !committeeId || !delegationId || !status) {
    res.status(400).json({ error: "Invalid attendance record." });
    return;
  }
  const [dayResult, delegation] = await Promise.all([
    supabase
      .from("conference_days")
      .select("id")
      .eq("id", dayId)
      .in("day_number", [1, 2, 3])
      .maybeSingle(),
    supabase
      .from("committee_delegations")
      .select("id")
      .eq("id", delegationId)
      .eq("committee_id", committeeId)
      .eq("is_active", true)
      .maybeSingle(),
  ]);
  throwOnSupabaseError(dayResult.error, "Unable to validate conference day");
  throwOnSupabaseError(delegation.error, "Unable to validate delegation");
  if (!dayResult.data) {
    res.status(400).json({ error: "Select conference day 1, 2, or 3." });
    return;
  }
  if (!delegation.data) {
    res.status(404).json({ error: "Delegation not found in this committee." });
    return;
  }
  const now = new Date().toISOString();
  const result = await supabase
    .from("delegation_attendance")
    .upsert(
      {
        committee_id: committeeId,
        delegation_id: delegationId,
        day_id: dayId,
        status,
        updated_at: now,
      },
      { onConflict: "committee_id,delegation_id,day_id" },
    )
    .select("id,committee_id,delegation_id,day_id,status,updated_at,created_at")
    .single();
  throwOnSupabaseError(result.error, "Unable to save attendance");
  res.json(result.data);
});

router.get("/admin/issues", requireAdminAuth, async (req, res) => {
  const dayId = readQueryInteger(req.query.dayId, 0, 1000000);
  if (!dayId) {
    res.status(400).json({ error: "A valid day is required." });
    return;
  }
  const result = await supabase
    .from("day_issues")
    .select("id,day_id,committee_id,title,description,severity,resolved,created_at,updated_at")
    .eq("day_id", dayId)
    .order("created_at", { ascending: false });
  throwOnSupabaseError(result.error, "Unable to load day issues");
  res.json({ dayId, issues: result.data ?? [] });
});

router.post("/admin/issues", requireAdminAuth, async (req, res) => {
  const body = readBodyObject(req.body);
  const dayId =
    typeof body?.dayId === "number" && Number.isSafeInteger(body.dayId)
      ? body.dayId
      : null;
  const title =
    typeof body?.title === "string" ? body.title.trim().slice(0, 160) : "";
  const description =
    typeof body?.description === "string" ? body.description.slice(0, 3000) : "";
  const severity =
    typeof body?.severity === "string" &&
    ["low", "medium", "high"].includes(body.severity)
      ? body.severity as "low" | "medium" | "high"
      : null;
  const committeeId =
    typeof body?.committeeId === "string" && isCommitteeId(body.committeeId)
      ? body.committeeId
      : null;
  if (!dayId || !title || !severity) {
    res.status(400).json({ error: "Issue day, title, and severity are required." });
    return;
  }
  const insert = await supabase
    .from("day_issues")
    .insert({
      day_id: dayId,
      committee_id: committeeId,
      title,
      description,
      severity,
      resolved: false,
    })
    .select("id,day_id,committee_id,title,description,severity,resolved,created_at,updated_at")
    .single();
  throwOnSupabaseError(insert.error, "Unable to create issue");
  res.status(201).json(insert.data);
});

router.put("/admin/issues/:issueId", requireAdminAuth, async (req, res) => {
  const issueId = readPositiveInteger(req.params.issueId);
  const body = readBodyObject(req.body);
  if (!issueId) {
    res.status(404).json({ error: "Issue not found." });
    return;
  }
  const update: Partial<DayIssueRow> = { updated_at: new Date().toISOString() };
  if (typeof body?.title === "string") {
    const title = body.title.trim();
    if (!title || title.length > 160) {
      res.status(400).json({ error: "Issue title must contain 1–160 characters." });
      return;
    }
    update.title = title;
  }
  if (typeof body?.description === "string") {
    if (body.description.length > 3000) {
      res.status(400).json({ error: "Issue description is too long." });
      return;
    }
    update.description = body.description;
  }
  if (typeof body?.severity === "string") {
    if (!["low", "medium", "high"].includes(body.severity)) {
      res.status(400).json({ error: "Invalid issue severity." });
      return;
    }
    update.severity = body.severity as "low" | "medium" | "high";
  }
  if (typeof body?.resolved === "boolean") update.resolved = body.resolved;
  if ("committeeId" in (body ?? {})) {
    const committeeId = body?.committeeId;
    if (committeeId !== null && (typeof committeeId !== "string" || !isCommitteeId(committeeId))) {
      res.status(400).json({ error: "Invalid committee association." });
      return;
    }
    update.committee_id = committeeId;
  }
  const result = await supabase
    .from("day_issues")
    .update(update)
    .eq("id", issueId)
    .select("id,day_id,committee_id,title,description,severity,resolved,created_at,updated_at")
    .maybeSingle();
  throwOnSupabaseError(result.error, "Unable to update issue");
  if (!result.data) {
    res.status(404).json({ error: "Issue not found." });
    return;
  }
  res.json(result.data);
});

router.get("/admin/interventions", requireAdminAuth, async (req, res) => {
  const dayId = readQueryInteger(req.query.dayId, 0, 1000000);
  if (!dayId) {
    res.status(400).json({ error: "Select conference day 1, 2, or 3." });
    return;
  }
  const dayResult = await supabase
    .from("conference_days")
    .select("id")
    .eq("id", dayId)
    .in("day_number", [1, 2, 3])
    .maybeSingle();
  throwOnSupabaseError(dayResult.error, "Unable to validate conference day");
  if (!dayResult.data) {
    res.status(400).json({ error: "Select conference day 1, 2, or 3." });
    return;
  }
  const offset = readQueryInteger(req.query.offset, 0, 1000000);
  const limit = readQueryInteger(req.query.limit, 100, 100);
  let query = supabase
    .from("committee_interventions")
    .select("id,committee_id,delegation_id,status,started_at,resumed_at,ended_at,duration_seconds", { count: "exact" })
    .order("started_at", { ascending: false })
    .order("id", { ascending: false })
    .eq("day_id", dayId)
    .range(offset, offset + limit - 1);
  const result = await query;
  throwOnSupabaseError(result.error, "Unable to load interventions");
  const rows = result.data ?? [];
  const ids = [...new Set(rows.map((row) => row.delegation_id))];
  const countries = new Map<number, string>();
  if (ids.length) {
    const delegations = await supabase
      .from("committee_delegations")
      .select("id,country")
      .in("id", ids);
    throwOnSupabaseError(delegations.error, "Unable to load intervention countries");
    for (const delegation of delegations.data ?? []) {
      countries.set(delegation.id, delegation.country);
    }
  }
  const now = Date.now();
  res.json({
    dayId,
    totalCount: result.count ?? rows.length,
    nextOffset: rows.length === limit ? offset + rows.length : null,
    items: rows.map((row) => ({
      id: row.id,
      committeeId: row.committee_id,
      country: countries.get(row.delegation_id) ?? "Delegación desconocida",
      status: row.status,
      startedAt: row.started_at,
      endedAt: row.ended_at,
      durationSeconds:
        row.duration_seconds +
        (row.status === "running" && row.resumed_at
          ? Math.max(0, Math.floor((now - Date.parse(row.resumed_at)) / 1000))
          : 0),
    })),
  });
});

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
    const hasDayFilter = req.query.dayId !== undefined;
    const dayId = hasDayFilter
      ? readQueryInteger(req.query.dayId, 0, 1000000)
      : null;
    if (hasDayFilter) {
      if (!dayId) {
        res.status(400).json({ error: "Select conference day 1, 2, or 3." });
        return;
      }
      const dayResult = await supabase
        .from("conference_days")
        .select("id")
        .eq("id", dayId)
        .in("day_number", [1, 2, 3])
        .maybeSingle();
      throwOnSupabaseError(dayResult.error, "Unable to validate conference day");
      if (!dayResult.data) {
        res.status(400).json({ error: "Select conference day 1, 2, or 3." });
        return;
      }
    }
    let interventionsQuery = supabase
      .from("committee_interventions")
      .select(
        "id,delegation_id,status,started_at,resumed_at,ended_at,duration_seconds",
      )
      .eq("committee_id", committeeId)
      .order("started_at", { ascending: false })
      .order("id", { ascending: false });
    if (dayId !== null) {
      interventionsQuery = interventionsQuery.eq("day_id", dayId);
    }
    const interventionsResult = await interventionsQuery.range(
      offset,
      offset + limit - 1,
    );
    throwOnSupabaseError(
      interventionsResult.error,
      "Unable to load committee interventions",
    );
    const rows = interventionsResult.data;
    if (!rows) {
      throw new Error("Supabase returned no committee intervention data.");
    }
    const delegationIds = [...new Set(rows.map((row) => row.delegation_id))];
    const countriesByDelegation = new Map<number, string>();
    if (delegationIds.length > 0) {
      const delegationsResult = await supabase
        .from("committee_delegations")
        .select("id,country")
        .in("id", delegationIds);
      throwOnSupabaseError(
        delegationsResult.error,
        "Unable to load intervention countries",
      );
      if (!delegationsResult.data) {
        throw new Error("Supabase returned no intervention country data.");
      }
      for (const delegation of delegationsResult.data) {
        countriesByDelegation.set(delegation.id, delegation.country);
      }
    }
    const now = Date.now();
    const items = rows.map((row) => {
      const country = countriesByDelegation.get(row.delegation_id);
      if (country === undefined) {
        throw new Error(
          `Intervention ${row.id} refers to a missing delegation.`,
        );
      }
      return {
        id: row.id,
        country,
        status: row.status,
        startedAt: row.started_at,
        endedAt: row.ended_at,
        durationSeconds:
          row.duration_seconds +
          (row.status === "running" && row.resumed_at
            ? Math.max(
                0,
                Math.floor((now - Date.parse(row.resumed_at)) / 1000),
              )
            : 0),
      };
    });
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
    const credentialResult = await supabase
      .from("committee_credentials")
      .select("password_ciphertext")
      .eq("committee_id", committeeId)
      .maybeSingle();
    throwOnSupabaseError(
      credentialResult.error,
      "Unable to load committee access code",
    );
    const credential = credentialResult.data;
    if (!credential?.password_ciphertext) {
      res.json({ committeeId, configured: false, password: null });
      return;
    }
    res.json({
      committeeId,
      configured: true,
      password: decryptPassword(credential.password_ciphertext),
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
    const passwordFingerprint = fingerprintPassword(password);
    const existingResult = await supabase
      .from("committee_credentials")
      .select("auth_user_id,password_ciphertext")
      .eq("committee_id", committeeId)
      .maybeSingle();
    throwOnSupabaseError(
      existingResult.error,
      "Unable to load current committee credential",
    );
    const existingCredential = existingResult.data;

    const duplicateResult = await supabase
      .from("committee_credentials")
      .select("committee_id")
      .eq("password_fingerprint", passwordFingerprint)
      .neq("committee_id", committeeId)
      .maybeSingle();
    throwOnSupabaseError(
      duplicateResult.error,
      "Unable to check committee code uniqueness",
    );
    if (duplicateResult.data) {
      res.status(409).json({
        error: "Each committee must have a different access code.",
      });
      return;
    }

    const previousPassword = existingCredential?.password_ciphertext
      ? decryptPassword(existingCredential.password_ciphertext)
      : null;
    const authAccount = await upsertCommitteeAuthAccount(
      committeeId,
      password,
      existingCredential?.auth_user_id ?? null,
    );
    let updated: boolean | null;
    try {
      const passwordUpdate = await supabase.rpc("mun_set_committee_password", {
        p_committee_id: committeeId,
        p_password_hash: passwordHash,
        p_password_ciphertext: passwordCiphertext,
        p_password_fingerprint: passwordFingerprint,
        p_auth_user_id: authAccount.userId,
        p_now: new Date().toISOString(),
      });
      throwOnSupabaseError(
        passwordUpdate.error,
        "Unable to save committee access code",
      );
      updated = passwordUpdate.data;
    } catch (error) {
      await rollbackCommitteeAuthAccount(
        authAccount.userId,
        authAccount.created,
        previousPassword,
      );
      throw error;
    }
    if (!updated) {
      await rollbackCommitteeAuthAccount(
        authAccount.userId,
        authAccount.created,
        previousPassword,
      );
      res.status(409).json({
        error: "Each committee must have a different access code.",
      });
      return;
    }

    res.json({ committeeId, updated: true });
  },
);

export default router;
