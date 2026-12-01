import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { before, test } from "node:test";
import {
  createAdminToken,
  createCommitteeToken,
  decryptPassword,
  encryptPassword,
  hashPassword,
  passwordUsedByOtherCommittee,
  verifyAccessToken,
  verifyAdminBootstrapPassword,
  verifyAdminToken,
  verifyPassword,
} from "./auth";
import {
  clearLoginFailures,
  loginThrottleRemaining,
  recordLoginFailure,
} from "./login-throttle";

before(() => {
  process.env.MUN_SESSION_SECRET = randomBytes(32).toString("hex");
  process.env.MUN_PASSWORD_ENCRYPTION_KEY = randomBytes(32).toString("base64");
  process.env.MUN_ADMIN_BOOTSTRAP_PASSWORD = randomBytes(24).toString(
    "base64url",
  );
});

test("committee access codes are salted and checked without storing the code", () => {
  const code = randomBytes(18).toString("base64url");
  const firstHash = hashPassword(code);
  const secondHash = hashPassword(code);

  assert.notEqual(firstHash, secondHash);
  assert.equal(verifyPassword(code, firstHash), true);
  assert.equal(verifyPassword("incorrect code", firstHash), false);
  assert.equal(verifyPassword(code, "not-a-hash"), false);
});

test("the same access code cannot be assigned to different committees", () => {
  const code = randomBytes(18).toString("base64url");
  const credentials = [{ committeeId: "ag", passwordHash: hashPassword(code) }];

  assert.equal(passwordUsedByOtherCommittee(code, "cdh", credentials), true);
  assert.equal(passwordUsedByOtherCommittee(code, "ag", credentials), false);
});

test("committee access codes can be revealed only through authenticated encryption", () => {
  const code = randomBytes(18).toString("base64url");
  const encrypted = encryptPassword(code);
  const parts = encrypted.split("$");
  const ciphertext = parts[3];

  assert.notEqual(encrypted, code);
  assert.equal(decryptPassword(encrypted), code);
  assert.ok(ciphertext);
  parts[3] = `${ciphertext[0] === "A" ? "B" : "A"}${ciphertext.slice(1)}`;
  assert.throws(() => decryptPassword(parts.join("$")));
});

test("committee tokens preserve committee scope and reject tampering", () => {
  const token = createCommitteeToken("ag", 1234, "test-session").accessToken;
  const claims = verifyAccessToken(token);

  assert.ok(claims);
  assert.equal(claims.role, "committee");
  if (claims.role === "committee") {
    assert.equal(claims.committeeId, "ag");
    assert.equal(claims.sessionId, "test-session");
    assert.equal(claims.credentialVersion, 1234);
  }
  assert.equal(verifyAccessToken(`${token}x`), null);
});

test("administrator tokens stop working after the bootstrap password changes", () => {
  const initialPassword = process.env.MUN_ADMIN_BOOTSTRAP_PASSWORD;
  assert.ok(initialPassword);
  assert.equal(verifyAdminBootstrapPassword(initialPassword), true);

  const token = createAdminToken().accessToken;
  const claims = verifyAccessToken(token);
  assert.ok(claims);
  assert.equal(verifyAdminToken(claims), true);

  process.env.MUN_ADMIN_BOOTSTRAP_PASSWORD = randomBytes(24).toString(
    "base64url",
  );
  assert.equal(verifyAdminBootstrapPassword(initialPassword), false);
  assert.equal(verifyAdminToken(claims), false);
});

test("repeated sign-in failures are temporarily throttled and can be cleared", () => {
  const key = randomBytes(12).toString("hex");
  assert.equal(loginThrottleRemaining(key), 0);

  for (let attempt = 0; attempt < 8; attempt += 1) {
    recordLoginFailure(key);
  }
  assert.ok(loginThrottleRemaining(key) > 0);

  clearLoginFailures(key);
  assert.equal(loginThrottleRemaining(key), 0);
});
