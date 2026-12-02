const test = require("node:test");
const assert = require("node:assert/strict");
const { parseChainage, formatChainage } = require("../src/utils/chainage");
const {
  findMissingGaps,
  formatMissingMessage,
  hasRangeOverlap,
  totalApprovedKm,
} = require("../src/utils/intervals");
const { canTransition } = require("../src/utils/stateMachine");

test("Missing lower-layer gap names exact missing stretch", () => {
  const gaps = findMissingGaps(10000, 11000, [
    { from_m: 10000, to_m: 10500 },
    { from_m: 10700, to_m: 11000 },
  ]);
  assert.equal(formatMissingMessage("GSB", gaps), "GSB not approved on 10+500 to 10+700");
});

test("Overlap check detects overlapping chainage ranges", () => {
  assert.equal(hasRangeOverlap(10200, 10600, [{ from_m: 10000, to_m: 10500 }]), true);
  assert.equal(hasRangeOverlap(10500, 10800, [{ from_m: 10000, to_m: 10500 }]), false);
});

test("Partial approval progress km done counts approved segment without duplicates", () => {
  const km = totalApprovedKm([
    { from_m: 10000, to_m: 10300 },
    { from_m: 10100, to_m: 10300 },
  ]);
  assert.equal(km, 0.3);
  assert.equal(parseChainage(formatChainage(10300)), 10300);
});

test("State machine enforces valid transitions and roles", () => {
  assert.equal(canTransition("Draft", "Submitted", "contractor").allowed, true);
  assert.equal(canTransition("Draft", "Approved", "engineer").allowed, false);
  assert.equal(canTransition("Inspected", "Partly approved", "contractor").allowed, false);
  assert.equal(canTransition("Inspected", "Partly approved", "engineer").allowed, true);
  assert.equal(canTransition("Rejected", "Submitted", "contractor").allowed, true);
});
