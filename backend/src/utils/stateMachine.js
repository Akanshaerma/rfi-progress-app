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
      reason: `Cannot transition from '${currentStatus}' to '${nextStatus}'.`,
    };
  }
  if (!nextMap[nextStatus].includes(actorRole)) {
    return {
      allowed: false,
      reason: `Role '${actorRole}' cannot transition '${currentStatus}' to '${nextStatus}'.`,
    };
  }
  return { allowed: true };
}

module.exports = { canTransition };
