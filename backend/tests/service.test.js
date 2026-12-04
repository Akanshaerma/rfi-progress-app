const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

// Allow running service unit tests even when node_modules/pg is not installed locally
const origLoad = Module._load;
Module._load = function patchedLoad(request, parent, isMain) {
  if (request === "pg") {
    return {
      Pool: class FakePool {
        async connect() {
          throw new Error("Mock pool.connect must be stubbed per test");
        }
        async query() {
          throw new Error("Mock pool.query must be stubbed per test");
        }
      },
    };
  }
  return origLoad.call(this, request, parent, isMain);
};

const { pool } = require("../src/db/pool");
const {
  createRfi,
  transitionRfi,
  updateRfi,
  getStripView,
  getProgressSummary,
} = require("../src/services/rfiService");

Module._load = origLoad;

function withStubbedPool(handler) {
  const origConnect = pool.connect;
  const origQuery = pool.query;
  const state = { queries: [] };

  const fakeClient = {
    async query(sql, params = []) {
      const normalized = String(sql).replace(/\s+/g, " ").trim();
      state.queries.push({ sql: normalized, params });
      return handler(normalized, params, state);
    },
    release() {},
  };

  pool.connect = async () => fakeClient;
  pool.query = async (sql, params = []) => {
    const normalized = String(sql).replace(/\s+/g, " ").trim();
    state.queries.push({ sql: normalized, params });
    return handler(normalized, params, state);
  };

  return {
    state,
    restore() {
      pool.connect = origConnect;
      pool.query = origQuery;
    },
  };
}

test("transitionRfi and updateRfi enforce expected_version presence and mismatch", async () => {
  const stub = withStubbedPool((sql) => {
    if (sql.startsWith("BEGIN") || sql.startsWith("COMMIT") || sql.startsWith("ROLLBACK")) {
      return { rowCount: 0, rows: [] };
    }
    if (sql.includes("SELECT package_id, layer_id FROM rfis")) {
      return { rowCount: 1, rows: [{ package_id: 1, layer_id: 4 }] };
    }
    if (sql.includes("pg_advisory_xact_lock")) {
      return { rowCount: 1, rows: [{}] };
    }
    if (sql.includes("FROM rfis r JOIN layers l")) {
      return {
        rowCount: 1,
        rows: [
          {
            id: 10,
            rfi_number: "RFI-PKG-1-WMM-0001",
            package_id: 1,
            package_code: "PKG-1",
            pkg_start_m: 0,
            pkg_end_m: 20000,
            layer_id: 4,
            layer_name: "WMM",
            seq_order: 4,
            contractor_id: 1,
            from_m: 10000,
            to_m: 10500,
            status: "Draft",
            version: 2,
            revision_no: 0,
          },
        ],
      };
    }
    if (sql.includes("FROM users WHERE role =")) {
      return { rowCount: 1, rows: [{ id: 1, name: "Rohan Contractor", role: "contractor" }] };
    }
    return { rowCount: 0, rows: [] };
  });

  try {
    await assert.rejects(
      () => transitionRfi(10, { nextStatus: "Submitted", actorRole: "contractor" }),
      (err) => err.status === 400 && err.code === "EXPECTED_VERSION_REQUIRED"
    );

    await assert.rejects(
      () => transitionRfi(10, { nextStatus: "Submitted", actorRole: "contractor", expectedVersion: 1 }),
      (err) => err.status === 409 && err.code === "VERSION_CONFLICT"
    );

    await assert.rejects(
      () => updateRfi(10, { actor_role: "contractor", from_chainage: "10+100" }),
      (err) => err.status === 400 && err.code === "EXPECTED_VERSION_REQUIRED"
    );
  } finally {
    stub.restore();
  }
});

