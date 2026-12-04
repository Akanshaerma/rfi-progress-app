const express = require("express");
const {
  createRfi,
  updateRfi,
  transitionRfi,
  listRfis,
  getProgressSummary,
  getAuditLogs,
  upsertMonthlyPlan,
  bulkUpsertMonthlyPlans,
  getStuckStretches,
  getStripView,
  listPackages,
  createPackage,
  listLayers,
  updateLayerOrder,
  listUsers,
  createUser,
} = require("../services/rfiService");

const router = express.Router();

function parsePositiveId(raw) {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) {
    throw Object.assign(new Error(`Invalid numeric id '${raw}'.`), { status: 400 });
  }
  return id;
}

router.get("/health", (req, res) => {
  res.json({ status: "ok" });
});

router.get("/rfis", async (req, res, next) => {
  try {
    const data = await listRfis({
      packageCode: req.query.package_code || "PKG-1",
      layerName: req.query.layer,
      status: req.query.status,
    });
    res.json({ rfis: data });
  } catch (err) {
    next(err);
  }
});

router.post("/rfis", async (req, res, next) => {
  try {
    const created = await createRfi(req.body || {});
    res.status(201).json({ rfi: created });
  } catch (err) {
    next(err);
  }
});

router.patch("/rfis/:id", async (req, res, next) => {
  try {
    const updated = await updateRfi(parsePositiveId(req.params.id), req.body || {});
    res.json({ rfi: updated });
  } catch (err) {
    next(err);
  }
});

router.post("/rfis/:id/transition", async (req, res, next) => {
  try {
    const body = req.body || {};
    const result = await transitionRfi(parsePositiveId(req.params.id), {
      nextStatus: body.next_status,
      actorId: body.actor_id,
      actorRole: body.actor_role,
      expectedVersion: body.expected_version,
      assignedEngineerId: body.assigned_engineer_id,
      rejectionReason: body.rejection_reason,
      approvedFromChainage: body.approved_from_chainage,
      approvedToChainage: body.approved_to_chainage,
    });
    res.json(result);
  } catch (err) {
    next(err);
  }
});

router.get("/progress", async (req, res, next) => {
  try {
    const data = await getProgressSummary({
      packageCode: req.query.package_code || "PKG-1",
      monthLabel: req.query.month || "2026-12",
    });
    res.json({ summary: data.summary, timeline: data.timeline });
  } catch (err) {
    next(err);
  }
});

router.get("/audit-logs", async (req, res, next) => {
  try {
    const logs = await getAuditLogs(req.query.limit || 50);
    res.json({ logs });
  } catch (err) {
    next(err);
  }
});

router.post("/monthly-plans", async (req, res, next) => {
  try {
    const body = req.body || {};
    const plan = await upsertMonthlyPlan({
      packageCode: body.package_code || "PKG-1",
      monthLabel: body.month_label || "2026-12",
      layerName: body.layer_name,
      plannedKm: body.planned_km,
      actorId: body.actor_id,
      actorRole: body.actor_role,
    });
    res.status(201).json({ plan });
  } catch (err) {
    next(err);
  }
});

router.post("/monthly-plans/bulk", async (req, res, next) => {
  try {
    const body = req.body || {};
    const plans = await bulkUpsertMonthlyPlans({
      packageCode: body.package_code || "PKG-1",
      monthLabel: body.month_label || "2026-12",
      plans: body.plans,
      csvText: body.csv_text,
      actorId: body.actor_id,
      actorRole: body.actor_role,
    });
    res.status(201).json({ plans });
  } catch (err) {
    next(err);
  }
});

router.get("/stuck-stretches", async (req, res, next) => {
  try {
    const data = await getStuckStretches({
      packageCode: req.query.package_code || "PKG-1",
    });
    res.json(data);
  } catch (err) {
    next(err);
  }
});

router.get("/strip-view", async (req, res, next) => {
  try {
    const data = await getStripView({
      packageCode: req.query.package_code || "PKG-1",
      stepM: req.query.step_m || 500,
    });
    res.json(data);
  } catch (err) {
    next(err);
  }
});

router.get("/packages", async (req, res, next) => {
  try {
    const packages = await listPackages();
    res.json({ packages });
  } catch (err) {
    next(err);
  }
});

router.post("/packages", async (req, res, next) => {
  try {
    const body = req.body || {};
    const pkg = await createPackage({
      code: body.code,
      name: body.name,
      fromChainage: body.from_chainage || "0+000",
      toChainage: body.to_chainage || "20+000",
      actorId: body.actor_id,
      actorRole: body.actor_role,
    });
    res.status(201).json({ package: pkg });
  } catch (err) {
    next(err);
  }
});

router.get("/layers", async (req, res, next) => {
  try {
    const layers = await listLayers();
    res.json({ layers });
  } catch (err) {
    next(err);
  }
});

router.put("/layers/order", async (req, res, next) => {
  try {
    const body = req.body || {};
    const layers = await updateLayerOrder({
      layerNames: body.layer_names,
      actorId: body.actor_id,
      actorRole: body.actor_role,
    });
    res.json({ layers });
  } catch (err) {
    next(err);
  }
});

router.get("/users", async (req, res, next) => {
  try {
    const users = await listUsers();
    res.json({ users });
  } catch (err) {
    next(err);
  }
});

router.post("/users", async (req, res, next) => {
  try {
    const body = req.body || {};
    const user = await createUser({
      name: body.name,
      email: body.email,
      role: body.role,
      actorId: body.actor_id,
      actorRole: body.actor_role,
    });
    res.status(201).json({ user });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
