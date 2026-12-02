import assert from "node:assert/strict";
import test from "node:test";
import {
  addOrReactivateCommitteeDelegation,
  archiveCommitteeDelegation,
  isValidSpeakingOrder,
  normalizeCommitteeCountryName,
  normalizeSpeakingOrder,
  readAllianceMemberIds,
  readCommitteeDelegationUpsertResult,
} from "./committee-organization";

test("saved speaking queue stays empty until countries are explicitly added", () => {
  assert.deepEqual(normalizeSpeakingOrder([1, 2, 3, 4], []), []);
  assert.deepEqual(normalizeSpeakingOrder([1, 2, 3, 4], [3, 1]), [3, 1]);
});

test("archived and duplicate saved IDs are removed from the queue", () => {
  assert.deepEqual(normalizeSpeakingOrder([10, 20, 30], [20, 99, 20]), [20]);
});

test("speaking-order updates accept only unique active committee countries", () => {
  assert.equal(isValidSpeakingOrder([1, 2, 3], [3, 1, 2]), true);
  assert.equal(isValidSpeakingOrder([1, 2, 3], []), true);
  assert.equal(isValidSpeakingOrder([1, 2, 3], [3, 1]), true);
  assert.equal(isValidSpeakingOrder([1, 2, 3], [3, 1, 1]), false);
  assert.equal(isValidSpeakingOrder([1, 2, 3], [3, 1, 4]), false);
});

test("country names are trimmed and bounded", () => {
  assert.equal(normalizeCommitteeCountryName("  Costa Rica  "), "Costa Rica");
  assert.equal(normalizeCommitteeCountryName(" \t "), null);
  assert.equal(normalizeCommitteeCountryName(42), null);
  assert.equal(normalizeCommitteeCountryName("x".repeat(101)), null);
});

test("the reactivation result retains the original assignment id", async () => {
  let command: { p_committee_id: string; p_country: string } | null = null;
  const result = await addOrReactivateCommitteeDelegation(
    async (args) => {
      command = args;
      return {
        data: {
          status: "reactivated",
          delegation: { id: 42, country: "Costa Rica", notes: "Saved note" },
        },
        error: null,
      };
    },
    "ag",
    normalizeCommitteeCountryName(" Costa Rica ")!,
  );
  assert.deepEqual(command, { p_committee_id: "ag", p_country: "Costa Rica" });
  assert.deepEqual(result, {
    status: "reactivated",
    delegation: { id: 42, country: "Costa Rica", notes: "Saved note" },
  });
  assert.deepEqual(
    readCommitteeDelegationUpsertResult({ status: "duplicate" }),
    { status: "duplicate" },
  );
});

test("alliance members are positive unique delegation identifiers", () => {
  assert.deepEqual(readAllianceMemberIds([2, 5]), [2, 5]);
  assert.deepEqual(readAllianceMemberIds([]), []);
  assert.equal(readAllianceMemberIds([2, 2]), null);
  assert.equal(readAllianceMemberIds([0]), null);
  assert.equal(readAllianceMemberIds(["2"]), null);
});

test("archiving calls the scoped soft-archive operation and reports missing records", async () => {
  let command: { p_committee_id: string; p_delegation_id: number } | null = null;
  const execute = async (args: { p_committee_id: string; p_delegation_id: number }) => {
    command = args;
    return { data: true, error: null };
  };
  assert.equal(await archiveCommitteeDelegation(execute, "ag", 42), true);
  assert.deepEqual(command, { p_committee_id: "ag", p_delegation_id: 42 });
  assert.equal(
    await archiveCommitteeDelegation(async () => ({ data: false, error: null }), "ag", 42),
    false,
  );
});