test("transitionRfi clears rejection_reason and avoids revision collision on Rejected -> Submitted", async () => {
  const stub = withStubbedPool((sql, params) => {
    if (sql.startsWith("BEGIN") || sql.startsWith("COMMIT") || sql.startsWith("ROLLBACK")) {
      return { rowCount: 0, rows: [] };
    }
    if (sql.includes("SELECT package_id, layer_id FROM rfis")) {
      return { rowCount: 1, rows: [{ package_id: 1, layer_id: 4 }] };
    }
    if (sql.includes("pg_advisory_xact_lock")) {
      return { rowCount: 1, rows: [{}] };
    }
    if (sql.includes("FROM rfis r JOIN layers l")) {
      return {
        rowCount: 1,
        rows: [
          {
            id: 11,
            rfi_number: "RFI-PKG-1-WMM-0001/R1",
            package_id: 1,
            package_code: "PKG-1",
            layer_id: 4,
            layer_name: "WMM",
            seq_order: 4,
            contractor_id: 1,
            from_m: 10000,
            to_m: 10200,
            status: "Rejected",
            rejection_reason: "Failed compaction",
            version: 3,
            revision_no: 1,
          },
        ],
      };
    }
    if (sql.includes("FROM users WHERE role =")) {
      return { rowCount: 1, rows: [{ id: 1, name: "Rohan Contractor", role: "contractor" }] };
    }
    if (sql.includes("SELECT id, name, seq_order FROM layers WHERE seq_order")) {
      return { rowCount: 1, rows: [{ id: 3, name: "GSB", seq_order: 3 }] };
    }
    if (sql.includes("FROM approved_stretches WHERE package_id")) {
      return { rowCount: 1, rows: [{ from_m: 10000, to_m: 10500 }] };
    }
    if (sql.includes("SELECT id, rfi_number, from_m, to_m, status FROM rfis")) {
      return { rowCount: 0, rows: [] };
    }
    if (sql.includes("SELECT rfi_number FROM rfis WHERE rfi_number LIKE")) {
      return {
        rowCount: 2,
        rows: [
          { rfi_number: "RFI-PKG-1-WMM-0001/R1" },
          { rfi_number: "RFI-PKG-1-WMM-0001/R2" },
        ],
      };
    }
    if (sql.startsWith("UPDATE rfis SET")) {
      return {
        rowCount: 1,
        rows: [
          {
            id: 11,
            rfi_number: params[0],
            revision_no: params[1],
            status: params[2],
            from_m: params[3],
            to_m: params[4],
            rejection_reason: null,
            version: 4,
            created_at: new Date(),
            updated_at: new Date(),
          },
        ],
      };
    }
    if (sql.startsWith("INSERT INTO audit_logs")) {
      return { rowCount: 1, rows: [{ id: 1 }] };
    }
    return { rowCount: 0, rows: [] };
  });

  try {
    const res = await transitionRfi(11, {
      nextStatus: "Submitted",
      actorRole: "contractor",
      expectedVersion: 3,
    });
    assert.equal(res.rfi.status, "Submitted");
    assert.equal(res.rfi.rfi_number, "RFI-PKG-1-WMM-0001/R3");
    assert.equal(res.rfi.revision_no, 3);
    assert.equal(res.rfi.rejection_reason, null);
    const updQuery = stub.state.queries.find((q) => q.sql.startsWith("UPDATE rfis SET"));
    assert.ok(updQuery.sql.includes("CASE WHEN $3::text = 'Submitted' THEN NULL"));
  } finally {
    stub.restore();
  }
});

