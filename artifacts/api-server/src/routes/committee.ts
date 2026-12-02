import { randomUUID } from "node:crypto";
import {
  Router,
  type IRouter,
  type Request,
  type Response,
} from "express";
import { supabase, throwOnSupabaseError } from "@workspace/db";
import {
  createCommitteeToken,
  isCommitteeId,
  verifyPassword,
} from "../lib/auth";
import { verifyCommitteeAuthAccount } from "../lib/supabase-auth";
import {
  clearLoginFailures,
  loginThrottleRemaining,
  recordLoginFailure,
} from "../lib/login-throttle";
import {
  getAuthClaims,
  requireCommitteeAuth,
} from "../lib/require-auth";
import {
  isValidSpeakingOrder,
  normalizeSpeakingOrder,
  readAllianceMemberIds,
} from "../data/committee-organization";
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

function readPositiveInteger(value: unknown): number | null {
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw !== "string" || !/^[1-9]\d*$/.test(raw)) {
    return null;
  }
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function readQueryInteger(value: unknown, fallback: number, max: number): number {
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw !== "string" || !/^\d+$/.test(raw)) {
    return fallback;
  }
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) ? Math.min(parsed, max) : fallback;
}

async function validateAllianceMembers(
  committeeId: CommitteeId,
  delegationIds: readonly number[],
): Promise<boolean> {
  if (delegationIds.length === 0) return true;
  const result = await supabase
    .from("committee_delegations")
    .select("id")
    .eq("committee_id", committeeId)
    .eq("is_active", true)
    .in("id", [...delegationIds]);
  throwOnSupabaseError(result.error, "Unable to validate alliance delegations");
  return (result.data?.length ?? 0) === delegationIds.length;
}

function readBodyObject(body: unknown): Record<string, unknown> | null {
  return body && typeof body === "object" && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : null;
}

