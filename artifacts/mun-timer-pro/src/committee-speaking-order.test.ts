import assert from "node:assert/strict";
import test from "node:test";
import { advanceSpeakingOrder, moveSpeakingOrder } from "./committee-speaking-order";

test("countries can be reordered within the explicitly assembled queue", () => {
  assert.deepEqual(moveSpeakingOrder([3, 1], 1, -1), [1, 3]);
});

test("speaking-order moves outside the list are ignored", () => {
  assert.equal(moveSpeakingOrder([1, 2], 1, -1), null);
  assert.equal(moveSpeakingOrder([1, 2], 3, 1), null);
});

test("advancing removes only the country at the front of the speaking queue", () => {
  assert.deepEqual(advanceSpeakingOrder([7, 3, 5]), [3, 5]);
  assert.deepEqual(advanceSpeakingOrder([7]), []);
  assert.deepEqual(advanceSpeakingOrder([]), []);
});
