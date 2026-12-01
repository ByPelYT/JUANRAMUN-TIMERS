import type { Request, Response, NextFunction } from "express";
import { and, eq } from "drizzle-orm";
import {
  committeeCredentialsTable,
  committeeSessionsTable,
  db,
} from "@workspace/db";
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

  const [credential] = await db
    .select({ version: committeeCredentialsTable.version })
    .from(committeeCredentialsTable)
    .where(eq(committeeCredentialsTable.committeeId, claims.committeeId))
    .limit(1);
  if (
    !credential ||
    credential.version !== claims.credentialVersion
  ) {
    res.status(401).json({ error: "Committee access code has changed." });
    return;
  }

  const [session] = await db
    .update(committeeSessionsTable)
    .set({ lastSeenAt: new Date() })
    .where(
      and(
        eq(committeeSessionsTable.committeeId, claims.committeeId),
        eq(committeeSessionsTable.sessionId, claims.sessionId),
      ),
    )
    .returning({ sessionId: committeeSessionsTable.sessionId });
  if (!session) {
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
