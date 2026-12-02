import { useEffect, useState } from "react";

const API = "/api";
const LAYERS = ["Embankment", "Subgrade", "GSB", "WMM", "DBM", "BC"];

export default function App() {
  const [packageCode, setPackageCode] = useState("PKG-1");
  const [monthLabel, setMonthLabel] = useState("2026-12");
  const [layerFilter, setLayerFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [stepM, setStepM] = useState(1000);

  const [form, setForm] = useState({
    package_code: "PKG-1",
    layer_name: "WMM",
    from_chainage: "10+000",
    to_chainage: "11+000",
    actor_role: "contractor",
    submit: true,
  });

  const [planForm, setPlanForm] = useState({
    layer_name: "WMM",
    planned_km: "2.5",
  });

  const [feedback, setFeedback] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [progress, setProgress] = useState([]);
  const [rfis, setRfis] = useState([]);
  const [auditLogs, setAuditLogs] = useState([]);
  const [stuckData, setStuckData] = useState({ stuck_next_layer: [], overdue_inspections: [] });
  const [stripData, setStripData] = useState(null);
  const [selectedCell, setSelectedCell] = useState(null);

  async function loadAll(
    pkg = packageCode,
    month = monthLabel,
    layer = layerFilter,
    status = statusFilter,
    step = stepM
  ) {
    try {
      const params = new URLSearchParams({ package_code: pkg });
      if (layer) params.set("layer", layer);
      if (status) params.set("status", status);

      const [progRes, rfiRes, logRes, stuckRes, stripRes] = await Promise.all([
        fetch(`${API}/progress?package_code=${encodeURIComponent(pkg)}&month=${encodeURIComponent(month)}`),
        fetch(`${API}/rfis?${params.toString()}`),
        fetch(`${API}/audit-logs?limit=20`),
        fetch(`${API}/stuck-stretches?package_code=${encodeURIComponent(pkg)}`),
        fetch(`${API}/strip-view?package_code=${encodeURIComponent(pkg)}&step_m=${encodeURIComponent(step)}`),
      ]);

      const [progData, rfiData, logData, sData, stData] = await Promise.all([
        progRes.json(),
        rfiRes.json(),
        logRes.json(),
        stuckRes.json(),
        stripRes.json(),
      ]);

      if (progRes.ok) setProgress(progData.summary || []);
      if (rfiRes.ok) setRfis(rfiData.rfis || []);
      if (logRes.ok) setAuditLogs(logData.logs || []);
      if (stuckRes.ok) setStuckData(sData || { stuck_next_layer: [], overdue_inspections: [] });
      if (stripRes.ok) setStripData(stData || null);
    } catch (err) {
      setFeedback({ type: "error", message: `Failed to load dashboard data: ${err.message}`, gaps: [] });
    }
  }

  useEffect(() => {
    setSelectedCell(null);
    loadAll();
  }, [packageCode, monthLabel, layerFilter, statusFilter, stepM]);

  async function handleCreateRfi(e) {
    e.preventDefault();
    setSubmitting(true);
    setFeedback(null);
    try {
      const res = await fetch(`${API}/rfis`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...form, package_code: packageCode }),
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback({
          type: "error",
          code: data.code,
          message: data.error || "RFI request rejected",
          gaps: data.gaps || [],
        });
      } else {
        setFeedback({
          type: "success",
          message: `Created ${data.rfi.rfi_number} (${data.rfi.layer_name} ${data.rfi.from_chainage} - ${data.rfi.to_chainage}) with status ${data.rfi.status}.`,
          gaps: [],
        });
        await loadAll();
      }
    } catch (err) {
      setFeedback({ type: "error", message: err.message, gaps: [] });
    } finally {
      setSubmitting(false);
    }
  }

  async function handleTransition(rfi, nextStatus, actorRole) {
    setFeedback(null);
    const body = {
      next_status: nextStatus,
      actor_role: actorRole,
      expected_version: rfi.version,
    };
    if (nextStatus === "Partly approved") {
      const split = window.prompt(
        `Enter approved_to_chainage strictly between ${rfi.from_chainage} and ${rfi.to_chainage}:`,
        rfi.from_chainage
      );
      if (!split) return;
      body.approved_to_chainage = split;
    }
    if (nextStatus === "Rejected") {
      const reason = window.prompt("Enter rejection reason:", "Failed field density / layer check");
      if (!reason) return;
      body.rejection_reason = reason;
    }

    try {
      const res = await fetch(`${API}/rfis/${rfi.id}/transition`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback({
          type: "error",
          code: data.code,
          message: data.error || "Transition failed",
          gaps: data.gaps || [],
        });
      } else {
        const childMsg = data.revised_rfi ? ` | Child draft created: ${data.revised_rfi.rfi_number}` : "";
        setFeedback({
          type: "success",
          message: `${data.rfi.rfi_number} moved to ${data.rfi.status} (v${data.rfi.version})${childMsg}.`,
          gaps: [],
        });
        await loadAll();
      }
    } catch (err) {
      setFeedback({ type: "error", message: err.message, gaps: [] });
    }
  }

  async function handleSavePlan(e) {
    e.preventDefault();
    setFeedback(null);
    try {
      const res = await fetch(`${API}/monthly-plans`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          package_code: packageCode,
          month_label: monthLabel,
          layer_name: planForm.layer_name,
          planned_km: Number(planForm.planned_km),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback({ type: "error", message: data.error || "Could not save monthly plan", gaps: [] });
      } else {
        setFeedback({
          type: "success",
          message: `Saved plan: ${data.plan.layer_name} (${data.plan.month_label}) = ${data.plan.planned_km} km.`,
          gaps: [],
        });
        await loadAll();
      }
    } catch (err) {
      setFeedback({ type: "error", message: err.message, gaps: [] });
    }
  }

  function cellStyle(state) {
    if (state === "approved") return { background: "#dcfce7", borderColor: "#16a34a", color: "#14532d" };
    if (state === "under_inspection") return { background: "#fef9c3", borderColor: "#ca8a04", color: "#713f12" };
    if (state === "rejected") return { background: "#fee2e2", borderColor: "#dc2626", color: "#7f1d1d" };
    return { background: "#f1f5f9", borderColor: "#cbd5e1", color: "#475569" };
  }

  function computeLagDays(row) {
    const planned = Number(row.planned_km || 0);
    const achieved = Number(row.achieved_km || 0);
    if (planned <= 0 || achieved >= planned) return 0;
    return Math.max(1, Math.round(((planned - achieved) / planned) * 30));
  }

  return (
    <div className="container">
      <div className="header">
        <div>
          <h1 style={{ margin: 0, fontSize: "1.4rem" }}>RFI & Layer-Wise Progress Dashboard</h1>
          <div style={{ fontSize: "0.85rem", color: "#52606d" }}>
            Lower-layer chainage dependency enforcement, strip view, stuck stretches & progress tracking
          </div>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <input
            value={packageCode}
            onChange={(e) => setPackageCode(e.target.value)}
            placeholder="Package (PKG-1)"
            style={{ width: 120 }}
          />
          <input
            value={monthLabel}
            onChange={(e) => setMonthLabel(e.target.value)}
            placeholder="Month (2026-12)"
            style={{ width: 120 }}
          />
          <button className="btn btn-secondary" onClick={() => loadAll()}>Refresh</button>
        </div>
      </div>

      <div className="grid-2">
        <div className="card">
          <h2>Create / Submit RFI</h2>
          <form className="form-grid" onSubmit={handleCreateRfi}>
            <label>
              Layer
              <select
                value={form.layer_name}
                onChange={(e) => setForm({ ...form, layer_name: e.target.value })}
              >
                {LAYERS.map((l) => (
                  <option key={l} value={l}>{l}</option>
                ))}
              </select>
            </label>
            <label>
              Actor Role
              <select
                value={form.actor_role}
                onChange={(e) => setForm({ ...form, actor_role: e.target.value })}
              >
                <option value="contractor">contractor</option>
                <option value="engineer">engineer</option>
              </select>
            </label>
            <label>
              From Chainage
              <input
                value={form.from_chainage}
                onChange={(e) => setForm({ ...form, from_chainage: e.target.value })}
                required
              />
            </label>
            <label>
              To Chainage
              <input
                value={form.to_chainage}
                onChange={(e) => setForm({ ...form, to_chainage: e.target.value })}
                required
              />
            </label>
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={form.submit}
                onChange={(e) => setForm({ ...form, submit: e.target.checked })}
              />
              Submit immediately (validates lower-layer chainage & overlap rules)
            </label>
            <div style={{ gridColumn: "span 2" }}>
              <button className="btn" type="submit" disabled={submitting}>
                {submitting ? "Saving..." : form.submit ? "Create & Submit RFI" : "Save Draft RFI"}
              </button>
            </div>
          </form>

          {feedback && (
            <div className={feedback.type === "error" ? "alert-err" : "alert-ok"}>
              <div>
                <strong>{feedback.code ? `[${feedback.code}] ` : ""}</strong>
                {feedback.message}
              </div>
              {feedback.gaps?.length > 0 && (
                <ul className="gap-list">
                  {feedback.gaps.map((g, idx) => (
                    <li key={idx}>
                      Missing lower-layer coverage: <strong>{g.from_chainage}</strong> to{" "}
                      <strong>{g.to_chainage}</strong> ({g.from_m}m - {g.to_m}m)
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>

        <div className="card">
          <h2>Planned vs. Actual Progress ({monthLabel})</h2>
          {progress.length === 0 ? (
            <div style={{ color: "#52606d", fontSize: "0.9rem" }}>No progress summary rows returned.</div>
          ) : (
            progress.map((row) => {
              const lag = computeLagDays(row);
              return (
                <div className="progress-row" key={row.layer}>
                  <div className="progress-meta">
                    <span>
                      <strong>{row.layer}</strong> (Seq {row.seq_order})
                    </span>
                    <span>
                      Actual {row.achieved_km} / Planned {row.planned_km} km ({row.achievement_pct}%){" "}
                      {lag > 0 ? `• ~${lag}d behind` : "• On track"}
                    </span>
                  </div>
                  <div className="bar-bg">
                    <div
                      className="bar-fill"
                      style={{ width: `${Math.min(100, Math.max(0, row.achievement_pct || 0))}%` }}
                    />
                  </div>
                </div>
              );
            })
          )}

          <form onSubmit={handleSavePlan} style={{ display: "flex", gap: 8, marginTop: 14, flexWrap: "wrap" }}>
            <select
              value={planForm.layer_name}
              onChange={(e) => setPlanForm({ ...planForm, layer_name: e.target.value })}
              style={{ width: 130 }}
            >
              {LAYERS.map((l) => (
                <option key={l} value={l}>{l}</option>
              ))}
            </select>
            <input
              type="number"
              step="0.001"
              min="0"
              value={planForm.planned_km}
              onChange={(e) => setPlanForm({ ...planForm, planned_km: e.target.value })}
              placeholder="Planned km"
              style={{ width: 120 }}
              required
            />
            <button className="btn btn-sm btn-secondary" type="submit">Update Monthly Plan</button>
          </form>
        </div>
      </div>

      <div className="card" style={{ marginBottom: 20 }}>
        <h2>Stuck Stretches & Bottlenecks</h2>
        <div className="grid-2">
          <div>
            <h3 style={{ fontSize: "0.95rem", marginTop: 0 }}>
              Next Layer Not Started (&gt; 30 Days) ({stuckData.stuck_next_layer?.length || 0})
            </h3>
            {stuckData.stuck_next_layer?.length ? (
              <ul>
                {stuckData.stuck_next_layer.map((item, idx) => (
                  <li key={idx} style={{ marginBottom: 6, fontSize: "0.88rem" }}>
                    <strong>{item.layer} → {item.next_layer}</strong> ({item.from_chainage} - {item.to_chainage}):{" "}
                    {item.days_since_approval}d since approval
                  </li>
                ))}
              </ul>
            ) : (
              <div style={{ color: "#52606d", fontSize: "0.85rem" }}>No stretches stuck &gt; 30 days.</div>
            )}
          </div>
          <div>
            <h3 style={{ fontSize: "0.95rem", marginTop: 0 }}>
              Inspection Pending (&gt; 48 Hours) ({stuckData.overdue_inspections?.length || 0})
            </h3>
            {stuckData.overdue_inspections?.length ? (
              <ul>
                {stuckData.overdue_inspections.map((item, idx) => (
                  <li key={idx} style={{ marginBottom: 6, fontSize: "0.88rem" }}>
                    <strong>{item.rfi_number}</strong> [{item.layer}] {item.from_chainage} - {item.to_chainage}:{" "}
                    {item.hours_pending}h in {item.status}
                  </li>
                ))}
              </ul>
            ) : (
              <div style={{ color: "#52606d", fontSize: "0.85rem" }}>No inspections overdue &gt; 48 hours.</div>
            )}
          </div>
        </div>
      </div>

      <div className="card" style={{ marginBottom: 20 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <h2 style={{ margin: 0 }}>Chainage × Layer Strip View</h2>
          <div style={{ display: "flex", alignItems: "center", gap: 10, fontSize: "0.82rem" }}>
            <span>Step:</span>
            <select value={stepM} onChange={(e) => setStepM(Number(e.target.value))} style={{ width: 100 }}>
              <option value={500}>500 m</option>
              <option value={1000}>1000 m</option>
              <option value={2000}>2000 m</option>
            </select>
            <span><strong style={{ color: "#15803d" }}>■</strong> Approved</span>
            <span><strong style={{ color: "#a16207" }}>■</strong> Under Inspection</span>
            <span><strong style={{ color: "#b91c1c" }}>■</strong> Rejected</span>
            <span><strong style={{ color: "#64748b" }}>■</strong> Not Started</span>
          </div>
        </div>

        {stripData?.rows?.length ? (
          <div style={{ overflowX: "auto", marginTop: 12 }}>
            <table style={{ borderCollapse: "separate", borderSpacing: 4 }}>
              <thead>
                <tr>
                  <th style={{ textAlign: "left", minWidth: 110 }}>Layer</th>
                  {stripData.rows[0].cells.map((c) => (
                    <th key={`${c.from_m}-${c.to_m}`} style={{ fontSize: "0.75rem", whiteSpace: "nowrap" }}>
                      {c.from_chainage}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {stripData.rows.map((row) => (
                  <tr key={row.layer}>
                    <td><strong>{row.layer}</strong></td>
                    {row.cells.map((cell) => {
                      const active =
                        selectedCell?.layer === row.layer &&
                        selectedCell?.from_m === cell.from_m;
                      return (
                        <td key={`${row.layer}-${cell.from_m}`} style={{ padding: 0 }}>
                          <button
                            type="button"
                            onClick={() => setSelectedCell({ layer: row.layer, ...cell })}
                            title={`${row.layer} (${cell.from_chainage} - ${cell.to_chainage}) • ${cell.state} • ${cell.rfis?.length || 0} RFIs`}
                            style={{
                              ...cellStyle(cell.state),
                              borderWidth: active ? 2 : 1,
                              borderStyle: "solid",
                              borderRadius: 4,
                              padding: "6px 8px",
                              fontSize: "0.72rem",
                              cursor: "pointer",
                              minWidth: 62,
                            }}
                          >
                            {cell.rfis?.length ? `${cell.rfis.length} RFI` : cell.state === "approved" ? "OK" : "-"}
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div style={{ color: "#52606d", fontSize: "0.88rem", marginTop: 10 }}>Loading strip view...</div>
        )}

        {selectedCell && (
          <div style={{ marginTop: 14, padding: 12, background: "#f8fafc", borderRadius: 6, border: "1px solid #e2e8f0" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <strong>
                {selectedCell.layer} • {selectedCell.from_chainage} to {selectedCell.to_chainage} ({selectedCell.state})
              </strong>
              <button className="btn btn-sm btn-secondary" onClick={() => setSelectedCell(null)}>Close</button>
            </div>
            {selectedCell.rfis?.length ? (
              <ul style={{ marginTop: 8, marginBottom: 0 }}>
                {selectedCell.rfis.map((r) => (
                  <li key={r.id} style={{ fontSize: "0.86rem", marginBottom: 4 }}>
                    <strong>{r.rfi_number}</strong> ({r.from_chainage} - {r.to_chainage}) — <strong>{r.status}</strong>{" "}
                    (v{r.version})
                  </li>
                ))}
              </ul>
            ) : (
              <div style={{ fontSize: "0.85rem", color: "#52606d", marginTop: 6 }}>
                No RFIs recorded for this stretch segment yet.
              </div>
            )}
          </div>
        )}
      </div>

      <div className="card" style={{ marginBottom: 20 }}>
        <h2>RFIs ({rfis.length})</h2>
        <div className="filters">
          <select value={layerFilter} onChange={(e) => setLayerFilter(e.target.value)}>
            <option value="">All Layers</option>
            {LAYERS.map((l) => (
              <option key={l} value={l}>{l}</option>
            ))}
          </select>
          <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
            <option value="">All Statuses</option>
            <option value="Draft">Draft</option>
            <option value="Submitted">Submitted</option>
            <option value="Scheduled">Scheduled</option>
            <option value="Inspected">Inspected</option>
            <option value="Approved">Approved</option>
            <option value="Partly approved">Partly approved</option>
            <option value="Rejected">Rejected</option>
          </select>
        </div>
        <div style={{ overflowX: "auto" }}>
          <table>
            <thead>
              <tr>
                <th>RFI #</th>
                <th>Layer</th>
                <th>Chainage</th>
                <th>Length</th>
                <th>Status</th>
                <th>Ver</th>
                <th>Workflow Actions</th>
              </tr>
            </thead>
            <tbody>
              {rfis.map((rfi) => (
                <tr key={rfi.id}>
                  <td><strong>{rfi.rfi_number}</strong></td>
                  <td>{rfi.layer_name}</td>
                  <td>{rfi.from_chainage} - {rfi.to_chainage}</td>
                  <td>{rfi.length_m} m</td>
                  <td><span className="badge">{rfi.status}</span></td>
                  <td>v{rfi.version}</td>
                  <td>
                    <div className="actions">
                      {rfi.status === "Draft" && (
                        <button className="btn btn-sm" onClick={() => handleTransition(rfi, "Submitted", "contractor")}>
                          Submit
                        </button>
                      )}
                      {rfi.status === "Submitted" && (
                        <button className="btn btn-sm" onClick={() => handleTransition(rfi, "Scheduled", "engineer")}>
                          Schedule
                        </button>
                      )}
                      {rfi.status === "Scheduled" && (
                        <button className="btn btn-sm" onClick={() => handleTransition(rfi, "Inspected", "engineer")}>
                          Inspect
                        </button>
                      )}
                      {rfi.status === "Inspected" && (
                        <>
                          <button className="btn btn-sm" onClick={() => handleTransition(rfi, "Approved", "engineer")}>
                            Approve
                          </button>
                          <button className="btn btn-sm btn-secondary" onClick={() => handleTransition(rfi, "Partly approved", "engineer")}>
                            Partly Approve
                          </button>
                          <button className="btn btn-sm btn-secondary" onClick={() => handleTransition(rfi, "Rejected", "engineer")}>
                            Reject
                          </button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
              {rfis.length === 0 && (
                <tr>
                  <td colSpan="7" style={{ textAlign: "center", color: "#52606d" }}>
                    No RFIs match the selected filter.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      <div className="card">
        <h3>Recent Audit Logs</h3>
        <div style={{ overflowX: "auto" }}>
          <table>
            <thead>
              <tr>
                <th>ID</th>
                <th>Action</th>
                <th>Actor</th>
                <th>Entity ID</th>
                <th>Time</th>
              </tr>
            </thead>
            <tbody>
              {auditLogs.map((log) => (
                <tr key={log.id}>
                  <td>{log.id}</td>
                  <td><code>{log.action}</code></td>
                  <td>{log.actor_name || log.actor_role || "-"}</td>
                  <td>{log.entity_id}</td>
                  <td>{log.created_at ? new Date(log.created_at).toLocaleString() : "-"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
