const express = require("express");
const {
  createRfi,
  transitionRfi,
  listRfis,
  getProgressSummary,
  getAuditLogs,
  upsertMonthlyPlan,
  getStuckStretches,
  getStripView,
} = require("../services/rfiService");

const router = express.Router();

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
    const created = await createRfi(req.body);
    res.status(201).json({ rfi: created });
  } catch (err) {
    next(err);
  }
});

router.post("/rfis/:id/transition", async (req, res, next) => {
  try {
    const result = await transitionRfi(Number(req.params.id), {
      nextStatus: req.body.next_status,
      actorId: req.body.actor_id,
      actorRole: req.body.actor_role,
      expectedVersion: req.body.expected_version,
      assignedEngineerId: req.body.assigned_engineer_id,
      rejectionReason: req.body.rejection_reason,
      approvedToChainage: req.body.approved_to_chainage,
    });
    res.json(result);
  } catch (err) {
    next(err);
  }
});

router.get("/progress", async (req, res, next) => {
  try {
    const summary = await getProgressSummary({
      packageCode: req.query.package_code || "PKG-1",
      monthLabel: req.query.month || "2026-12",
    });
    res.json({ summary });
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
    const plan = await upsertMonthlyPlan({
      packageCode: req.body.package_code || "PKG-1",
      monthLabel: req.body.month_label || "2026-12",
      layerName: req.body.layer_name,
      plannedKm: req.body.planned_km,
    });
    res.status(201).json({ plan });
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

module.exports = router;
