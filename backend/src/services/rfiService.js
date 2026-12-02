const { pool } = require("../db/pool");
const { parseChainage, formatChainage } = require("../utils/chainage");
const {
  findMissingGaps,
  formatMissingMessage,
  hasRangeOverlap,
  totalApprovedKm,
} = require("../utils/intervals");
const { canTransition } = require("../utils/stateMachine");

async function getContextIds(client, packageCode = "PKG-1", layerName) {
  const pkgRes = await client.query(
    "SELECT id, code, name, start_m, end_m FROM packages WHERE code = $1",
    [packageCode]
  );
  if (pkgRes.rowCount === 0) {
    throw Object.assign(new Error(`Package '${packageCode}' not found.`), { status: 404 });
  }

  const layerRes = await client.query(
    "SELECT id, name, seq_order FROM layers WHERE name = $1",
    [layerName]
  );
  if (layerRes.rowCount === 0) {
    throw Object.assign(new Error(`Layer '${layerName}' not found.`), { status: 404 });
  }

  let prevLayer = null;
  if (layerRes.rows[0].seq_order > 1) {
    const prevRes = await client.query(
      "SELECT id, name, seq_order FROM layers WHERE seq_order = $1",
      [layerRes.rows[0].seq_order - 1]
    );
    prevLayer = prevRes.rows[0] || null;
  }

  return { pkg: pkgRes.rows[0], layer: layerRes.rows[0], prevLayer };
}

async function getUserByRoleOrId(client, actorId, actorRole) {
  if (actorId) {
    const res = await client.query("SELECT id, name, role FROM users WHERE id = $1", [actorId]);
    if (res.rowCount > 0) return res.rows[0];
  }
  const role = actorRole || "contractor";
  const res = await client.query("SELECT id, name, role FROM users WHERE role = $1 LIMIT 1", [role]);
  return res.rows[0] || { id: 1, name: "System User", role };
}

