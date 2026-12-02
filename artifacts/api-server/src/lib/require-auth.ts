import type { Request, Response, NextFunction } from "express";
import { supabase, throwOnSupabaseError } from "@workspace/db";
import {
  type AuthClaims,
  verifyAccessToken,
  verifyAdminToken,
} from "./auth";

export function readBearerClaims(req: Request): AuthClaims | null {
  const authorization = req.get("authorization");
  if (!authorization?.startsWith("Bearer ")) {
    return null;
  }
  return verifyAccessToken(authorization.slice("Bearer ".length));
}

export async function requireCommitteeAuth(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const claims = readBearerClaims(req);
  if (!claims || claims.role !== "committee") {
    res.status(401).json({ error: "Committee sign-in required." });
    return;
  }

  const credentialResult = await supabase
    .from("committee_credentials")
    .select("version")
    .eq("committee_id", claims.committeeId)
    .maybeSingle();
  throwOnSupabaseError(
    credentialResult.error,
    "Unable to verify committee credential version",
  );
  const credential = credentialResult.data;
  if (
    !credential ||
    credential.version !== claims.credentialVersion
  ) {
    res.status(401).json({ error: "Committee access code has changed." });
    return;
  }

  const sessionResult = await supabase
    .from("committee_sessions")
    .update({ last_seen_at: new Date().toISOString() })
    .eq("committee_id", claims.committeeId)
    .eq("session_id", claims.sessionId)
    .select("session_id")
    .maybeSingle();
  throwOnSupabaseError(
    sessionResult.error,
    "Unable to validate active committee session",
  );
  if (!sessionResult.data) {
    res.status(401).json({ error: "This committee session is no longer active." });
    return;
  }

  res.locals.authClaims = claims;
  next();
}

export function requireAdminAuth(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const claims = readBearerClaims(req);
  if (!claims || !verifyAdminToken(claims)) {
    res.status(401).json({ error: "Administrator sign-in required." });
    return;
  }
  res.locals.authClaims = claims;
  next();
}

export function getAuthClaims(res: Response): AuthClaims {
  return res.locals.authClaims as AuthClaims;
}
