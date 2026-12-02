import assert from "node:assert/strict";
import test from "node:test";
import { getCountryFlag } from "./country-flags";

test("country lookup covers Spanish ISO names beyond the committee roster", () => {
  assert.equal(getCountryFlag("Antigua y Barbuda"), "🇦🇬");
  assert.equal(getCountryFlag("Nueva Zelanda"), "🇳🇿");
  assert.equal(getCountryFlag("República Democrática del Congo"), "🇨🇩");
});

test("country lookup normalizes accents and retains common aliases", () => {
  assert.equal(getCountryFlag("ESTADOS UNIDOS"), "🇺🇸");
  assert.equal(getCountryFlag("Corea del Sur"), "🇰🇷");
});

test("non-country labels receive the neutral fallback", () => {
  assert.equal(getCountryFlag("General Assembly"), "🏳️");
  assert.equal(getCountryFlag(""), "🏳️");
});
