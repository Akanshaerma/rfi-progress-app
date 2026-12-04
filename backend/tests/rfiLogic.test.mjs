import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseChainage,
  formatChainage,
  calculateKmDone,
  validateRfiSubmission,
  validateTransition,
} from '../src/utils/rfiLogic.mjs';

test('Chainage parsing and formatting', () => {
  assert.equal(parseChainage('10+500'), 10500);
  assert.equal(formatChainage(10700), '10+700');
});

test('Panel Scenario 1: Missing lower-layer stretch names exact gap', () => {
  const res = validateRfiSubmission({
    layer: 'WMM',
    fromM: parseChainage('10+000'),
    toM: parseChainage('11+000'),
    lowerLayerApprovedIntervals: [
      [10000, 10500],
      [10700, 11000],
    ],
    sameLayerExistingIntervals: [],
  });
  assert.equal(res.ok, false);
  assert.equal(res.error, 'GSB not approved on 10+500 to 10+700');
});

test('Overlap check blocks overlapping same-layer RFI', () => {
  const res = validateRfiSubmission({
    layer: 'WMM',
    fromM: parseChainage('10+200'),
    toM: parseChainage('10+600'),
    lowerLayerApprovedIntervals: [[10000, 11000]],
    sameLayerExistingIntervals: [[10000, 10500]],
  });
  assert.equal(res.ok, false);
  assert.equal(res.status, 409);
});

test('Panel Scenario 2: Partial approval km done equals 0.3 km', () => {
  const km = calculateKmDone([[10000, 10300]]);
  assert.equal(km, 0.3);
});

test('State machine enforces allowed transitions and roles', () => {
  assert.equal(validateTransition('Draft', 'Submitted', 'contractor').ok, true);
  assert.equal(validateTransition('Draft', 'Approved', 'engineer').ok, false);
  assert.equal(validateTransition('Inspected', 'Partly approved', 'contractor').ok, false);
  assert.equal(validateTransition('Inspected', 'Partly approved', 'engineer').ok, true);
  assert.equal(validateTransition('Partly approved', 'Submitted', 'contractor').ok, false);
});