test("transitionRfi middle partial approval creates 2 child RFIs and returns both in revised_rfis", async () => {
  let childInsertCount = 0;
  const stub = withStubbedPool((sql, params) => {
    if (sql.startsWith("BEGIN") || sql.startsWith("COMMIT") || sql.startsWith("ROLLBACK")) {
      return { rowCount: 0, rows: [] };
    }
    if (sql.includes("SELECT package_id, layer_id FROM rfis")) {
      return { rowCount: 1, rows: [{ package_id: 1, layer_id: 4 }] };
    }
    if (sql.includes("pg_advisory_xact_lock")) {
      return { rowCount: 1, rows: [{}] };
    }
    if (sql.includes("FROM rfis r JOIN layers l")) {
      return {
        rowCount: 1,
        rows: [
          {
            id: 20,
            rfi_number: "RFI-PKG-1-WMM-0005",
            package_id: 1,
            package_code: "PKG-1",
            layer_id: 4,
            layer_name: "WMM",
            seq_order: 4,
            contractor_id: 1,
            assigned_engineer_id: 2,
            from_m: 10000,
            to_m: 11000,
            status: "Inspected",
            version: 4,
            revision_no: 0,
          },
        ],
      };
    }
    if (sql.includes("FROM users WHERE role =")) {
      return { rowCount: 1, rows: [{ id: 2, name: "Ananya Engineer", role: "engineer" }] };
    }
    if (sql.includes("SELECT id, name, seq_order FROM layers WHERE seq_order")) {
      return { rowCount: 1, rows: [{ id: 3, name: "GSB", seq_order: 3 }] };
    }
    if (sql.includes("FROM approved_stretches WHERE package_id")) {
      return { rowCount: 1, rows: [{ from_m: 10000, to_m: 11000 }] };
    }
    if (sql.includes("SELECT id, rfi_number, from_m, to_m, status FROM rfis")) {
      return { rowCount: 0, rows: [] };
    }
    if (sql.includes("SELECT rfi_number FROM rfis WHERE rfi_number LIKE")) {
      return { rowCount: 0, rows: [] };
    }
    if (sql.startsWith("INSERT INTO approved_stretches")) {
      return { rowCount: 1, rows: [{ id: 99 }] };
    }
    if (sql.startsWith("INSERT INTO rfis")) {
      childInsertCount += 1;
      return {
        rowCount: 1,
        rows: [
          {
            id: 100 + childInsertCount,
            rfi_number: params[0],
            from_m: params[5],
            to_m: params[6],
            status: "Draft",
            rejection_reason: params[7],
            parent_rfi_id: params[9],
            revision_no: params[10],
            version: 1,
            created_at: new Date(),
            updated_at: new Date(),
          },
        ],
      };
    }
    if (sql.startsWith("UPDATE rfis SET")) {
      return {
        rowCount: 1,
        rows: [
          {
            id: 20,
            rfi_number: params[0],
            revision_no: params[1],
            status: params[2],
            from_m: params[3],
            to_m: params[4],
            version: 5,
            created_at: new Date(),
            updated_at: new Date(),
          },
        ],
      };
    }
    if (sql.startsWith("INSERT INTO audit_logs")) {
      return { rowCount: 1, rows: [{ id: 1 }] };
    }
    return { rowCount: 0, rows: [] };
  });

  try {
    const res = await transitionRfi(20, {
      nextStatus: "Partly approved",
      actorRole: "engineer",
      expectedVersion: 4,
      approvedFromChainage: "10+200",
      approvedToChainage: "10+600",
    });

    assert.equal(res.rfi.status, "Partly approved");
    assert.equal(res.rfi.from_chainage, "10+200");
    assert.equal(res.rfi.to_chainage, "10+600");
    assert.equal(res.revised_rfis.length, 2);
    assert.equal(res.revised_rfis[0].rfi_number, "RFI-PKG-1-WMM-0005/R1");
    assert.equal(res.revised_rfis[0].from_chainage, "10+000");
    assert.equal(res.revised_rfis[0].to_chainage, "10+200");
    assert.equal(res.revised_rfis[1].rfi_number, "RFI-PKG-1-WMM-0005/R2");
    assert.equal(res.revised_rfis[1].from_chainage, "10+600");
    assert.equal(res.revised_rfis[1].to_chainage, "11+000");
    assert.equal(res.revised_rfi.rfi_number, "RFI-PKG-1-WMM-0005/R1");
  } finally {
    stub.restore();
  }
});

test("getStripView distinguishes Draft-only cells from mixed partial + under_inspection cells", async () => {
  const stub = withStubbedPool((sql) => {
    if (sql.includes("FROM packages WHERE code =")) {
      return { rowCount: 1, rows: [{ id: 1, code: "PKG-1", name: "Pkg 1", start_m: 10000, end_m: 12000 }] };
    }
    if (sql.includes("FROM layers ORDER BY seq_order")) {
      return { rowCount: 1, rows: [{ id: 4, name: "WMM", seq_order: 4 }] };
    }
    if (sql.includes("FROM approved_stretches WHERE package_id")) {
      return {
        rowCount: 1,
        rows: [{ layer_id: 4, from_m: 10000, to_m: 10300, approved_at: new Date("2026-10-25T00:00:00Z") }],
      };
    }
    if (sql.includes("FROM rfis r JOIN layers l")) {
      return {
        rowCount: 2,
        rows: [
          {
            id: 1,
            rfi_number: "RFI-PKG-1-WMM-0001",
            layer_id: 4,
            layer_name: "WMM",
            from_m: 10300,
            to_m: 10800,
            status: "Submitted",
            version: 1,
          },
          {
            id: 2,
            rfi_number: "RFI-PKG-1-WMM-0002",
            layer_id: 4,
            layer_name: "WMM",
            from_m: 11000,
            to_m: 11500,
            status: "Draft",
            version: 1,
          },
        ],
      };
    }
    return { rowCount: 0, rows: [] };
  });

  try {
    const strip = await getStripView({ packageCode: "PKG-1", stepM: 1000 });
    const [cell10, cell11] = strip.rows[0].cells;

    // 10+000..11+000 has 300m approved + Submitted RFI on 10+300..10+800
    assert.equal(cell10.state, "under_inspection");
    assert.equal(cell10.partially_approved, true);
    assert.equal(cell10.coverage_pct, 30);
    assert.equal(cell10.active_rfi_count, 1);
    assert.equal(cell10.draft_count, 0);

    // 11+000..12+000 has only a Draft RFI
    assert.equal(cell11.state, "not_started");
    assert.equal(cell11.partially_approved, false);
    assert.equal(cell11.active_rfi_count, 0);
    assert.equal(cell11.draft_count, 1);
  } finally {
    stub.restore();
  }
});

