import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";
import { initialCommittees, type CommitteeId } from "../data/mun-rosters";

const TOKEN_TTL_SECONDS = 8 * 60 * 60;
const committeeIds = new Set<string>(
  initialCommittees.map((committee) => committee.id),
);

export type AuthClaims =
  | {
      role: "admin";
      exp: number;
      secretFingerprint: string;
    }
  | {
      role: "committee";
      committeeId: CommitteeId;
      sessionId: string;
      credentialVersion: number;
      exp: number;
    };

type UnsignedClaims =
  | {
      role: "admin";
      secretFingerprint: string;
    }
  | {
      role: "committee";
      committeeId: CommitteeId;
      sessionId: string;
      credentialVersion: number;
    };

function getSessionSecret(): string {
  const secret = process.env.MUN_SESSION_SECRET;
  if (!secret || Buffer.byteLength(secret) < 32) {
    throw new Error("MUN_SESSION_SECRET must contain at least 32 bytes.");
  }
  return secret;
}

function getPasswordEncryptionKey(): Buffer {
  const encodedKey = process.env.MUN_PASSWORD_ENCRYPTION_KEY;
  if (!encodedKey) {
    throw new Error("MUN_PASSWORD_ENCRYPTION_KEY is required.");
  }
  const key = Buffer.from(encodedKey, "base64");
  if (key.length !== 32) {
    throw new Error(
      "MUN_PASSWORD_ENCRYPTION_KEY must be a base64-encoded 32-byte key.",
    );
  }
  return key;
}

export function assertAuthConfiguration(): void {
  getSessionSecret();
  getPasswordEncryptionKey();
  const adminPassword = process.env.MUN_ADMIN_BOOTSTRAP_PASSWORD;
  if (!adminPassword || adminPassword.length < 16) {
    throw new Error(
      "MUN_ADMIN_BOOTSTRAP_PASSWORD must contain at least 16 characters.",
    );
  }
}

export function encryptPassword(password: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", getPasswordEncryptionKey(), iv);
  const ciphertext = Buffer.concat([
    cipher.update(password, "utf8"),
    cipher.final(),
  ]);
  return [
    "v1",
    iv.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    ciphertext.toString("base64url"),
  ].join("$");
}

export function decryptPassword(encrypted: string): string {
  const [version, encodedIv, encodedTag, encodedCiphertext, extra] =
    encrypted.split("$");
  if (
    version !== "v1" ||
    !encodedIv ||
    !encodedTag ||
    !encodedCiphertext ||
    extra
  ) {
    throw new Error("Stored committee access code has an invalid format.");
  }

  const iv = Buffer.from(encodedIv, "base64url");
  const tag = Buffer.from(encodedTag, "base64url");
  const ciphertext = Buffer.from(encodedCiphertext, "base64url");
  if (iv.length !== 12 || tag.length !== 16) {
    throw new Error("Stored committee access code has invalid encryption data.");
  }

  const decipher = createDecipheriv(
    "aes-256-gcm",
    getPasswordEncryptionKey(),
    iv,
  );
  decipher.setAuthTag(tag);
  return Buffer.concat([
    decipher.update(ciphertext),
    decipher.final(),
  ]).toString("utf8");
}

export function isCommitteeId(value: string): value is CommitteeId {
  return committeeIds.has(value);
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 64);
  return `scrypt$${salt.toString("base64url")}$${hash.toString("base64url")}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const [algorithm, encodedSalt, encodedHash, extra] = storedHash.split("$");
  if (algorithm !== "scrypt" || !encodedSalt || !encodedHash || extra) {
    return false;
  }

  const salt = Buffer.from(encodedSalt, "base64url");
  const expected = Buffer.from(encodedHash, "base64url");
  if (salt.length !== 16 || expected.length !== 64) {
    return false;
  }

  const actual = scryptSync(password, salt, expected.length);
  return timingSafeEqual(actual, expected);
}

export function passwordUsedByOtherCommittee(
  password: string,
  committeeId: string,
  credentials: Array<{ committeeId: string; passwordHash: string }>,
): boolean {
  return credentials.some(
    (credential) =>
      credential.committeeId !== committeeId &&
      verifyPassword(password, credential.passwordHash),
  );
}

function createToken(claims: UnsignedClaims): {
  accessToken: string;
  expiresIn: number;
} {
  const payload = Buffer.from(
    JSON.stringify({
      ...claims,
      exp: Math.floor(Date.now() / 1000) + TOKEN_TTL_SECONDS,
    }),
  ).toString("base64url");
  const signature = createHmac("sha256", getSessionSecret())
    .update(payload)
    .digest("base64url");

  return {
    accessToken: `${payload}.${signature}`,
    expiresIn: TOKEN_TTL_SECONDS,
  };
}

export function createCommitteeToken(
  committeeId: CommitteeId,
  credentialVersion: number,
  sessionId: string,
): { accessToken: string; expiresIn: number } {
  return createToken({
    role: "committee",
    committeeId,
    credentialVersion,
    sessionId,
  });
}

export function createAdminToken(): {
  accessToken: string;
  expiresIn: number;
} {
  const password = process.env.MUN_ADMIN_BOOTSTRAP_PASSWORD;
  if (!password) {
    throw new Error("MUN_ADMIN_BOOTSTRAP_PASSWORD is not configured.");
  }
  return createToken({
    role: "admin",
    secretFingerprint: createHash("sha256").update(password).digest("hex"),
  });
}

export function verifyAdminBootstrapPassword(candidate: string): boolean {
  const expected = process.env.MUN_ADMIN_BOOTSTRAP_PASSWORD;
  if (!expected) {
    return false;
  }

  const candidateHash = createHash("sha256").update(candidate).digest();
  const expectedHash = createHash("sha256").update(expected).digest();
  return timingSafeEqual(candidateHash, expectedHash);
}

function isAuthClaims(value: unknown): value is AuthClaims {
  if (!value || typeof value !== "object") {
    return false;
  }

  const claims = value as Record<string, unknown>;
  if (
    typeof claims.exp !== "number" ||
    claims.exp <= Math.floor(Date.now() / 1000)
  ) {
    return false;
  }

  if (claims.role === "admin") {
    return typeof claims.secretFingerprint === "string";
  }

  return (
    claims.role === "committee" &&
    typeof claims.committeeId === "string" &&
    isCommitteeId(claims.committeeId) &&
    typeof claims.sessionId === "string" &&
    typeof claims.credentialVersion === "number"
  );
}

export function verifyAccessToken(token: string): AuthClaims | null {
  const [payload, signature, extra] = token.split(".");
  if (!payload || !signature || extra) {
    return null;
  }

  const expectedSignature = createHmac("sha256", getSessionSecret())
    .update(payload)
    .digest();
  const providedSignature = Buffer.from(signature, "base64url");
  if (
    providedSignature.length !== expectedSignature.length ||
    !timingSafeEqual(providedSignature, expectedSignature)
  ) {
    return null;
  }

  let claims: unknown;
  try {
    claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return null;
  }

  return isAuthClaims(claims) ? claims : null;
}

export function verifyAdminToken(claims: AuthClaims): boolean {
  if (claims.role !== "admin") {
    return false;
  }

  const password = process.env.MUN_ADMIN_BOOTSTRAP_PASSWORD;
  if (!password) {
    return false;
  }

  const currentFingerprint = createHash("sha256")
    .update(password)
    .digest("hex");
  const current = Buffer.from(currentFingerprint);
  const tokenFingerprint = Buffer.from(claims.secretFingerprint);
  return (
    current.length === tokenFingerprint.length &&
    timingSafeEqual(current, tokenFingerprint)
  );
}
