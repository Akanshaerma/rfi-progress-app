const { pool } = require("../db/pool");
const { parseChainage, formatChainage } = require("../utils/chainage");
const {
  mergeIntervals,
  findMissingGaps,
  formatMissingMessage,
  hasRangeOverlap,
  totalApprovedKm,
  intersectionMeters,
} = require("../utils/intervals");
const { canTransition, stripRevisionSuffix, getMaxRevisionNumber } = require("../utils/stateMachine");

function assertExpectedVersion(expectedVersion, currentVersion) {
  if (expectedVersion === undefined || expectedVersion === null || expectedVersion === "") {
    throw Object.assign(
      new Error("expected_version is required for RFI updates and transitions."),
      { status: 400, code: "EXPECTED_VERSION_REQUIRED" }
    );
  }
  const parsed = Number(expectedVersion);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw Object.assign(
      new Error(`Invalid expected_version '${expectedVersion}'.`),
      { status: 400, code: "INVALID_EXPECTED_VERSION" }
    );
  }
  if (parsed !== Number(currentVersion)) {
    throw Object.assign(
      new Error(`Concurrency conflict: RFI was modified by another user (expected version ${expectedVersion}, current ${currentVersion}).`),
      { status: 409, code: "VERSION_CONFLICT" }
    );
  }
}

async function getRevisionBaseAndMax(client, rfiNumber, currentRevisionNo) {
  const baseNumber = stripRevisionSuffix(rfiNumber);
  const escapedBase = baseNumber.replace(/[\\%_]/g, "\\$&");
  const revRes = await client.query(
    "SELECT rfi_number FROM rfis WHERE rfi_number LIKE $1::text ESCAPE '\\'",
    [`${escapedBase}/R%`]
  );
  const maxRev = getMaxRevisionNumber(
    revRes.rows.map((row) => row.rfi_number),
    baseNumber,
    currentRevisionNo
  );
  return { baseNumber, maxRev };
}

async function getContextIds(client, packageCode = "PKG-1", layerName) {
  const pkgRes = await client.query(
    "SELECT id, code, name, start_m, end_m FROM packages WHERE code = $1::text",
    [packageCode]
  );
  if (pkgRes.rowCount === 0) {
    throw Object.assign(new Error(`Package '${packageCode}' not found.`), { status: 404 });
  }

  const layerRes = await client.query(
    "SELECT id, name, seq_order FROM layers WHERE name = $1::text",
    [layerName]
  );
  if (layerRes.rowCount === 0) {
    throw Object.assign(new Error(`Layer '${layerName}' not found.`), { status: 404 });
  }

  let prevLayer = null;
  if (layerRes.rows[0].seq_order > 1) {
    const prevRes = await client.query(
      "SELECT id, name, seq_order FROM layers WHERE seq_order = $1::integer",
      [layerRes.rows[0].seq_order - 1]
    );
    prevLayer = prevRes.rows[0] || null;
  }

  return { pkg: pkgRes.rows[0], layer: layerRes.rows[0], prevLayer };
}

async function getUserByRoleOrId(client, actorId, actorRole) {
  if (actorId) {
    const res = await client.query("SELECT id, name, email, role FROM users WHERE id = $1::integer", [actorId]);
    if (res.rowCount === 0) {
      throw Object.assign(new Error(`User #${actorId} not found.`), { status: 404 });
    }
    return res.rows[0];
  }
  const role = actorRole || "contractor";
  const res = await client.query("SELECT id, name, email, role FROM users WHERE role = $1::text ORDER BY id ASC LIMIT 1", [role]);
  if (res.rowCount === 0) {
    throw Object.assign(new Error(`No user found for role '${role}'.`), { status: 400, code: "INVALID_ROLE" });
  }
  return res.rows[0];
}