function readTimerActionError(
  value: unknown,
): { status: number; error: string } | null {
  if (value === null) {
    return null;
  }
  if (
    value &&
    typeof value === "object" &&
    "status" in value &&
    typeof value.status === "number" &&
    "error" in value &&
    typeof value.error === "string"
  ) {
    return { status: value.status, error: value.error };
  }
  throw new Error("Supabase returned an invalid timer action result.");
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

  const credentialResult = await supabase
    .from("committee_credentials")
    .select("password_hash,version,auth_user_id")
    .eq("committee_id", committeeId)
    .maybeSingle();
  throwOnSupabaseError(
    credentialResult.error,
    "Unable to load committee credentials",
  );
  const credential = credentialResult.data;

  if (!credential || !verifyPassword(password, credential.password_hash)) {
    recordLoginFailure(throttleKey);
    if (rejectIfThrottled(throttleKey, res)) {
      return;
    }
    res.status(401).json({ error: "Invalid committee or access code." });
    return;
  }

  const authValid = await verifyCommitteeAuthAccount(
    committeeId,
    password,
    credential.auth_user_id,
  );
  if (!authValid) {
    recordLoginFailure(throttleKey);
    if (rejectIfThrottled(throttleKey, res)) {
      return;
    }
    res.status(401).json({ error: "Invalid committee or access code." });
    return;
  }

  const sessionId = randomUUID();
  const now = new Date();
  const acquisitionResult = await supabase.rpc(
    "mun_acquire_committee_session",
    {
      p_committee_id: committeeId,
      p_credential_version: credential.version,
      p_password_hash: credential.password_hash,
      p_session_id: sessionId,
      p_now: now.toISOString(),
    },
  );
  throwOnSupabaseError(
    acquisitionResult.error,
    "Unable to acquire committee session",
  );
  const acquisition = acquisitionResult.data;

  if (acquisition !== "acquired") {
    res.status(409).json({
      code:
        acquisition === "occupied"
          ? "committee_session_occupied"
          : "committee_credential_changed",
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

    const result = await supabase
      .from("committee_sessions")
      .update({
        session_id: null,
        last_seen_at: new Date().toISOString(),
      })
      .eq("committee_id", committeeId)
      .eq("session_id", claims.sessionId);
    throwOnSupabaseError(result.error, "Unable to sign out committee session");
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
  "/committees/:committeeId/days",
  requireCommitteeAuth,
  async (req, res) => {
    const committeeId = getCommitteeId(req.params.committeeId);
    if (!committeeId || !committeeClaims(res, committeeId)) {
      res.status(403).json({ error: "This session cannot access that committee." });
      return;
    }

    const result = await supabase
      .from("conference_days")
      .select("id,day_number,label")
      .in("day_number", [1, 2, 3])
      .order("day_number", { ascending: true });
    throwOnSupabaseError(result.error, "Unable to load conference days");
    res.json({
      committeeId,
      days: (result.data ?? []).map((day) => ({
        id: day.id,
        dayNumber: day.day_number,
        label: day.label,
      })),
    });
  },
);

router.get(
  "/committees/:committeeId/attendance",
  requireCommitteeAuth,
  async (req, res) => {
    const committeeId = getCommitteeId(req.params.committeeId);
    const dayId = readPositiveInteger(req.query.dayId);
    if (!committeeId || !committeeClaims(res, committeeId)) {
      res.status(403).json({ error: "This session cannot access that committee." });
      return;
    }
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

    const result = await supabase
      .from("delegation_attendance")
      .select("delegation_id,status")
      .eq("committee_id", committeeId)
      .eq("day_id", dayId);
    throwOnSupabaseError(result.error, "Unable to load committee attendance");
    res.json({
      committeeId,
      dayId,
      attendance: (result.data ?? []).map((row) => ({
        delegationId: row.delegation_id,
        status: row.status,
      })),
    });
  },
);

router.put(
  "/committees/:committeeId/attendance",
  requireCommitteeAuth,
  async (req, res) => {
    const committeeId = getCommitteeId(req.params.committeeId);
    const claims = committeeId ? committeeClaims(res, committeeId) : null;
    if (!committeeId || !claims) {
      res.status(403).json({ error: "This session cannot access that committee." });
      return;
    }

    const body = readBodyObject(req.body);
    const dayId =
      typeof body?.dayId === "number" && Number.isSafeInteger(body.dayId)
        ? body.dayId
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
    if (!dayId || !delegationId || !status) {
      res.status(400).json({ error: "Invalid attendance record or conference day." });
      return;
    }

    const [dayResult, delegationResult] = await Promise.all([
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
    throwOnSupabaseError(delegationResult.error, "Unable to validate committee country");
    if (!dayResult.data) {
      res.status(400).json({ error: "Select conference day 1, 2, or 3." });
      return;
    }
    if (!delegationResult.data) {
      res.status(404).json({ error: "Country not found in this committee." });
      return;
    }

    const result = await supabase
      .from("delegation_attendance")
      .upsert(
        {
          committee_id: committeeId,
          delegation_id: delegationId,
          day_id: dayId,
          status,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "committee_id,delegation_id,day_id" },
      )
      .select("delegation_id,status")
      .single();
    throwOnSupabaseError(result.error, "Unable to save committee attendance");
    if (!result.data) {
      throw new Error("Supabase returned no saved attendance record.");
    }
    res.json({
      committeeId,
      dayId,
      delegationId: result.data.delegation_id,
      status: result.data.status,
    });
  },
);

router.get(
  "/committees/:committeeId/speaking-order",
  requireCommitteeAuth,
  async (req, res) => {
    const committeeId = getCommitteeId(req.params.committeeId);
    if (!committeeId || !committeeClaims(res, committeeId)) {
      res.status(403).json({ error: "This session cannot access that committee." });
      return;
    }

    const [rosterResult, orderResult] = await Promise.all([
      supabase
        .from("committee_delegations")
        .select("id,country")
        .eq("committee_id", committeeId)
        .eq("is_active", true)
        .order("country", { ascending: true })
        .order("id", { ascending: true }),
      supabase
        .from("committee_delegation_order")
        .select("delegation_id,position")
        .eq("committee_id", committeeId)
        .order("position", { ascending: true }),
    ]);
    throwOnSupabaseError(rosterResult.error, "Unable to load speaking-order roster");
    throwOnSupabaseError(orderResult.error, "Unable to load speaking order");
    const roster = rosterResult.data ?? [];
    const savedOrder = (orderResult.data ?? []).map((row) => row.delegation_id);
    const delegationIds = normalizeSpeakingOrder(
      roster.map((delegation) => delegation.id),
      savedOrder,
    );
    res.json({ committeeId, delegationIds });
  },
);

router.put(
  "/committees/:committeeId/speaking-order",
  requireCommitteeAuth,
  async (req, res) => {
    const committeeId = getCommitteeId(req.params.committeeId);
    if (!committeeId || !committeeClaims(res, committeeId)) {
      res.status(403).json({ error: "This session cannot access that committee." });
      return;
    }
    const delegationIds = readBodyObject(req.body)?.delegationIds;
    if (
      !Array.isArray(delegationIds) ||
      delegationIds.some(
        (id) => typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0,
      )
    ) {
      res.status(400).json({ error: "Provide a valid speaking-order list." });
      return;
    }

    const rosterResult = await supabase
      .from("committee_delegations")
      .select("id")
      .eq("committee_id", committeeId)
      .eq("is_active", true);
    throwOnSupabaseError(rosterResult.error, "Unable to validate speaking order");
    const rosterIds = (rosterResult.data ?? []).map((delegation) => delegation.id);
    if (!isValidSpeakingOrder(rosterIds, delegationIds)) {
      res.status(400).json({
        error: "Speaking order must contain unique active committee delegations.",
      });
      return;
    }

    const result = await supabase.rpc("mun_save_committee_speaking_order", {
      p_committee_id: committeeId,
      p_delegation_ids: delegationIds,
    });
    throwOnSupabaseError(result.error, "Unable to save speaking order");
    res.json({ committeeId, delegationIds: result.data ?? [] });
  },
);

router.get(
  "/committees/:committeeId/alliances",
  requireCommitteeAuth,
  async (req, res) => {
    const committeeId = getCommitteeId(req.params.committeeId);
    if (!committeeId || !committeeClaims(res, committeeId)) {
      res.status(403).json({ error: "This session cannot access that committee." });
      return;
    }
    const allianceResult = await supabase
      .from("committee_alliances")
      .select("id,name")
      .eq("committee_id", committeeId)
      .order("name", { ascending: true });
    throwOnSupabaseError(allianceResult.error, "Unable to load committee alliances");
    const alliances = allianceResult.data ?? [];
    const ids = alliances.map((alliance) => alliance.id);
    const activeDelegationsResult = await supabase
      .from("committee_delegations")
      .select("id")
      .eq("committee_id", committeeId)
      .eq("is_active", true);
    throwOnSupabaseError(
      activeDelegationsResult.error,
      "Unable to load active alliance delegations",
    );
    const activeDelegationIds = (activeDelegationsResult.data ?? []).map(
      (delegation) => delegation.id,
    );
    const membersResult = ids.length && activeDelegationIds.length
      ? await supabase
          .from("committee_alliance_members")
          .select("alliance_id,delegation_id")
          .in("alliance_id", ids)
          .in("delegation_id", activeDelegationIds)
      : { data: [], error: null };
    throwOnSupabaseError(membersResult.error, "Unable to load alliance delegations");
    const membersByAlliance = new Map<number, number[]>();
    for (const member of membersResult.data ?? []) {
      const members = membersByAlliance.get(member.alliance_id) ?? [];
      members.push(member.delegation_id);
      membersByAlliance.set(member.alliance_id, members);
    }
    res.json({
      committeeId,
      alliances: alliances.map((alliance) => ({
        id: alliance.id,
        name: alliance.name,
        delegationIds: membersByAlliance.get(alliance.id) ?? [],
      })),
    });
  },
);

router.post(
  "/committees/:committeeId/alliances",
  requireCommitteeAuth,
  async (req, res) => {
    const committeeId = getCommitteeId(req.params.committeeId);
    if (!committeeId || !committeeClaims(res, committeeId)) {
      res.status(403).json({ error: "This session cannot access that committee." });
      return;
    }
    const body = readBodyObject(req.body);
    const name = typeof body?.name === "string" ? body.name.trim() : "";
    const delegationIds = readAllianceMemberIds(body?.delegationIds);
    if (!name || name.length > 60 || !delegationIds) {
      res.status(400).json({ error: "Alliance name and a valid delegation list are required." });
      return;
    }
    if (!(await validateAllianceMembers(committeeId, delegationIds))) {
      res.status(400).json({ error: "Alliance countries must belong to this committee." });
      return;
    }
    const saved = await supabase.rpc("mun_save_committee_alliance", {
      p_committee_id: committeeId,
      p_alliance_id: null,
      p_name: name,
      p_delegation_ids: delegationIds,
    });
    if (saved.error?.code === "23505") {
      res.status(409).json({ error: "An alliance with this name already exists." });
      return;
    }
    throwOnSupabaseError(saved.error, "Unable to create committee alliance");
    res.status(201).json({ id: saved.data, name, delegationIds });
  },
);

router.put(
  "/committees/:committeeId/alliances/:allianceId",
  requireCommitteeAuth,
  async (req, res) => {
    const committeeId = getCommitteeId(req.params.committeeId);
    const allianceId = readPositiveInteger(req.params.allianceId);
    if (!committeeId || !committeeClaims(res, committeeId)) {
      res.status(403).json({ error: "This session cannot access that committee." });
      return;
    }
    if (!allianceId) {
      res.status(404).json({ error: "Alliance not found." });
      return;
    }
    const body = readBodyObject(req.body);
    const name = typeof body?.name === "string" ? body.name.trim() : "";
    const delegationIds = readAllianceMemberIds(body?.delegationIds);
    if (!name || name.length > 60 || !delegationIds) {
      res.status(400).json({ error: "Alliance name and a valid delegation list are required." });
      return;
    }
    if (!(await validateAllianceMembers(committeeId, delegationIds))) {
      res.status(400).json({ error: "Alliance countries must belong to this committee." });
      return;
    }
    const saved = await supabase.rpc("mun_save_committee_alliance", {
      p_committee_id: committeeId,
      p_alliance_id: allianceId,
      p_name: name,
      p_delegation_ids: delegationIds,
    });
    if (saved.error?.code === "23505") {
      res.status(409).json({ error: "An alliance with this name already exists." });
      return;
    }
    if (saved.error?.message.includes("not found in this committee")) {
      res.status(404).json({ error: "Alliance not found in this committee." });
      return;
    }
    throwOnSupabaseError(saved.error, "Unable to update committee alliance");
    res.json({ id: saved.data, name, delegationIds });
  },
);

router.delete(
  "/committees/:committeeId/alliances/:allianceId",
  requireCommitteeAuth,
  async (req, res) => {
    const committeeId = getCommitteeId(req.params.committeeId);
    const allianceId = readPositiveInteger(req.params.allianceId);
    if (!committeeId || !committeeClaims(res, committeeId)) {
      res.status(403).json({ error: "This session cannot access that committee." });
      return;
    }
    if (!allianceId) {
      res.status(404).json({ error: "Alliance not found." });
      return;
    }
    const result = await supabase
      .from("committee_alliances")
      .delete()
      .eq("committee_id", committeeId)
      .eq("id", allianceId)
      .select("id")
      .maybeSingle();
    throwOnSupabaseError(result.error, "Unable to delete committee alliance");
    if (!result.data) {
      res.status(404).json({ error: "Alliance not found in this committee." });
      return;
    }
    res.json({ deleted: true });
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

    const result = await supabase
      .from("committee_delegations")
      .update({ notes: note, updated_at: new Date().toISOString() })
      .eq("id", delegationId)
      .eq("committee_id", committeeId)
      .eq("is_active", true)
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

router.get(
  "/committees/:committeeId/interventions",
  requireCommitteeAuth,
  async (req, res) => {
    const committeeId = getCommitteeId(req.params.committeeId);
    const dayId = readPositiveInteger(req.query.dayId);
    if (!committeeId || !committeeClaims(res, committeeId)) {
      res.status(403).json({ error: "This session cannot access that committee." });
      return;
    }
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
    const result = await supabase
      .from("committee_interventions")
      .select("id,delegation_id,status,started_at,resumed_at,ended_at,duration_seconds")
      .eq("committee_id", committeeId)
      .eq("day_id", dayId)
      .order("started_at", { ascending: false })
      .order("id", { ascending: false })
      .range(offset, offset + limit - 1);
    throwOnSupabaseError(result.error, "Unable to load committee speaking history");
    const rows = result.data;
    if (!rows) {
      throw new Error("Supabase returned no committee speaking-history data.");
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
        "Unable to load speaking-history countries",
      );
      if (!delegationsResult.data) {
        throw new Error("Supabase returned no speaking-history country data.");
      }
      for (const delegation of delegationsResult.data) {
        countriesByDelegation.set(delegation.id, delegation.country);
      }
    }

    const now = Date.now();
    const items = rows.map((row) => {
      const country = countriesByDelegation.get(row.delegation_id);
      if (country === undefined) {
        throw new Error(`Intervention ${row.id} refers to a missing country.`);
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
      dayId,
      items,
      nextOffset: rows.length === limit ? offset + rows.length : null,
    });
  },
);

async function readAndFinalizeTimer(committeeId: CommitteeId) {
  const result = await supabase.rpc("mun_finalize_committee_timer", {
    p_committee_id: committeeId,
  });
  throwOnSupabaseError(result.error, "Unable to finalize committee timer");
  if (!result.data) {
    throw new Error("Supabase returned no committee timer data.");
  }
  const timer = result.data[0];
  if (!timer) {
    throw new Error(`Timer state is missing for committee ${committeeId}.`);
  }
  return timer;
}

export async function getCommitteeTimerResponse(committeeId: CommitteeId) {
  const timer = await readAndFinalizeTimer(committeeId);
  const remainingSeconds =
    timer.status === "running" && timer.deadline_at
      ? Math.max(
          0,
          Math.ceil((Date.parse(timer.deadline_at) - Date.now()) / 1000),
        )
      : timer.remaining_seconds;
  let speakerDelegationId: number | null = null;
  if (timer.current_intervention_id) {
    const interventionResult = await supabase
      .from("committee_interventions")
      .select("delegation_id")
      .eq("id", timer.current_intervention_id)
      .maybeSingle();
    throwOnSupabaseError(
      interventionResult.error,
      "Unable to load current speaker",
    );
    speakerDelegationId = interventionResult.data?.delegation_id ?? null;
  }
  return {
    committeeId,
    durationSeconds: timer.duration_seconds,
    remainingSeconds,
    status: timer.status,
    deadlineAt: timer.deadline_at,
    speakerDelegationId,
    updatedAt: timer.updated_at,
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
    const dayId =
      typeof body?.dayId === "number" &&
      Number.isSafeInteger(body.dayId) &&
      body.dayId > 0
        ? body.dayId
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

    if (action === "start") {
      if (dayId === null) {
        res.status(400).json({ error: "Select conference day 1, 2, or 3 before starting." });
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
        res.status(400).json({ error: "Select conference day 1, 2, or 3 before starting." });
        return;
      }
    }

    if (action === "start" && delegationId !== null) {
      const delegationResult = await supabase
        .from("committee_delegations")
        .select("id")
        .eq("id", delegationId)
        .eq("committee_id", committeeId)
        .eq("is_active", true)
        .maybeSingle();
      throwOnSupabaseError(
        delegationResult.error,
        "Unable to validate speaking delegation",
      );
      if (!delegationResult.data) {
        res.status(404).json({ error: "Delegation is no longer active in this committee." });
        return;
      }
    }

    const normalizedDurationSeconds =
      typeof durationSeconds === "number" ? durationSeconds : null;
    const actionResult = action === "start"
      ? await supabase.rpc("mun_apply_committee_timer_action_for_day", {
          p_committee_id: committeeId,
          p_action: action,
          p_delegation_id: delegationId,
          p_duration_seconds: normalizedDurationSeconds,
          p_day_id: dayId,
        })
      : await supabase.rpc("mun_apply_committee_timer_action", {
        p_committee_id: committeeId,
        p_action: action,
        p_delegation_id: delegationId,
        p_duration_seconds: normalizedDurationSeconds,
      });
    throwOnSupabaseError(actionResult.error, "Unable to update committee timer");
    const actionError = readTimerActionError(actionResult.data);
    if (actionError) {
      res.status(actionError.status).json({ error: actionError.error });
      return;
    }
    res.json(await getCommitteeTimerResponse(committeeId));
  },
);

export default router;
