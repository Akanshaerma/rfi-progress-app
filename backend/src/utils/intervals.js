const { formatChainage } = require("./chainage");

function mergeIntervals(ranges) {
  if (!ranges || ranges.length === 0) return [];

  const clean = ranges
    .map((r) => ({ from_m: Number(r.from_m), to_m: Number(r.to_m) }))
    .filter((r) => r.to_m > r.from_m)
    .sort((a, b) => a.from_m - b.from_m || a.to_m - b.to_m);

  const merged = [clean[0]];
  for (let i = 1; i < clean.length; i++) {
    const prev = merged[merged.length - 1];
    const curr = clean[i];
    if (curr.from_m <= prev.to_m) {
      prev.to_m = Math.max(prev.to_m, curr.to_m);
    } else {
      merged.push({ ...curr });
    }
  }
  return merged;
}

function findMissingGaps(reqFrom, reqTo, lowerLayerRanges) {
  const merged = mergeIntervals(lowerLayerRanges);
  const gaps = [];
  let cursor = Number(reqFrom);
  const end = Number(reqTo);

  for (const seg of merged) {
    if (seg.to_m <= cursor) continue;
    if (seg.from_m >= end) break;
    if (seg.from_m > cursor) {
      gaps.push({ from_m: cursor, to_m: Math.min(seg.from_m, end) });
    }
    cursor = Math.max(cursor, seg.to_m);
  }

  if (cursor < end) {
    gaps.push({ from_m: cursor, to_m: end });
  }
  return gaps;
}

function formatMissingMessage(lowerLayerName, gaps) {
  const text = gaps
    .map((g) => `${formatChainage(g.from_m)} to ${formatChainage(g.to_m)}`)
    .join(", ");
  return `${lowerLayerName} not approved on ${text}`;
}

function hasRangeOverlap(reqFrom, reqTo, existingRanges) {
  const s = Number(reqFrom);
  const e = Number(reqTo);
  return existingRanges.some((r) => {
    const rs = Number(r.from_m);
    const re = Number(r.to_m);
    return Math.max(s, rs) < Math.min(e, re);
  });
}

function totalApprovedKm(approvedRanges) {
  const merged = mergeIntervals(approvedRanges);
  const meters = merged.reduce((sum, r) => sum + (r.to_m - r.from_m), 0);
  return Number((meters / 1000).toFixed(3));
}

function intersectionMeters(fromM, toM, ranges) {
  const s = Number(fromM);
  const e = Number(toM);
  if (e <= s) return 0;
  const merged = mergeIntervals(ranges);
  let covered = 0;
  for (const r of merged) {
    const overlapStart = Math.max(s, r.from_m);
    const overlapEnd = Math.min(e, r.to_m);
    if (overlapEnd > overlapStart) {
      covered += overlapEnd - overlapStart;
    }
  }
  return covered;
}

module.exports = {
  mergeIntervals,
  findMissingGaps,
  formatMissingMessage,
  hasRangeOverlap,
  totalApprovedKm,
  intersectionMeters,
};
