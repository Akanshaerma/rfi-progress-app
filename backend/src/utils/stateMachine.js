const ALLOWED_TRANSITIONS = {
  Draft: {
    Submitted: ["contractor"],
  },
  Submitted: {
    Scheduled: ["engineer", "admin"],
  },
  Scheduled: {
    Inspected: ["engineer", "admin"],
  },
  Inspected: {
    Approved: ["engineer", "admin"],
    Rejected: ["engineer", "admin"],
    "Partly approved": ["engineer", "admin"],
  },
  Rejected: {
    Submitted: ["contractor"],
  },
  "Partly approved": {},
  Approved: {},
};

function canTransition(currentStatus, nextStatus, actorRole) {
  const nextMap = ALLOWED_TRANSITIONS[currentStatus];
  if (!nextMap || !nextMap[nextStatus]) {
    return {
      allowed: false,
      code: "INVALID_TRANSITION",
      reason: `Cannot transition from '${currentStatus}' to '${nextStatus}'.`,
    };
  }
  if (!nextMap[nextStatus].includes(actorRole)) {
    return {
      allowed: false,
      code: "FORBIDDEN_ROLE",
      reason: `Role '${actorRole}' cannot transition '${currentStatus}' to '${nextStatus}'.`,
    };
  }
  return { allowed: true };
}

function stripRevisionSuffix(rfiNumber) {
  return String(rfiNumber || "").replace(/\/R\d+$/, "");
}

function getMaxRevisionNumber(existingRfiNumbers, baseNumber, fallbackRev = 0) {
  let maxRev = Number(fallbackRev || 0);
  const prefix = `${baseNumber}/R`;
  for (const num of existingRfiNumbers || []) {
    const str = String(num || "");
    if (!str.startsWith(prefix)) continue;
    const suffix = Number(str.slice(prefix.length));
    if (Number.isInteger(suffix) && suffix > maxRev) {
      maxRev = suffix;
    }
  }
  return maxRev;
}

module.exports = { canTransition, stripRevisionSuffix, getMaxRevisionNumber };
