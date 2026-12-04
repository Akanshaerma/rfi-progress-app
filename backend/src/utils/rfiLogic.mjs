export const LAYER_ORDER = [
  'Embankment',
  'Subgrade',
  'GSB',
  'WMM',
  'DBM',
  'BC',
];

export const VALID_TRANSITIONS = {
  Draft: ['Submitted'],
  Submitted: ['Scheduled'],
  Scheduled: ['Inspected'],
  Inspected: ['Approved', 'Rejected', 'Partly approved'],
  Rejected: ['Submitted'],
  'Partly approved': [],
  Approved: [],
};

export function parseChainage(ch) {
  if (typeof ch === 'number') return ch;
  const match = String(ch).trim().match(/^(\d+)\+(\d{1,3})$/);
  if (!match) throw new Error(`Invalid chainage format: ${ch}. Use km+m (e.g. 10+500)`);
  const km = Number(match[1]);
  const m = Number(match[2]);
  if (m >= 1000) throw new Error(`Meters must be < 1000 in chainage: ${ch}`);
  return km * 1000 + m;
}

export function formatChainage(meters) {
  const safe = Math.max(0, Math.round(meters));
  const km = Math.floor(safe / 1000);
  const m = safe % 1000;
  return `${km}+${String(m).padStart(3, '0')}`;
}

export function mergeIntervals(intervals) {
  if (!intervals.length) return [];
  const sorted = intervals
    .map(([from, to]) => [Math.min(from, to), Math.max(from, to)])
    .filter(([from, to]) => to > from)
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);

  const merged = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    const [curFrom, curTo] = sorted[i];
    const last = merged[merged.length - 1];
    if (curFrom <= last[1]) {
      last[1] = Math.max(last[1], curTo);
    } else {
      merged.push([curFrom, curTo]);
    }
  }
  return merged;
}

export function findMissingStretches(reqFrom, reqTo, approvedIntervals) {
  const merged = mergeIntervals(approvedIntervals);
  const missing = [];
  let cursor = reqFrom;

  for (const [appFrom, appTo] of merged) {
    if (appTo <= cursor) continue;
    if (appFrom >= reqTo) break;
    if (appFrom > cursor) {
      missing.push([cursor, Math.min(appFrom, reqTo)]);
    }
    cursor = Math.max(cursor, appTo);
  }

  if (cursor < reqTo) {
    missing.push([cursor, reqTo]);
  }
  return missing;
}

export function findOverlaps(reqFrom, reqTo, existingIntervals) {
  return existingIntervals
    .map(([from, to]) => [Math.min(from, to), Math.max(from, to)])
    .filter(([from, to]) => reqFrom < to && reqTo > from);
}

export function calculateKmDone(approvedIntervals) {
  const merged = mergeIntervals(approvedIntervals);
  const totalMeters = merged.reduce((sum, [from, to]) => sum + (to - from), 0);
  return Number((totalMeters / 1000).toFixed(3));
}

export function validateTransition(currentStatus, nextStatus, actorRole) {
  const allowed = VALID_TRANSITIONS[currentStatus] || [];
  if (!allowed.includes(nextStatus)) {
    return { ok: false, error: `Invalid transition: ${currentStatus} -> ${nextStatus}` };
  }
  if (nextStatus === 'Submitted' && actorRole !== 'contractor') {
    return { ok: false, error: 'Only contractor can submit or resubmit an RFI' };
  }
  if (['Scheduled', 'Inspected', 'Approved', 'Rejected', 'Partly approved'].includes(nextStatus) && !['engineer', 'admin'].includes(actorRole)) {
    return { ok: false, error: `Only engineer or admin can move RFI to ${nextStatus}` };
  }
  return { ok: true };
}

export function validateRfiSubmission({
  layer,
  fromM,
  toM,
  lowerLayerApprovedIntervals = [],
  sameLayerExistingIntervals = [],
}) {
  if (toM <= fromM) {
    return { ok: false, status: 400, error: 'To Chainage must be greater than From Chainage' };
  }
  const layerIdx = LAYER_ORDER.indexOf(layer);
  if (layerIdx === -1) {
    return { ok: false, status: 400, error: `Unknown layer: ${layer}` };
  }
  if (layerIdx > 0) {
    const lowerLayer = LAYER_ORDER[layerIdx - 1];
    const missing = findMissingStretches(fromM, toM, lowerLayerApprovedIntervals);
    if (missing.length > 0) {
      const ranges = missing.map(([a, b]) => `${formatChainage(a)} to ${formatChainage(b)}`).join(', ');
      return { ok: false, status: 400, error: `${lowerLayer} not approved on ${ranges}` };
    }
  }
  const overlaps = findOverlaps(fromM, toM, sameLayerExistingIntervals);
  if (overlaps.length > 0) {
    const ranges = overlaps.map(([a, b]) => `${formatChainage(a)} to ${formatChainage(b)}`).join(', ');
    return { ok: false, status: 409, error: `${layer} overlaps existing/approved RFI on ${ranges}` };
  }
  return { ok: true };
}
