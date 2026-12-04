const test = require("node:test");
const assert = require("node:assert/strict");
const { parseChainage, formatChainage } = require("../src/utils/chainage");
const {
  findMissingGaps,
  formatMissingMessage,
  hasRangeOverlap,
  totalApprovedKm,
  intersectionMeters,
} = require("../src/utils/intervals");
const {
  canTransition,
  stripRevisionSuffix,
  getMaxRevisionNumber,
} = require("../src/utils/stateMachine");

test("Missing lower-layer gap names exact missing stretch", () => {
  const gaps = findMissingGaps(10000, 11000, [
    { from_m: 10000, to_m: 10500 },
    { from_m: 10700, to_m: 11000 },
  ]);
  assert.equal(formatMissingMessage("GSB", gaps), "GSB not approved on 10+500 to 10+700");
});

test("Multiple lower-layer gaps are all reported in order", () => {
  const gaps = findMissingGaps(10000, 12000, [{ from_m: 10500, to_m: 11000 }]);
  assert.equal(
    formatMissingMessage("Subgrade", gaps),
    "Subgrade not approved on 10+000 to 10+500, 11+000 to 12+000"
  );
});

test("Invalid chainage format throws status 400 error", () => {
  assert.throws(
    () => parseChainage("10+1200"),
    (err) => err.status === 400 && err.code === "INVALID_CHAINAGE"
  );
  assert.throws(
    () => parseChainage("abc"),
    (err) => err.status === 400 && err.code === "INVALID_CHAINAGE"
  );
});

test("Overlap check detects overlapping chainage ranges and allows adjacent ranges", () => {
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

test("Strip view intersectionMeters accurately measures partial cell coverage", () => {
  const covered = intersectionMeters(10000, 10500, [
    { from_m: 9800, to_m: 10300 },
    { from_m: 10200, to_m: 10300 },
  ]);
  assert.equal(covered, 300);
});

test("State machine enforces valid transitions and roles with error codes", () => {
  assert.equal(canTransition("Draft", "Submitted", "contractor").allowed, true);

  const badJump = canTransition("Draft", "Approved", "engineer");
  assert.equal(badJump.allowed, false);
  assert.equal(badJump.code, "INVALID_TRANSITION");

  const wrongRole = canTransition("Inspected", "Partly approved", "contractor");
  assert.equal(wrongRole.allowed, false);
  assert.equal(wrongRole.code, "FORBIDDEN_ROLE");

  assert.equal(canTransition("Inspected", "Partly approved", "engineer").allowed, true);
  assert.equal(canTransition("Rejected", "Submitted", "contractor").allowed, true);
  assert.equal(canTransition("Partly approved", "Submitted", "contractor").allowed, false);
});

test("Revision suffix helpers compute unique non-colliding revision numbers", () => {
  assert.equal(stripRevisionSuffix("RFI-PKG-1-WMM-0001/R2"), "RFI-PKG-1-WMM-0001");
  assert.equal(stripRevisionSuffix("RFI-PKG-1-WMM-0001"), "RFI-PKG-1-WMM-0001");

  const maxRev = getMaxRevisionNumber(
    ["RFI-PKG-1-WMM-0001/R1", "RFI-PKG-1-WMM-0001/R2", "RFI-PKG-1-WMM-0002/R9"],
    "RFI-PKG-1-WMM-0001",
    1
  );
  assert.equal(maxRev, 2);
  assert.equal(maxRev + 1, 3);
});
