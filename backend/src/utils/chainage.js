function parseChainage(input) {
  const match = /^(\d+)\+(\d{1,3})$/.exec(String(input).trim());
  if (!match) {
    throw Object.assign(
      new Error(`Invalid chainage "${input}". Use km+m format like 10+500.`),
      { status: 400, code: "INVALID_CHAINAGE" }
    );
  }
  const km = Number(match[1]);
  const meters = Number(match[2]);
  if (meters >= 1000) {
    throw Object.assign(
      new Error(`Meters part must be under 1000 in "${input}".`),
      { status: 400, code: "INVALID_CHAINAGE" }
    );
  }
  return km * 1000 + meters;
}

function formatChainage(totalMeters) {
  const val = Math.round(Number(totalMeters));
  const km = Math.floor(val / 1000);
  const rem = val % 1000;
  return `${km}+${String(rem).padStart(3, "0")}`;
}

module.exports = { parseChainage, formatChainage };