async function logAudit(client, { entityType, entityId, actor, action, oldValue, newValue }) {
  await client.query(
    `INSERT INTO audit_logs (entity_type, entity_id, actor_id, actor_role, action, old_value, new_value)
     VALUES ($1::text, $2::integer, $3::integer, $4::text, $5::text, $6::jsonb, $7::jsonb)`,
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
    if (actor.role !== "contractor") {
      throw Object.assign(new Error(`Role '${actor.role}' cannot create an RFI. Only contractor can raise RFIs.`), {
        status: 403,
        code: "FORBIDDEN_ROLE",
      });
    }

    await client.query("SELECT pg_advisory_xact_lock($1, $2)", [pkg.id, layer.id]);

    const submitImmediately = Boolean(payload.submit);
    if (submitImmediately) {
      await validateLayerRules(client, { packageId: pkg.id, layer, prevLayer, fromM, toM });
    }

    const seqRes = await client.query("SELECT nextval('rfi_number_seq') AS next_id");
    const rfiNumber = `RFI-${pkg.code}-${layer.name}-${String(seqRes.rows[0].next_id).padStart(4, "0")}`;
    const initialStatus = submitImmediately ? "Submitted" : "Draft";

    const insRes = await client.query(
      `INSERT INTO rfis (
        rfi_number, package_id, layer_id, contractor_id, from_m, to_m, status, description, submitted_at
      ) VALUES ($1::text, $2::integer, $3::integer, $4::integer, $5::integer, $6::integer, $7::text, $8::text, CASE WHEN $7::text = 'Submitted' THEN NOW() ELSE NULL END)
      RETURNING *`,
      [rfiNumber, pkg.id, layer.id, actor.id, fromM, toM, initialStatus, payload.description || null]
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
    return formatRfiResponse({ ...created, contractor_name: actor.name }, pkg.code, layer.name);
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

async function updateRfi(rfiId, payload) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const preRes = await client.query("SELECT package_id, layer_id FROM rfis WHERE id = $1", [rfiId]);
    if (preRes.rowCount === 0) {
      throw Object.assign(new Error(`RFI #${rfiId} not found.`), { status: 404 });
    }
    await client.query("SELECT pg_advisory_xact_lock($1, $2)", [
      preRes.rows[0].package_id,
      preRes.rows[0].layer_id,
    ]);

    const rfiRes = await client.query(
      `SELECT r.*, l.name AS layer_name, p.code AS package_code, p.start_m AS pkg_start_m, p.end_m AS pkg_end_m
       FROM rfis r
       JOIN layers l ON r.layer_id = l.id
       JOIN packages p ON r.package_id = p.id
       WHERE r.id = $1
       FOR UPDATE OF r`,
      [rfiId]
    );
    const rfi = rfiRes.rows[0];
    const actor = await getUserByRoleOrId(client, payload.actor_id, payload.actor_role || "contractor");

    if (actor.role !== "contractor") {
      throw Object.assign(new Error(`Role '${actor.role}' cannot edit an RFI. Only contractor can edit Draft/Rejected RFIs.`), {
        status: 403,
        code: "FORBIDDEN_ROLE",
      });
    }
    if (!["Draft", "Rejected"].includes(rfi.status)) {
      throw Object.assign(new Error(`Cannot edit RFI in '${rfi.status}' status. Only Draft or Rejected RFIs can be edited.`), {
        status: 400,
        code: "INVALID_STATE",
      });
    }
    assertExpectedVersion(payload.expected_version, rfi.version);

    const fromM = payload.from_chainage ? parseChainage(payload.from_chainage) : rfi.from_m;
    const toM = payload.to_chainage ? parseChainage(payload.to_chainage) : rfi.to_m;
    if (toM <= fromM) {
      throw Object.assign(new Error("to_chainage must be greater than from_chainage."), { status: 400 });
    }
    if (fromM < rfi.pkg_start_m || toM > rfi.pkg_end_m) {
      throw Object.assign(
        new Error(`Chainage must be within ${rfi.package_code} (${formatChainage(rfi.pkg_start_m)} to ${formatChainage(rfi.pkg_end_m)}).`),
        { status: 400 }
      );
    }

    const description = payload.description !== undefined ? payload.description : rfi.description;

    const updRes = await client.query(
      `UPDATE rfis
       SET from_m = $1::integer,
           to_m = $2::integer,
           description = $3::text,
           version = version + 1,
           updated_at = NOW()
       WHERE id = $4::integer
       RETURNING *`,
      [fromM, toM, description, rfi.id]
    );
    const updated = updRes.rows[0];

    await logAudit(client, {
      entityType: "rfi",
      entityId: rfi.id,
      actor,
      action: "UPDATE_RFI",
      oldValue: { from_m: rfi.from_m, to_m: rfi.to_m, description: rfi.description, version: rfi.version },
      newValue: { from_m: updated.from_m, to_m: updated.to_m, description: updated.description, version: updated.version },
    });

    await client.query("COMMIT");
    return formatRfiResponse(updated, rfi.package_code, rfi.layer_name);
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

async function transitionRfi(rfiId, { nextStatus, actorId, actorRole, expectedVersion, assignedEngineerId, rejectionReason, approvedFromChainage, approvedToChainage }) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const preRes = await client.query("SELECT package_id, layer_id FROM rfis WHERE id = $1", [rfiId]);
    if (preRes.rowCount === 0) {
      throw Object.assign(new Error(`RFI #${rfiId} not found.`), { status: 404 });
    }
    await client.query("SELECT pg_advisory_xact_lock($1, $2)", [
      preRes.rows[0].package_id,
      preRes.rows[0].layer_id,
    ]);

    const rfiRes = await client.query(
      `SELECT r.*, l.name AS layer_name, l.seq_order, p.code AS package_code
       FROM rfis r
       JOIN layers l ON r.layer_id = l.id
       JOIN packages p ON r.package_id = p.id
       WHERE r.id = $1
       FOR UPDATE OF r`,
      [rfiId]
    );

    const rfi = rfiRes.rows[0];
    const actor = await getUserByRoleOrId(client, actorId, actorRole);

    assertExpectedVersion(expectedVersion, rfi.version);

    const check = canTransition(rfi.status, nextStatus, actor.role);
    if (!check.allowed) {
      throw Object.assign(new Error(check.reason), {
        status: check.code === "FORBIDDEN_ROLE" ? 403 : 400,
        code: check.code || "INVALID_TRANSITION",
      });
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

    const childRfis = [];
    let finalFromM = rfi.from_m;
    let finalToM = rfi.to_m;

    const { baseNumber, maxRev } = await getRevisionBaseAndMax(client, rfi.rfi_number, rfi.revision_no);

    if (nextStatus === "Partly approved") {
      if (!approvedToChainage) {
        throw Object.assign(new Error("approved_to_chainage is required for Partly approved."), { status: 400 });
      }
      const splitFromM = approvedFromChainage ? parseChainage(approvedFromChainage) : rfi.from_m;
      const splitToM = parseChainage(approvedToChainage);
      if (splitFromM < rfi.from_m || splitToM > rfi.to_m || splitToM <= splitFromM || (splitFromM === rfi.from_m && splitToM === rfi.to_m)) {
        throw Object.assign(
          new Error(`Approved sub-range must be a strict subset within ${formatChainage(rfi.from_m)} and ${formatChainage(rfi.to_m)}.`),
          { status: 400 }
        );
      }

      await validateLayerRules(client, {
        packageId: rfi.package_id,
        layer: layerObj,
        prevLayer,
        fromM: splitFromM,
        toM: splitToM,
        excludeRfiId: rfi.id,
      });

      finalFromM = splitFromM;
      finalToM = splitToM;

      await client.query(
        `INSERT INTO approved_stretches (package_id, layer_id, rfi_id, from_m, to_m, approved_by)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [rfi.package_id, rfi.layer_id, rfi.id, splitFromM, splitToM, actor.id]
      );

      let nextRev = maxRev;
      const remainders = [];
      if (splitFromM > rfi.from_m) {
        remainders.push([rfi.from_m, splitFromM]);
      }
      if (splitToM < rfi.to_m) {
        remainders.push([splitToM, rfi.to_m]);
      }

      for (const [remFrom, remTo] of remainders) {
        nextRev += 1;
        const childNum = `${baseNumber}/R${nextRev}`;
        const childRes = await client.query(
          `INSERT INTO rfis (
            rfi_number, package_id, layer_id, contractor_id, assigned_engineer_id,
            from_m, to_m, status, rejection_reason, description, parent_rfi_id, revision_no
          ) VALUES ($1::text, $2::integer, $3::integer, $4::integer, $5::integer, $6::integer, $7::integer, 'Draft', $8::text, $9::text, $10::integer, $11::integer)
          RETURNING *`,
          [
            childNum,
            rfi.package_id,
            rfi.layer_id,
            rfi.contractor_id,
            rfi.assigned_engineer_id,
            remFrom,
            remTo,
            rejectionReason || `Balance stretch from partial approval of ${rfi.rfi_number}`,
            rfi.description || null,
            rfi.id,
            nextRev,
          ]
        );
        childRfis.push(childRes.rows[0]);
      }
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

    const isResubmitFromRejected = rfi.status === "Rejected" && nextStatus === "Submitted";
    const nextRevisionNo = isResubmitFromRejected ? maxRev + 1 : rfi.revision_no;
    const nextRfiNumber = isResubmitFromRejected ? `${baseNumber}/R${nextRevisionNo}` : rfi.rfi_number;

    const effectiveAssignedEngId =
      assignedEngineerId || (nextStatus === "Scheduled" && !rfi.assigned_engineer_id ? actor.id : null);

    const updRes = await client.query(
      `UPDATE rfis
       SET rfi_number = $1::text,
           revision_no = $2::integer,
           status = $3::text,
           from_m = $4::integer,
           to_m = $5::integer,
           assigned_engineer_id = COALESCE($6::integer, assigned_engineer_id),
           rejection_reason = CASE WHEN $3::text = 'Submitted' THEN NULL ELSE COALESCE($7::text, rejection_reason) END,
           submitted_at = CASE WHEN $3::text = 'Submitted' THEN NOW() ELSE submitted_at END,
           scheduled_at = CASE WHEN $3::text = 'Scheduled' THEN NOW() ELSE scheduled_at END,
           inspected_at = CASE WHEN $3::text = 'Inspected' THEN NOW() ELSE inspected_at END,
           version = version + 1,
           updated_at = NOW()
       WHERE id = $8::integer
       RETURNING *`,
      [nextRfiNumber, nextRevisionNo, nextStatus, finalFromM, finalToM, effectiveAssignedEngId, rejectionReason || null, rfi.id]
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
        child_rfi_id: childRfis[0] ? childRfis[0].id : null,
        child_rfi_ids: childRfis.map((c) => c.id),
      },
    });

    for (const child of childRfis) {
      await logAudit(client, {
        entityType: "rfi",
        entityId: child.id,
        actor,
        action: "CREATE_REVISED_CHILD_RFI",
        oldValue: null,
        newValue: child,
      });
    }

    await client.query("COMMIT");
    const formattedChildren = childRfis.map((c) => formatRfiResponse(c, rfi.package_code, rfi.layer_name));
    return {
      rfi: formatRfiResponse(updated, rfi.package_code, rfi.layer_name),
      revised_rfi: formattedChildren[0] || null,
      revised_rfis: formattedChildren,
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
    `SELECT r.*,
            l.name AS layer_name,
            p.code AS package_code,
            cu.name AS contractor_name,
            eu.name AS assigned_engineer_name
     FROM rfis r
     JOIN layers l ON r.layer_id = l.id
     JOIN packages p ON r.package_id = p.id
     LEFT JOIN users cu ON r.contractor_id = cu.id
     LEFT JOIN users eu ON r.assigned_engineer_id = eu.id
     ${where}
     ORDER BY r.id DESC`,
    params
  );

  return res.rows.map((row) => formatRfiResponse(row, row.package_code, row.layer_name));
}

function getDaysInMonth(monthLabel) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(monthLabel || ""));
  if (!m) return 30;
  return new Date(Number(m[1]), Number(m[2]), 0).getDate();
}

function toMonthLabel(dateVal) {
  const d = new Date(dateVal);
  if (Number.isNaN(d.getTime())) return null;
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

async function getProgressSummary({ packageCode = "PKG-1", monthLabel = "2026-12" }) {
  const pkgRes = await pool.query("SELECT id, code, name FROM packages WHERE code = $1", [packageCode]);
  if (pkgRes.rowCount === 0) {
    throw Object.assign(new Error(`Package '${packageCode}' not found.`), { status: 404 });
  }
  const pkg = pkgRes.rows[0];

  const layersRes = await pool.query("SELECT id, name, seq_order FROM layers ORDER BY seq_order ASC");
  const stretchesRes = await pool.query(
    "SELECT layer_id, from_m, to_m, approved_at FROM approved_stretches WHERE package_id = $1",
    [pkg.id]
  );
  const plansRes = await pool.query(
    "SELECT layer_id, month_label, planned_km FROM monthly_plans WHERE package_id = $1 ORDER BY month_label ASC",
    [pkg.id]
  );

  const monthSet = new Set([monthLabel]);
  for (const p of plansRes.rows) {
    if (p.month_label) monthSet.add(p.month_label);
  }
  for (const s of stretchesRes.rows) {
    const ml = toMonthLabel(s.approved_at);
    if (ml) monthSet.add(ml);
  }
  const months = Array.from(monthSet).sort();

  const summary = layersRes.rows.map((layer) => {
    const layerStretches = stretchesRes.rows.filter((s) => s.layer_id === layer.id);
    const layerPlans = plansRes.rows.filter((p) => p.layer_id === layer.id);

    const achievedKm = totalApprovedKm(layerStretches);
    const monthPlanRow = layerPlans.find((p) => p.month_label === monthLabel);
    const plannedKm = monthPlanRow ? Number(monthPlanRow.planned_km) : 0;

    const cumulativePlannedKm = Number(
      layerPlans
        .filter((p) => p.month_label <= monthLabel)
        .reduce((sum, p) => sum + Number(p.planned_km), 0)
        .toFixed(3)
    );
    const cumulativeActualKm = totalApprovedKm(
      layerStretches.filter((s) => {
        const ml = toMonthLabel(s.approved_at);
        return !ml || ml <= monthLabel;
      })
    );
    const monthActualKm = totalApprovedKm(
      layerStretches.filter((s) => toMonthLabel(s.approved_at) === monthLabel)
    );

    const effectivePlanned = cumulativePlannedKm > 0 ? cumulativePlannedKm : plannedKm;
    const monthAchievementPct = plannedKm > 0 ? Number(((monthActualKm / plannedKm) * 100).toFixed(1)) : 0;
    const cumulativeAchievementPct =
      effectivePlanned > 0 ? Number(((cumulativeActualKm / effectivePlanned) * 100).toFixed(1)) : 0;

    const gapKm = Math.max(0, Number((effectivePlanned - cumulativeActualKm).toFixed(3)));
    let daysBehind = 0;
    if (gapKm > 0 && effectivePlanned > 0) {
      const daysInTargetMonth = getDaysInMonth(monthLabel);
      const dailyRate = plannedKm > 0 ? plannedKm / daysInTargetMonth : effectivePlanned / daysInTargetMonth;
      daysBehind = dailyRate > 0 ? Math.max(1, Math.round(gapKm / dailyRate)) : 0;
    }

    return {
      layer: layer.name,
      seq_order: layer.seq_order,
      achieved_km: achievedKm,
      planned_km: plannedKm,
      month_planned_km: plannedKm,
      month_actual_km: monthActualKm,
      month_achievement_pct: monthAchievementPct,
      cumulative_planned_km: cumulativePlannedKm,
      cumulative_actual_km: cumulativeActualKm,
      cumulative_achievement_pct: cumulativeAchievementPct,
      achievement_pct: cumulativeAchievementPct,
      days_behind: daysBehind,
    };
  });

  const timeline = months.map((mLabel) => {
    const layers = layersRes.rows.map((layer) => {
      const layerStretches = stretchesRes.rows.filter((s) => s.layer_id === layer.id);
      const layerPlans = plansRes.rows.filter((p) => p.layer_id === layer.id);
      const monthPlannedKm = Number(
        (layerPlans.find((p) => p.month_label === mLabel)?.planned_km || 0)
      );
      const cumulativePlannedKm = Number(
        layerPlans
          .filter((p) => p.month_label <= mLabel)
          .reduce((sum, p) => sum + Number(p.planned_km), 0)
          .toFixed(3)
      );
      const monthActualKm = totalApprovedKm(
        layerStretches.filter((s) => toMonthLabel(s.approved_at) === mLabel)
      );
      const cumulativeActualKm = totalApprovedKm(
        layerStretches.filter((s) => {
          const ml = toMonthLabel(s.approved_at);
          return !ml || ml <= mLabel;
        })
      );

      return {
        layer: layer.name,
        seq_order: layer.seq_order,
        month_planned_km: monthPlannedKm,
        cumulative_planned_km: cumulativePlannedKm,
        month_actual_km: monthActualKm,
        cumulative_actual_km: cumulativeActualKm,
      };
    });

    return { month_label: mLabel, layers };
  });

  return { summary, timeline };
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
    contractor_id: row.contractor_id || null,
    contractor_name: row.contractor_name || null,
    assigned_engineer_id: row.assigned_engineer_id || null,
    assigned_engineer_name: row.assigned_engineer_name || null,
    from_m: row.from_m,
    to_m: row.to_m,
    from_chainage: formatChainage(row.from_m),
    to_chainage: formatChainage(row.to_m),
    length_m: row.to_m - row.from_m,
    status: row.status,
    description: row.description || null,
    rejection_reason: row.rejection_reason,
    parent_rfi_id: row.parent_rfi_id,
    revision_no: row.revision_no,
    version: row.version,
    submitted_at: row.submitted_at || null,
    scheduled_at: row.scheduled_at || null,
    inspected_at: row.inspected_at || null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

async function upsertMonthlyPlan({ packageCode = "PKG-1", monthLabel = "2026-12", layerName, plannedKm, actorId, actorRole }) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const actor = await getUserByRoleOrId(client, actorId, actorRole || "pm");
    if (!["pm", "admin"].includes(actor.role)) {
      throw Object.assign(new Error(`Role '${actor.role}' cannot update monthly plans. Only PM or Admin allowed.`), {
        status: 403,
        code: "FORBIDDEN_ROLE",
      });
    }

    const pkgRes = await client.query("SELECT id, code FROM packages WHERE code = $1", [packageCode]);
    if (pkgRes.rowCount === 0) {
      throw Object.assign(new Error(`Package '${packageCode}' not found.`), { status: 404 });
    }
    const layerRes = await client.query("SELECT id, name FROM layers WHERE name = $1", [layerName]);
    if (layerRes.rowCount === 0) {
      throw Object.assign(new Error(`Layer '${layerName}' not found.`), { status: 400 });
    }
    const km = Number(plannedKm);
    if (!Number.isFinite(km) || km < 0) {
      throw Object.assign(new Error("planned_km must be a non-negative number."), { status: 400 });
    }

    const oldRes = await client.query(
      "SELECT * FROM monthly_plans WHERE package_id = $1 AND layer_id = $2 AND month_label = $3",
      [pkgRes.rows[0].id, layerRes.rows[0].id, monthLabel]
    );
    const oldVal = oldRes.rows[0] || null;

    const res = await client.query(
      `INSERT INTO monthly_plans (package_id, layer_id, month_label, planned_km)
       VALUES ($1::integer, $2::integer, $3::text, $4::numeric)
       ON CONFLICT (package_id, layer_id, month_label)
       DO UPDATE SET planned_km = EXCLUDED.planned_km
       RETURNING *`,
      [pkgRes.rows[0].id, layerRes.rows[0].id, monthLabel, km]
    );
    const saved = { ...res.rows[0], package_code: pkgRes.rows[0].code, layer_name: layerRes.rows[0].name };

    await logAudit(client, {
      entityType: "monthly_plan",
      entityId: saved.id,
      actor,
      action: "UPSERT_MONTHLY_PLAN",
      oldValue: oldVal,
      newValue: saved,
    });

    await client.query("COMMIT");
    return saved;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

function parseMonthlyPlanCsv(csvText, defaultMonthLabel) {
  const lines = String(csvText || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) {
    throw Object.assign(new Error("CSV content is empty."), { status: 400 });
  }
  const items = [];
  for (let i = 0; i < lines.length; i++) {
    const parts = lines[i].split(",").map((p) => p.trim());
    if (i === 0 && /layer/i.test(parts[0])) continue;
    if (parts.length === 2) {
      items.push({ layer_name: parts[0], month_label: defaultMonthLabel, planned_km: Number(parts[1]) });
    } else if (parts.length >= 3) {
      items.push({ month_label: parts[0], layer_name: parts[1], planned_km: Number(parts[2]) });
    } else {
      throw Object.assign(new Error(`Invalid CSV row at line ${i + 1}: "${lines[i]}"`), { status: 400 });
    }
  }
  return items;
}

async function bulkUpsertMonthlyPlans({ packageCode = "PKG-1", monthLabel = "2026-12", plans, csvText, actorId, actorRole }) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const actor = await getUserByRoleOrId(client, actorId, actorRole || "pm");
    if (!["pm", "admin"].includes(actor.role)) {
      throw Object.assign(new Error(`Role '${actor.role}' cannot upload monthly plans. Only PM or Admin allowed.`), {
        status: 403,
        code: "FORBIDDEN_ROLE",
      });
    }

    const pkgRes = await client.query("SELECT id, code FROM packages WHERE code = $1", [packageCode]);
    if (pkgRes.rowCount === 0) {
      throw Object.assign(new Error(`Package '${packageCode}' not found.`), { status: 404 });
    }
    const pkg = pkgRes.rows[0];

    const entries = csvText ? parseMonthlyPlanCsv(csvText, monthLabel) : Array.isArray(plans) ? plans : [];
    if (entries.length === 0) {
      throw Object.assign(new Error("Provide non-empty plans array or csv_text."), { status: 400 });
    }

    const layersRes = await client.query("SELECT id, name FROM layers");
    const layerByName = new Map(layersRes.rows.map((l) => [l.name.toLowerCase(), l]));

    const saved = [];
    for (const item of entries) {
      const layerName = String(item.layer_name || "").trim();
      const layer = layerByName.get(layerName.toLowerCase());
      if (!layer) {
        throw Object.assign(new Error(`Layer '${layerName}' not found.`), { status: 400 });
      }
      const mLabel = String(item.month_label || monthLabel).trim();
      const km = Number(item.planned_km);
      if (!Number.isFinite(km) || km < 0) {
        throw Object.assign(new Error(`planned_km must be >= 0 for ${layer.name} (${mLabel}).`), { status: 400 });
      }
      const res = await client.query(
        `INSERT INTO monthly_plans (package_id, layer_id, month_label, planned_km)
         VALUES ($1::integer, $2::integer, $3::text, $4::numeric)
         ON CONFLICT (package_id, layer_id, month_label)
         DO UPDATE SET planned_km = EXCLUDED.planned_km
         RETURNING *`,
        [pkg.id, layer.id, mLabel, km]
      );
      saved.push({ ...res.rows[0], package_code: pkg.code, layer_name: layer.name });
    }

    await logAudit(client, {
      entityType: "monthly_plan",
      entityId: pkg.id,
      actor,
      action: "BULK_UPSERT_MONTHLY_PLANS",
      oldValue: null,
      newValue: { package_code: pkg.code, count: saved.length, plans: saved.map((p) => ({ layer: p.layer_name, month: p.month_label, planned_km: Number(p.planned_km) })) },
    });

    await client.query("COMMIT");
    return saved;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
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
  const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
  const FORTY_EIGHT_HOURS_MS = 48 * 60 * 60 * 1000;
  const stuckNextLayer = [];

  for (const layer of layersRes.rows) {
    const nextLayer = layerBySeq.get(layer.seq_order + 1);
    if (!nextLayer) continue;

    const oldStretches = stretchesRes.rows.filter(
      (s) => s.layer_id === layer.id && nowMs - new Date(s.approved_at).getTime() > THIRTY_DAYS_MS
    );
    if (oldStretches.length === 0) continue;

    const nextStartedRanges = [
      ...stretchesRes.rows.filter((s) => s.layer_id === nextLayer.id),
      ...rfisRes.rows.filter(
        (r) => r.layer_id === nextLayer.id && r.status !== "Draft" && r.status !== "Rejected"
      ),
    ];

    const mergedOld = mergeIntervals(oldStretches);
    for (const seg of mergedOld) {
      const unstartedGaps = findMissingGaps(seg.from_m, seg.to_m, nextStartedRanges);
      for (const gap of unstartedGaps) {
        const overlappingSources = oldStretches.filter(
          (s) => Math.max(Number(s.from_m), gap.from_m) < Math.min(Number(s.to_m), gap.to_m)
        );
        const oldestApprovalMs = Math.min(
          ...overlappingSources.map((s) => new Date(s.approved_at).getTime())
        );
        const daysSinceApproval = Math.floor((nowMs - oldestApprovalMs) / (1000 * 60 * 60 * 24));
        stuckNextLayer.push({
          type: "STUCK_NEXT_LAYER",
          layer: layer.name,
          next_layer: nextLayer.name,
          from_m: gap.from_m,
          to_m: gap.to_m,
          from_chainage: formatChainage(gap.from_m),
          to_chainage: formatChainage(gap.to_m),
          days_since_approval: daysSinceApproval,
          reason: `${layer.name} approved ${daysSinceApproval}d ago (${formatChainage(gap.from_m)} - ${formatChainage(gap.to_m)}), ${nextLayer.name} not started`,
        });
      }
    }
  }

  const overdueInspections = rfisRes.rows
    .filter((r) => r.status === "Submitted" || r.status === "Scheduled")
    .map((r) => {
      const refTime =
        r.status === "Scheduled" && r.scheduled_at
          ? r.scheduled_at
          : r.submitted_at || r.updated_at || r.created_at;
      const diffMs = nowMs - new Date(refTime).getTime();
      const hoursPending = Math.floor(diffMs / (1000 * 60 * 60));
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
        _diff_ms: diffMs,
        reason: `${r.rfi_number} (${r.layer_name} ${formatChainage(r.from_m)} - ${formatChainage(r.to_m)}) pending in ${r.status} for ${hoursPending}h`,
      };
    })
    .filter((item) => item._diff_ms > FORTY_EIGHT_HOURS_MS)
    .map(({ _diff_ms, ...rest }) => rest);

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
      const segLen = seg.to_m - seg.from_m;
      const matchingRfis = rfisForLayer
        .filter((r) => Math.max(Number(r.from_m), seg.from_m) < Math.min(Number(r.to_m), seg.to_m))
        .map((r) => formatRfiResponse(r, pkg.code, layer.name));

      const activeRfis = matchingRfis.filter((r) => r.status !== "Draft");
      const draftCount = matchingRfis.length - activeRfis.length;

      const matchingApproved = approvedForLayer
        .filter((a) => Math.max(Number(a.from_m), seg.from_m) < Math.min(Number(a.to_m), seg.to_m))
        .map((a) => ({
          from_m: a.from_m,
          to_m: a.to_m,
          from_chainage: formatChainage(a.from_m),
          to_chainage: formatChainage(a.to_m),
        }));

      const approvedM = intersectionMeters(seg.from_m, seg.to_m, approvedForLayer);
      const coveragePct = segLen > 0 ? Math.round((approvedM / segLen) * 100) : 0;
      const uncoveredGaps = findMissingGaps(seg.from_m, seg.to_m, approvedForLayer);

      const uncoveredInspection = uncoveredGaps.some((g) =>
        activeRfis.some(
          (r) =>
            ["Submitted", "Scheduled", "Inspected"].includes(r.status) &&
            Math.max(Number(r.from_m), g.from_m) < Math.min(Number(r.to_m), g.to_m)
        )
      );
      const uncoveredRejected = uncoveredGaps.some((g) =>
        activeRfis.some(
          (r) =>
            r.status === "Rejected" &&
            Math.max(Number(r.from_m), g.from_m) < Math.min(Number(r.to_m), g.to_m)
        )
      );

      let state = "not_started";
      if (uncoveredGaps.length === 0) state = "approved";
      else if (uncoveredInspection) state = "under_inspection";
      else if (uncoveredRejected) state = "rejected";
      else if (approvedM > 0) state = "approved";

      return {
        ...seg,
        state,
        approved_m: approvedM,
        coverage_pct: coveragePct,
        partially_approved: approvedM > 0 && approvedM < segLen,
        active_rfi_count: activeRfis.length,
        draft_count: draftCount,
        has_active_inspection: uncoveredInspection,
        has_rejected: uncoveredRejected,
        approved_stretches: matchingApproved,
        rfis: matchingRfis,
      };
    });

    return { layer: layer.name, seq_order: layer.seq_order, cells };
  });

  return { package_code: pkg.code, start_m: pkg.start_m, end_m: pkg.end_m, step_m: step, rows };
}

async function listPackages() {
  const res = await pool.query("SELECT id, code, name, start_m, end_m FROM packages ORDER BY id ASC");
  return res.rows.map((p) => ({
    ...p,
    start_chainage: formatChainage(p.start_m),
    end_chainage: formatChainage(p.end_m),
    length_km: Number(((p.end_m - p.start_m) / 1000).toFixed(3)),
  }));
}

async function createPackage({ code, name, fromChainage = "0+000", toChainage = "20+000", actorId, actorRole }) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const actor = await getUserByRoleOrId(client, actorId, actorRole);
    if (actor.role !== "admin") {
      throw Object.assign(new Error(`Role '${actor.role}' cannot create packages. Only Admin allowed.`), {
        status: 403,
        code: "FORBIDDEN_ROLE",
      });
    }
    const cleanCode = String(code || "").trim().toUpperCase();
    const cleanName = String(name || "").trim();
    if (!cleanCode || !cleanName) {
      throw Object.assign(new Error("Package code and name are required."), { status: 400 });
    }
    const startM = parseChainage(fromChainage);
    const endM = parseChainage(toChainage);
    if (endM <= startM) {
      throw Object.assign(new Error("to_chainage must be greater than from_chainage."), { status: 400 });
    }
    const dup = await client.query("SELECT id FROM packages WHERE code = $1", [cleanCode]);
    if (dup.rowCount > 0) {
      throw Object.assign(new Error(`Package '${cleanCode}' already exists.`), { status: 409, code: "DUPLICATE_PACKAGE" });
    }
    const insRes = await client.query(
      `INSERT INTO packages (code, name, start_m, end_m)
       VALUES ($1, $2, $3, $4)
       RETURNING *`,
      [cleanCode, cleanName, startM, endM]
    );
    const created = insRes.rows[0];
    await logAudit(client, {
      entityType: "package",
      entityId: created.id,
      actor,
      action: "CREATE_PACKAGE",
      oldValue: null,
      newValue: created,
    });
    await client.query("COMMIT");
    return {
      ...created,
      start_chainage: formatChainage(created.start_m),
      end_chainage: formatChainage(created.end_m),
      length_km: Number(((created.end_m - created.start_m) / 1000).toFixed(3)),
    };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

async function listLayers() {
  const res = await pool.query("SELECT id, name, seq_order FROM layers ORDER BY seq_order ASC");
  return res.rows;
}

async function updateLayerOrder({ layerNames, actorId, actorRole }) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const actor = await getUserByRoleOrId(client, actorId, actorRole);
    if (actor.role !== "admin") {
      throw Object.assign(new Error(`Role '${actor.role}' cannot modify layer order. Only Admin allowed.`), {
        status: 403,
        code: "FORBIDDEN_ROLE",
      });
    }
    if (!Array.isArray(layerNames) || layerNames.length === 0) {
      throw Object.assign(new Error("layer_names array is required."), { status: 400 });
    }
    const existingRes = await client.query("SELECT id, name, seq_order FROM layers ORDER BY seq_order ASC");
    const existingNames = existingRes.rows.map((l) => l.name);
    if (
      layerNames.length !== existingNames.length ||
      new Set(layerNames).size !== existingNames.length ||
      !existingNames.every((n) => layerNames.includes(n))
    ) {
      throw Object.assign(
        new Error(`layer_names must contain the exact set of layers: ${existingNames.join(", ")}`),
        { status: 400 }
      );
    }

    // Offset seq_order temporarily to avoid UNIQUE constraint collision during reorder
    await client.query("UPDATE layers SET seq_order = seq_order + 1000");
    for (let i = 0; i < layerNames.length; i++) {
      await client.query("UPDATE layers SET seq_order = $1 WHERE name = $2", [i + 1, layerNames[i]]);
    }
    const updatedRes = await client.query("SELECT id, name, seq_order FROM layers ORDER BY seq_order ASC");

    await logAudit(client, {
      entityType: "layer",
      entityId: 0,
      actor,
      action: "UPDATE_LAYER_ORDER",
      oldValue: existingRes.rows,
      newValue: updatedRes.rows,
    });
    await client.query("COMMIT");
    return updatedRes.rows;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

async function listUsers() {
  const res = await pool.query("SELECT id, name, email, role FROM users ORDER BY id ASC");
  return res.rows;
}

async function createUser({ name, email, role, actorId, actorRole }) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const actor = await getUserByRoleOrId(client, actorId, actorRole);
    if (actor.role !== "admin") {
      throw Object.assign(new Error(`Role '${actor.role}' cannot create users. Only Admin allowed.`), {
        status: 403,
        code: "FORBIDDEN_ROLE",
      });
    }
    const cleanName = String(name || "").trim();
    const cleanEmail = String(email || "").trim().toLowerCase();
    const cleanRole = String(role || "").trim().toLowerCase();
    if (!cleanName || !cleanEmail) {
      throw Object.assign(new Error("Name and email are required."), { status: 400 });
    }
    if (!["contractor", "engineer", "pm", "admin"].includes(cleanRole)) {
      throw Object.assign(new Error("Role must be one of: contractor, engineer, pm, admin."), { status: 400 });
    }
    const dup = await client.query("SELECT id FROM users WHERE email = $1", [cleanEmail]);
    if (dup.rowCount > 0) {
      throw Object.assign(new Error(`User with email '${cleanEmail}' already exists.`), { status: 409 });
    }
    const insRes = await client.query(
      "INSERT INTO users (name, email, role) VALUES ($1, $2, $3) RETURNING id, name, email, role",
      [cleanName, cleanEmail, cleanRole]
    );
    const created = insRes.rows[0];
    await logAudit(client, {
      entityType: "user",
      entityId: created.id,
      actor,
      action: "CREATE_USER",
      oldValue: null,
      newValue: created,
    });
    await client.query("COMMIT");
    return created;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

module.exports = {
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
};