async function logAudit(client, { entityType, entityId, actor, action, oldValue, newValue }) {
  await client.query(
    `INSERT INTO audit_logs (entity_type, entity_id, actor_id, actor_role, action, old_value, new_value)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      entityType,
      entityId,
      actor?.id || null,
      actor?.role || null,
      action,
      oldValue ? JSON.stringify(oldValue) : null,
      newValue ? JSON.stringify(newValue) : null,
    ]
  );
}

async function validateLayerRules(client, { packageId, layer, prevLayer, fromM, toM, excludeRfiId = null }) {
  if (prevLayer) {
    const depRes = await client.query(
      `SELECT from_m, to_m FROM approved_stretches
       WHERE package_id = $1 AND layer_id = $2`,
      [packageId, prevLayer.id]
    );
    const gaps = findMissingGaps(fromM, toM, depRes.rows);
    if (gaps.length > 0) {
      throw Object.assign(new Error(formatMissingMessage(prevLayer.name, gaps)), {
        status: 400,
        code: "LOWER_LAYER_GAP",
        gaps: gaps.map((g) => ({
          from_m: g.from_m,
          to_m: g.to_m,
          from_chainage: formatChainage(g.from_m),
          to_chainage: formatChainage(g.to_m),
        })),
      });
    }
  }

  const params = [packageId, layer.id];
  let excludeSql = "";
  if (excludeRfiId) {
    excludeSql = "AND id <> $3";
    params.push(excludeRfiId);
  }

  const existingRes = await client.query(
    `SELECT id, rfi_number, from_m, to_m, status FROM rfis
     WHERE package_id = $1 AND layer_id = $2
       AND status IN ('Submitted', 'Scheduled', 'Inspected', 'Approved', 'Partly approved')
       ${excludeSql}`,
    params
  );

  if (hasRangeOverlap(fromM, toM, existingRes.rows)) {
    throw Object.assign(
      new Error(
        `Overlapping RFI exists on ${layer.name} for chainage ${formatChainage(fromM)} to ${formatChainage(toM)}.`
      ),
      { status: 409, code: "RFI_OVERLAP" }
    );
  }
}

async function createRfi(payload) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const fromM = parseChainage(payload.from_chainage);
    const toM = parseChainage(payload.to_chainage);
    if (toM <= fromM) {
      throw Object.assign(new Error("to_chainage must be greater than from_chainage."), { status: 400 });
    }

    const { pkg, layer, prevLayer } = await getContextIds(
      client,
      payload.package_code || "PKG-1",
      payload.layer_name
    );

    if (fromM < pkg.start_m || toM > pkg.end_m) {
      throw Object.assign(
        new Error(`Chainage must be within ${pkg.code} (${formatChainage(pkg.start_m)} to ${formatChainage(pkg.end_m)}).`),
        { status: 400 }
      );
    }

    const actor = await getUserByRoleOrId(client, payload.actor_id, payload.actor_role || "contractor");
    const submitImmediately = Boolean(payload.submit);

    if (submitImmediately) {
      await validateLayerRules(client, { packageId: pkg.id, layer, prevLayer, fromM, toM });
    }

    const seqRes = await client.query("SELECT COALESCE(MAX(id), 0) + 1 AS next_id FROM rfis");
    const rfiNumber = `RFI-${pkg.code}-${layer.name}-${String(seqRes.rows[0].next_id).padStart(4, "0")}`;
    const initialStatus = submitImmediately ? "Submitted" : "Draft";

    const insRes = await client.query(
      `INSERT INTO rfis (
        rfi_number, package_id, layer_id, contractor_id, from_m, to_m, status
      ) VALUES ($1, $2, $3, $4, $5, $6, $7)
      RETURNING *`,
      [rfiNumber, pkg.id, layer.id, actor.id, fromM, toM, initialStatus]
    );

    const created = insRes.rows[0];
    await logAudit(client, {
      entityType: "rfi",
      entityId: created.id,
      actor,
      action: submitImmediately ? "CREATE_AND_SUBMIT_RFI" : "CREATE_DRAFT_RFI",
      oldValue: null,
      newValue: created,
    });

    await client.query("COMMIT");
    return formatRfiResponse(created, pkg.code, layer.name);
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

async function transitionRfi(rfiId, { nextStatus, actorId, actorRole, expectedVersion, assignedEngineerId, rejectionReason, approvedToChainage }) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const rfiRes = await client.query(
      `SELECT r.*, l.name AS layer_name, l.seq_order, p.code AS package_code
       FROM rfis r
       JOIN layers l ON r.layer_id = l.id
       JOIN packages p ON r.package_id = p.id
       WHERE r.id = $1
       FOR UPDATE OF r`,
      [rfiId]
    );

    if (rfiRes.rowCount === 0) {
      throw Object.assign(new Error(`RFI #${rfiId} not found.`), { status: 404 });
    }

    const rfi = rfiRes.rows[0];
    const actor = await getUserByRoleOrId(client, actorId, actorRole);

    if (expectedVersion !== undefined && Number(expectedVersion) !== Number(rfi.version)) {
      throw Object.assign(
        new Error(`Concurrency conflict: RFI was modified by another user (expected version ${expectedVersion}, current ${rfi.version}).`),
        { status: 409, code: "VERSION_CONFLICT" }
      );
    }

    const check = canTransition(rfi.status, nextStatus, actor.role);
    if (!check.allowed) {
      throw Object.assign(new Error(check.reason), { status: 400, code: "INVALID_TRANSITION" });
    }

    const layerObj = { id: rfi.layer_id, name: rfi.layer_name, seq_order: rfi.seq_order };
    let prevLayer = null;
    if (rfi.seq_order > 1) {
      const prevRes = await client.query("SELECT id, name, seq_order FROM layers WHERE seq_order = $1", [
        rfi.seq_order - 1,
      ]);
      prevLayer = prevRes.rows[0] || null;
    }

    if (nextStatus === "Submitted") {
      await validateLayerRules(client, {
        packageId: rfi.package_id,
        layer: layerObj,
        prevLayer,
        fromM: rfi.from_m,
        toM: rfi.to_m,
        excludeRfiId: rfi.id,
      });
    }

    let childRfi = null;
    let finalToM = rfi.to_m;

    if (nextStatus === "Partly approved") {
      if (!approvedToChainage) {
        throw Object.assign(new Error("approved_to_chainage is required for Partly approved."), { status: 400 });
      }
      const splitM = parseChainage(approvedToChainage);
      if (splitM <= rfi.from_m || splitM >= rfi.to_m) {
        throw Object.assign(
          new Error(`approved_to_chainage must be strictly between ${formatChainage(rfi.from_m)} and ${formatChainage(rfi.to_m)}.`),
          { status: 400 }
        );
      }

      await validateLayerRules(client, {
        packageId: rfi.package_id,
        layer: layerObj,
        prevLayer,
        fromM: rfi.from_m,
        toM: splitM,
        excludeRfiId: rfi.id,
      });

      finalToM = splitM;

      await client.query(
        `INSERT INTO approved_stretches (package_id, layer_id, rfi_id, from_m, to_m, approved_by)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [rfi.package_id, rfi.layer_id, rfi.id, rfi.from_m, splitM, actor.id]
      );

      const baseNumber = String(rfi.rfi_number).replace(/\/R\d+$/, "");
      const nextRev = Number(rfi.revision_no || 0) + 1;
      const childNum = `${baseNumber}/R${nextRev}`;
      const childRes = await client.query(
        `INSERT INTO rfis (
          rfi_number, package_id, layer_id, contractor_id, assigned_engineer_id,
          from_m, to_m, status, rejection_reason, parent_rfi_id, revision_no
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'Draft', $8, $9, $10)
        RETURNING *`,
        [
          childNum,
          rfi.package_id,
          rfi.layer_id,
          rfi.contractor_id,
          rfi.assigned_engineer_id,
          splitM,
          rfi.to_m,
          rejectionReason || `Balance stretch from partial approval of ${rfi.rfi_number}`,
          rfi.id,
          nextRev,
        ]
      );
      childRfi = childRes.rows[0];
    }

    if (nextStatus === "Approved") {
      await validateLayerRules(client, {
        packageId: rfi.package_id,
        layer: layerObj,
        prevLayer,
        fromM: rfi.from_m,
        toM: rfi.to_m,
        excludeRfiId: rfi.id,
      });

      await client.query(
        `INSERT INTO approved_stretches (package_id, layer_id, rfi_id, from_m, to_m, approved_by)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [rfi.package_id, rfi.layer_id, rfi.id, rfi.from_m, rfi.to_m, actor.id]
      );
    }

    const nextRevisionNo =
      rfi.status === "Rejected" && nextStatus === "Submitted"
        ? Number(rfi.revision_no || 0) + 1
        : rfi.revision_no;
    const baseNumber = String(rfi.rfi_number).replace(/\/R\d+$/, "");
    const nextRfiNumber =
      rfi.status === "Rejected" && nextStatus === "Submitted"
        ? `${baseNumber}/R${nextRevisionNo}`
        : rfi.rfi_number;

    const updRes = await client.query(
      `UPDATE rfis
       SET rfi_number = $1,
           revision_no = $2,
           status = $3::text,
           to_m = $4,
           assigned_engineer_id = COALESCE($5, assigned_engineer_id),
           rejection_reason = COALESCE($6, rejection_reason),
           scheduled_at = CASE WHEN $3::text = 'Scheduled' THEN NOW() ELSE scheduled_at END,
           inspected_at = CASE WHEN $3::text = 'Inspected' THEN NOW() ELSE inspected_at END,
           version = version + 1,
           updated_at = NOW()
       WHERE id = $7
       RETURNING *`,
      [nextRfiNumber, nextRevisionNo, nextStatus, finalToM, assignedEngineerId || null, rejectionReason || null, rfi.id]
    );

    const updated = updRes.rows[0];

    await logAudit(client, {
      entityType: "rfi",
      entityId: rfi.id,
      actor,
      action: `STATUS_${nextStatus.toUpperCase().replace(/\s+/g, "_")}`,
      oldValue: { status: rfi.status, from_m: rfi.from_m, to_m: rfi.to_m, version: rfi.version },
      newValue: {
        status: updated.status,
        from_m: updated.from_m,
        to_m: updated.to_m,
        version: updated.version,
        child_rfi_id: childRfi ? childRfi.id : null,
      },
    });

    if (childRfi) {
      await logAudit(client, {
        entityType: "rfi",
        entityId: childRfi.id,
        actor,
        action: "CREATE_REVISED_CHILD_RFI",
        oldValue: null,
        newValue: childRfi,
      });
    }

    await client.query("COMMIT");
    return {
      rfi: formatRfiResponse(updated, rfi.package_code, rfi.layer_name),
      revised_rfi: childRfi ? formatRfiResponse(childRfi, rfi.package_code, rfi.layer_name) : null,
    };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

async function listRfis({ packageCode = "PKG-1", layerName, status }) {
  const params = [packageCode];
  let where = "WHERE p.code = $1";
  if (layerName) {
    params.push(layerName);
    where += ` AND l.name = $${params.length}`;
  }
  if (status) {
    params.push(status);
    where += ` AND r.status = $${params.length}`;
  }

  const res = await pool.query(
    `SELECT r.*, l.name AS layer_name, p.code AS package_code
     FROM rfis r
     JOIN layers l ON r.layer_id = l.id
     JOIN packages p ON r.package_id = p.id
     ${where}
     ORDER BY r.id DESC`,
    params
  );

  return res.rows.map((row) => formatRfiResponse(row, row.package_code, row.layer_name));
}

async function getProgressSummary({ packageCode = "PKG-1", monthLabel = "2026-12" }) {
  const pkgRes = await pool.query("SELECT id, code, name FROM packages WHERE code = $1", [packageCode]);
  if (pkgRes.rowCount === 0) {
    throw Object.assign(new Error(`Package '${packageCode}' not found.`), { status: 404 });
  }
  const pkg = pkgRes.rows[0];

  const layersRes = await pool.query("SELECT id, name, seq_order FROM layers ORDER BY seq_order ASC");
  const stretchesRes = await pool.query(
    "SELECT layer_id, from_m, to_m FROM approved_stretches WHERE package_id = $1",
    [pkg.id]
  );
  const plansRes = await pool.query(
    "SELECT layer_id, planned_km FROM monthly_plans WHERE package_id = $1 AND month_label = $2",
    [pkg.id, monthLabel]
  );

  const planMap = new Map(plansRes.rows.map((p) => [p.layer_id, Number(p.planned_km)]));

  return layersRes.rows.map((layer) => {
    const layerRanges = stretchesRes.rows.filter((s) => s.layer_id === layer.id);
    const achievedKm = totalApprovedKm(layerRanges);
    const plannedKm = planMap.get(layer.id) || 0;
    const pct = plannedKm > 0 ? Number(((achievedKm / plannedKm) * 100).toFixed(1)) : 0;

    return {
      layer: layer.name,
      seq_order: layer.seq_order,
      achieved_km: achievedKm,
      planned_km: plannedKm,
      achievement_pct: pct,
    };
  });
}

async function getAuditLogs(limit = 50) {
  const res = await pool.query(
    `SELECT a.*, u.name AS actor_name
     FROM audit_logs a
     LEFT JOIN users u ON a.actor_id = u.id
     ORDER BY a.id DESC
     LIMIT $1`,
    [Number(limit) || 50]
  );
  return res.rows;
}

function formatRfiResponse(row, packageCode, layerName) {
  return {
    id: row.id,
    rfi_number: row.rfi_number,
    package_code: packageCode,
    layer_name: layerName,
    from_m: row.from_m,
    to_m: row.to_m,
    from_chainage: formatChainage(row.from_m),
    to_chainage: formatChainage(row.to_m),
    length_m: row.to_m - row.from_m,
    status: row.status,
    rejection_reason: row.rejection_reason,
    parent_rfi_id: row.parent_rfi_id,
    revision_no: row.revision_no,
    version: row.version,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

async function upsertMonthlyPlan({ packageCode = "PKG-1", monthLabel = "2026-12", layerName, plannedKm }) {
  const pkgRes = await pool.query("SELECT id, code FROM packages WHERE code = $1", [packageCode]);
  if (pkgRes.rowCount === 0) {
    throw Object.assign(new Error(`Package '${packageCode}' not found.`), { status: 404 });
  }
  const layerRes = await pool.query("SELECT id, name FROM layers WHERE name = $1", [layerName]);
  if (layerRes.rowCount === 0) {
    throw Object.assign(new Error(`Layer '${layerName}' not found.`), { status: 400 });
  }
  const km = Number(plannedKm);
  if (!Number.isFinite(km) || km < 0) {
    throw Object.assign(new Error("planned_km must be a non-negative number."), { status: 400 });
  }
  const res = await pool.query(
    `INSERT INTO monthly_plans (package_id, layer_id, month_label, planned_km)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (package_id, layer_id, month_label)
     DO UPDATE SET planned_km = EXCLUDED.planned_km
     RETURNING *`,
    [pkgRes.rows[0].id, layerRes.rows[0].id, monthLabel, km]
  );
  return { ...res.rows[0], package_code: pkgRes.rows[0].code, layer_name: layerRes.rows[0].name };
}

async function getStuckStretches({ packageCode = "PKG-1" }) {
  const pkgRes = await pool.query("SELECT id, code FROM packages WHERE code = $1", [packageCode]);
  if (pkgRes.rowCount === 0) {
    throw Object.assign(new Error(`Package '${packageCode}' not found.`), { status: 404 });
  }
  const pkgId = pkgRes.rows[0].id;
  const layersRes = await pool.query("SELECT id, name, seq_order FROM layers ORDER BY seq_order ASC");
  const layerBySeq = new Map(layersRes.rows.map((l) => [l.seq_order, l]));

  const stretchesRes = await pool.query(
    `SELECT a.*, l.name AS layer_name, l.seq_order
     FROM approved_stretches a
     JOIN layers l ON a.layer_id = l.id
     WHERE a.package_id = $1
     ORDER BY a.from_m ASC`,
    [pkgId]
  );

  const rfisRes = await pool.query(
    `SELECT r.*, l.name AS layer_name, l.seq_order
     FROM rfis r
     JOIN layers l ON r.layer_id = l.id
     WHERE r.package_id = $1`,
    [pkgId]
  );

  const nowMs = Date.now();
  const stuckNextLayer = [];

  for (const s of stretchesRes.rows) {
    const nextLayer = layerBySeq.get(s.seq_order + 1);
    if (!nextLayer) continue;

    const daysSinceApproval = Math.floor((nowMs - new Date(s.approved_at).getTime()) / (1000 * 60 * 60 * 24));
    if (daysSinceApproval <= 30) continue;

    const hasNextStarted = rfisRes.rows.some(
      (r) =>
        r.layer_id === nextLayer.id &&
        r.status !== "Draft" &&
        r.status !== "Rejected" &&
        Math.max(Number(r.from_m), Number(s.from_m)) < Math.min(Number(r.to_m), Number(s.to_m))
    );

    if (!hasNextStarted) {
      stuckNextLayer.push({
        type: "STUCK_NEXT_LAYER",
        layer: s.layer_name,
        next_layer: nextLayer.name,
        from_m: s.from_m,
        to_m: s.to_m,
        from_chainage: formatChainage(s.from_m),
        to_chainage: formatChainage(s.to_m),
        days_since_approval: daysSinceApproval,
        reason: `${s.layer_name} approved ${daysSinceApproval}d ago (${formatChainage(s.from_m)} - ${formatChainage(s.to_m)}), ${nextLayer.name} not started`,
      });
    }
  }

  const overdueInspections = rfisRes.rows
    .filter((r) => r.status === "Submitted" || r.status === "Scheduled")
    .map((r) => {
      const refTime = r.status === "Scheduled" && r.scheduled_at ? r.scheduled_at : r.updated_at || r.created_at;
      const hoursPending = Math.floor((nowMs - new Date(refTime).getTime()) / (1000 * 60 * 60));
      return {
        type: "OVERDUE_INSPECTION",
        rfi_id: r.id,
        rfi_number: r.rfi_number,
        layer: r.layer_name,
        status: r.status,
        from_m: r.from_m,
        to_m: r.to_m,
        from_chainage: formatChainage(r.from_m),
        to_chainage: formatChainage(r.to_m),
        hours_pending: hoursPending,
        reason: `${r.rfi_number} (${r.layer_name} ${formatChainage(r.from_m)} - ${formatChainage(r.to_m)}) pending in ${r.status} for ${hoursPending}h`,
      };
    })
    .filter((item) => item.hours_pending > 48);

  return {
    stuck_next_layer: stuckNextLayer,
    overdue_inspections: overdueInspections,
  };
}

async function getStripView({ packageCode = "PKG-1", stepM = 500 }) {
  const pkgRes = await pool.query("SELECT id, code, name, start_m, end_m FROM packages WHERE code = $1", [packageCode]);
  if (pkgRes.rowCount === 0) {
    throw Object.assign(new Error(`Package '${packageCode}' not found.`), { status: 404 });
  }
  const pkg = pkgRes.rows[0];
  const step = Math.max(100, Number(stepM) || 500);

  const layersRes = await pool.query("SELECT id, name, seq_order FROM layers ORDER BY seq_order ASC");
  const stretchesRes = await pool.query(
    "SELECT layer_id, from_m, to_m FROM approved_stretches WHERE package_id = $1",
    [pkg.id]
  );
  const rfisRes = await pool.query(
    `SELECT r.*, l.name AS layer_name
     FROM rfis r
     JOIN layers l ON r.layer_id = l.id
     WHERE r.package_id = $1
     ORDER BY r.id DESC`,
    [pkg.id]
  );

  const segments = [];
  for (let start = pkg.start_m; start < pkg.end_m; start += step) {
    segments.push({
      from_m: start,
      to_m: Math.min(start + step, pkg.end_m),
      from_chainage: formatChainage(start),
      to_chainage: formatChainage(Math.min(start + step, pkg.end_m)),
    });
  }

  const rows = layersRes.rows.map((layer) => {
    const approvedForLayer = stretchesRes.rows.filter((s) => s.layer_id === layer.id);
    const rfisForLayer = rfisRes.rows.filter((r) => r.layer_id === layer.id);

    const cells = segments.map((seg) => {
      const matchingRfis = rfisForLayer
        .filter((r) => Math.max(Number(r.from_m), seg.from_m) < Math.min(Number(r.to_m), seg.to_m))
        .map((r) => formatRfiResponse(r, pkg.code, layer.name));

      const isApproved = approvedForLayer.some(
        (a) => Math.max(Number(a.from_m), seg.from_m) < Math.min(Number(a.to_m), seg.to_m)
      );
      const hasInspection = matchingRfis.some((r) =>
        ["Submitted", "Scheduled", "Inspected"].includes(r.status)
      );
      const hasRejected = matchingRfis.some((r) => r.status === "Rejected");

      let state = "not_started";
      if (isApproved) state = "approved";
      else if (hasInspection) state = "under_inspection";
      else if (hasRejected) state = "rejected";

      return { ...seg, state, rfis: matchingRfis };
    });

    return { layer: layer.name, seq_order: layer.seq_order, cells };
  });

  return { package_code: pkg.code, start_m: pkg.start_m, end_m: pkg.end_m, step_m: step, rows };
}

module.exports = {
  createRfi,
  transitionRfi,
  listRfis,
  getProgressSummary,
  getAuditLogs,
  upsertMonthlyPlan,
  getStuckStretches,
  getStripView,
};
