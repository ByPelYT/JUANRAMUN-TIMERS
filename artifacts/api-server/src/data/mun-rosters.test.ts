import assert from "node:assert/strict";
import { test } from "node:test";
import { initialDelegations } from "./mun-rosters";

test("the imported roster includes the supplied committee totals without duplicates", () => {
  const expectedCounts: Record<string, number> = {
    ag: 25,
    cdh: 25,
    copuos: 25,
    csnu: 25,
    oms: 25,
    onudc: 25,
    pnue: 25,
    unwomen: 25,
    unicef: 24,
  };

  for (const [committeeId, expectedCount] of Object.entries(expectedCounts)) {
    const countries = initialDelegations[committeeId as keyof typeof initialDelegations];
    assert.ok(countries, `${committeeId} roster should be supplied`);
    assert.equal(countries.length, expectedCount, `${committeeId} roster size`);
    assert.equal(new Set(countries).size, countries.length, `${committeeId} duplicates`);
  }
  assert.equal(initialDelegations.unesco, undefined);
});