test("getProgressSummary separates selected-month actuals from cumulative progress", async () => {
  const stub = withStubbedPool((sql) => {
    if (sql.includes("FROM packages WHERE code =")) {
      return { rowCount: 1, rows: [{ id: 1, code: "PKG-1", name: "Pkg 1" }] };
    }
    if (sql.includes("FROM layers ORDER BY seq_order")) {
      return { rowCount: 1, rows: [{ id: 3, name: "GSB", seq_order: 3 }] };
    }
    if (sql.includes("FROM approved_stretches WHERE package_id")) {
      return {
        rowCount: 2,
        rows: [
          { layer_id: 3, from_m: 10000, to_m: 10500, approved_at: new Date("2026-10-30T00:00:00Z") },
          { layer_id: 3, from_m: 10700, to_m: 11000, approved_at: new Date("2026-10-30T00:00:00Z") },
        ],
      };
    }
    if (sql.includes("FROM monthly_plans WHERE package_id")) {
      return {
        rowCount: 1,
        rows: [{ layer_id: 3, month_label: "2026-12", planned_km: "3.000" }],
      };
    }
    return { rowCount: 0, rows: [] };
  });

  try {
    const { summary } = await getProgressSummary({ packageCode: "PKG-1", monthLabel: "2026-12" });
    assert.equal(summary[0].month_actual_km, 0);
    assert.equal(summary[0].planned_km, 3);
    assert.equal(summary[0].month_achievement_pct, 0);
    assert.equal(summary[0].cumulative_actual_km, 0.8);
    assert.equal(summary[0].cumulative_planned_km, 3);
    assert.equal(summary[0].cumulative_achievement_pct, 26.7);
  } finally {
    stub.restore();
  }
});

test("createRfi casts $7 consistently as $7::text and enforces contractor role + layer rules", async () => {
  const stub = withStubbedPool((sql, params) => {
    if (sql.startsWith("BEGIN") || sql.startsWith("COMMIT") || sql.startsWith("ROLLBACK")) {
      return { rowCount: 0, rows: [] };
    }
    if (sql.includes("FROM packages WHERE code =")) {
      return { rowCount: 1, rows: [{ id: 1, code: "PKG-1", name: "Pkg 1", start_m: 0, end_m: 20000 }] };
    }
    if (sql.includes("FROM layers WHERE name =")) {
      return { rowCount: 1, rows: [{ id: 4, name: "WMM", seq_order: 4 }] };
    }
    if (sql.includes("FROM layers WHERE seq_order =")) {
      return { rowCount: 1, rows: [{ id: 3, name: "GSB", seq_order: 3 }] };
    }
    if (sql.includes("FROM users WHERE role =")) {
      return { rowCount: 1, rows: [{ id: 1, name: "Rohan Contractor", role: params[0] }] };
    }
    if (sql.includes("pg_advisory_xact_lock")) {
      return { rowCount: 1, rows: [{}] };
    }
    if (sql.includes("FROM approved_stretches WHERE package_id")) {
      return { rowCount: 1, rows: [{ from_m: 10000, to_m: 10500 }] };
    }
    if (sql.includes("SELECT id, rfi_number, from_m, to_m, status FROM rfis")) {
      return { rowCount: 0, rows: [] };
    }
    if (sql.includes("nextval('rfi_number_seq')")) {
      return { rowCount: 1, rows: [{ next_id: 7 }] };
    }
    if (sql.startsWith("INSERT INTO rfis")) {
      return {
        rowCount: 1,
        rows: [
          {
            id: 7,
            rfi_number: params[0],
            package_id: params[1],
            layer_id: params[2],
            contractor_id: params[3],
            from_m: params[4],
            to_m: params[5],
            status: params[6],
            description: params[7],
            revision_no: 0,
            version: 1,
            submitted_at: params[6] === "Submitted" ? new Date() : null,
            created_at: new Date(),
            updated_at: new Date(),
          },
        ],
      };
    }
    if (sql.startsWith("INSERT INTO audit_logs")) {
      return { rowCount: 1, rows: [{ id: 1 }] };
    }
    return { rowCount: 0, rows: [] };
  });

  try {
    const created = await createRfi({
      package_code: "PKG-1",
      layer_name: "WMM",
      from_chainage: "10+000",
      to_chainage: "10+500",
      actor_role: "contractor",
      submit: true,
    });
    assert.equal(created.rfi_number, "RFI-PKG-1-WMM-0007");
    assert.equal(created.status, "Submitted");

    const insertQuery = stub.state.queries.find((q) => q.sql.startsWith("INSERT INTO rfis"));
    assert.ok(insertQuery.sql.includes("$7::text"));
    assert.equal(/\$7(?!::text)\b/.test(insertQuery.sql), false);
  } finally {
    stub.restore();
  }
});
