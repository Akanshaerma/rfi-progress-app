import { useEffect, useMemo, useState } from "react";

const rawApiBase = (import.meta.env.VITE_API_URL || "").trim().replace(/\/+$/, "");
const API = rawApiBase
  ? rawApiBase.endsWith("/api")
    ? rawApiBase
    : `${rawApiBase}/api`
  : "/api";

async function safeParseJson(res) {
  const text = await res.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return { error: text || res.statusText || "Unexpected server response" };
  }
}
const DEFAULT_LAYERS = ["Embankment", "Subgrade", "GSB", "WMM", "DBM", "BC"];
const DEFAULT_USERS = [
  { id: 1, name: "Rohan Contractor", email: "contractor@road.in", role: "contractor" },
  { id: 2, name: "Ananya Engineer", email: "eng1@road.in", role: "engineer" },
  { id: 3, name: "Vikram Engineer", email: "eng2@road.in", role: "engineer" },
  { id: 4, name: "Meera PM", email: "pm@road.in", role: "pm" },
  { id: 5, name: "Admin User", email: "admin@road.in", role: "admin" },
];

export default function App() {
  const [activeTab, setActiveTab] = useState("dashboard");
  const [packageCode, setPackageCode] = useState("PKG-1");
  const [monthInput, setMonthInput] = useState("2026-12");
  const [monthLabel, setMonthLabel] = useState("2026-12");
  const [layerFilter, setLayerFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [stepM, setStepM] = useState(1000);

  const [packages, setPackages] = useState([{ id: 1, code: "PKG-1", name: "Package 1 (0+000 to 20+000)", start_chainage: "0+000", end_chainage: "20+000" }]);
  const [layers, setLayers] = useState(DEFAULT_LAYERS.map((name, idx) => ({ id: idx + 1, name, seq_order: idx + 1 })));
  const [users, setUsers] = useState(DEFAULT_USERS);
  const [activeUserId, setActiveUserId] = useState(1);

  const activeUser = useMemo(
    () => users.find((u) => Number(u.id) === Number(activeUserId)) || users[0] || DEFAULT_USERS[0],
    [users, activeUserId]
  );
  const engineers = useMemo(() => users.filter((u) => u.role === "engineer"), [users]);
  const layerNames = useMemo(() => layers.map((l) => l.name), [layers]);

  const [form, setForm] = useState({
    layer_name: "WMM",
    from_chainage: "10+000",
    to_chainage: "11+000",
    description: "",
    submit: true,
  });

  const [planForm, setPlanForm] = useState({
    layer_name: "WMM",
    planned_km: "2.5",
  });
  const [bulkCsv, setBulkCsv] = useState(
    "Embankment,5.0\nSubgrade,4.0\nGSB,3.0\nWMM,2.0\nDBM,1.5\nBC,1.0"
  );

  const [pkgForm, setPkgForm] = useState({
    code: "PKG-2",
    name: "Package 2 (0+000 to 20+000)",
    from_chainage: "0+000",
    to_chainage: "20+000",
  });
  const [userForm, setUserForm] = useState({
    name: "",
    email: "",
    role: "contractor",
  });

  const [modal, setModal] = useState(null);
  const [feedback, setFeedback] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [progress, setProgress] = useState([]);
  const [timeline, setTimeline] = useState([]);
  const [rfis, setRfis] = useState([]);
  const [auditLogs, setAuditLogs] = useState([]);
  const [stuckData, setStuckData] = useState({ stuck_next_layer: [], overdue_inspections: [] });
  const [stripData, setStripData] = useState(null);
  const [selectedCell, setSelectedCell] = useState(null);

  async function loadMetadata() {
    try {
      const [pkgRes, layerRes, userRes] = await Promise.all([
        fetch(`${API}/packages`),
        fetch(`${API}/layers`),
        fetch(`${API}/users`),
      ]);
      const [pkgData, layerData, userData] = await Promise.all([
        pkgRes.json(),
        layerRes.json(),
        userRes.json(),
      ]);
      if (pkgRes.ok && pkgData.packages?.length) {
        setPackages(pkgData.packages);
      }
      if (layerRes.ok && layerData.layers?.length) {
        setLayers(layerData.layers);
      }
      if (userRes.ok && userData.users?.length) {
        setUsers(userData.users);
      }
    } catch {
      // Keep fallback defaults if metadata fails temporarily
    }
  }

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
        fetch(`${API}/audit-logs?limit=25`),
        fetch(`${API}/stuck-stretches?package_code=${encodeURIComponent(pkg)}`),
        fetch(`${API}/strip-view?package_code=${encodeURIComponent(pkg)}&step_m=${encodeURIComponent(step)}`),
      ]);

      const [progData, rfiData, logData, sData, stData] = await Promise.all([
        safeParseJson(progRes),
        safeParseJson(rfiRes),
        safeParseJson(logRes),
        safeParseJson(stuckRes),
        safeParseJson(stripRes),
      ]);

      if (!progRes.ok) {
        setFeedback({ type: "error", message: progData.error || "Failed to load progress", gaps: [] });
        return;
      }
      setProgress(progData.summary || []);
      setTimeline(progData.timeline || []);
      if (rfiRes.ok) setRfis(rfiData.rfis || []);
      if (logRes.ok) setAuditLogs(logData.logs || []);
      if (stuckRes.ok) setStuckData(sData || { stuck_next_layer: [], overdue_inspections: [] });
      if (stripRes.ok) {
        setStripData(stData || null);
        setSelectedCell((prev) => {
          if (!prev || !stData?.rows) return null;
          const row = stData.rows.find((r) => r.layer === prev.layer);
          const refreshed = row?.cells?.find(
            (c) => c.from_m === prev.from_m && c.to_m === prev.to_m
          );
          return refreshed ? { layer: row.layer, ...refreshed } : null;
        });
      }
      const firstFailed = [
        [!rfiRes.ok, rfiData],
        [!logRes.ok, logData],
        [!stuckRes.ok, sData],
        [!stripRes.ok, stData],
      ].find(([failed]) => failed);
      if (firstFailed) {
        setFeedback({
          type: "error",
          code: firstFailed[1]?.code,
          message: firstFailed[1]?.error || "Some dashboard sections failed to load",
          gaps: [],
        });
      }
    } catch (err) {
      setFeedback({ type: "error", message: `Failed to load dashboard data: ${err.message}`, gaps: [] });
    }
  }

  useEffect(() => {
    loadMetadata();
  }, []);

  useEffect(() => {
    const trimmed = monthInput.trim();
    if (!/^\d{4}-\d{2}$/.test(trimmed)) return;
    const timer = setTimeout(() => {
      setMonthLabel((prev) => (prev === trimmed ? prev : trimmed));
    }, 400);
    return () => clearTimeout(timer);
  }, [monthInput]);

  useEffect(() => {
    setSelectedCell(null);
  }, [packageCode, stepM]);

  useEffect(() => {
    loadAll();
  }, [packageCode, monthLabel, layerFilter, statusFilter, stepM]);

  async function apiPost(url, payload, method = "POST") {
    try {
      const res = await fetch(`${API}${url}`, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await safeParseJson(res);
      if (!res.ok) {
        setFeedback({
          type: "error",
          code: data.code,
          message: data.error || "Request failed",
          gaps: data.gaps || [],
        });
        if (data.code === "VERSION_CONFLICT") {
          loadAll();
        }
        return null;
      }
      return data;
    } catch (err) {
      setFeedback({ type: "error", message: err.message || "Network error", gaps: [] });
      return null;
    }
  }

  async function handleCreateRfi(e) {
    e.preventDefault();
    setSubmitting(true);
    setFeedback(null);
    try {
      const data = await apiPost("/rfis", {
        ...form,
        package_code: packageCode,
        actor_id: activeUser.id,
        actor_role: activeUser.role,
      });
      if (data) {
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

  async function executeTransition(rfi, nextStatus, extra = {}) {
    setFeedback(null);
    const data = await apiPost(`/rfis/${rfi.id}/transition`, {
      next_status: nextStatus,
      actor_id: activeUser.id,
      actor_role: activeUser.role,
      expected_version: rfi.version,
      ...extra,
    });
    if (data) {
      const children = data.revised_rfis?.length
        ? data.revised_rfis
        : data.revised_rfi
        ? [data.revised_rfi]
        : [];
      const childMsg = children.length
        ? ` | Child draft${children.length > 1 ? "s" : ""} created: ${children.map((c) => c.rfi_number).join(", ")}`
        : "";
      setFeedback({
        type: "success",
        message: `${data.rfi.rfi_number} moved to ${data.rfi.status} (v${data.rfi.version})${childMsg}.`,
        gaps: [],
      });
      setModal(null);
      await loadAll();
    }
  }

  function handleTransitionClick(rfi, nextStatus) {
    setFeedback(null);
    if (nextStatus === "Scheduled") {
      setModal({
        kind: "schedule",
        rfi,
        assignedEngineerId: rfi.assigned_engineer_id || engineers[0]?.id || "",
      });
      return;
    }
    if (nextStatus === "Partly approved") {
      setModal({
        kind: "partial",
        rfi,
        approvedFromChainage: rfi.from_chainage,
        approvedToChainage: rfi.from_chainage,
        rejectionReason: "",
      });
      return;
    }
    if (nextStatus === "Rejected") {
      setModal({
        kind: "reject",
        rfi,
        rejectionReason: "Failed field density / layer check",
      });
      return;
    }
    executeTransition(rfi, nextStatus);
  }

  async function handleModalSubmit(e) {
    e.preventDefault();
    if (!modal) return;
    if (modal.kind === "schedule") {
      await executeTransition(modal.rfi, "Scheduled", {
        assigned_engineer_id: modal.assignedEngineerId ? Number(modal.assignedEngineerId) : undefined,
      });
    } else if (modal.kind === "partial") {
      await executeTransition(modal.rfi, "Partly approved", {
        approved_from_chainage: modal.approvedFromChainage || undefined,
        approved_to_chainage: modal.approvedToChainage,
        rejection_reason: modal.rejectionReason || undefined,
      });
    } else if (modal.kind === "reject") {
      await executeTransition(modal.rfi, "Rejected", {
        rejection_reason: modal.rejectionReason,
      });
    } else if (modal.kind === "edit") {
      setFeedback(null);
      const data = await apiPost(
        `/rfis/${modal.rfi.id}`,
        {
          from_chainage: modal.fromChainage,
          to_chainage: modal.toChainage,
          description: modal.description,
          expected_version: modal.rfi.version,
          actor_id: activeUser.id,
          actor_role: activeUser.role,
        },
        "PATCH"
      );
      if (data) {
        setFeedback({
          type: "success",
          message: `Updated ${data.rfi.rfi_number} (${data.rfi.from_chainage} - ${data.rfi.to_chainage}, v${data.rfi.version}).`,
          gaps: [],
        });
        setModal(null);
        await loadAll();
      }
    }
  }

  async function handleSavePlan(e) {
    e.preventDefault();
    setFeedback(null);
    const data = await apiPost("/monthly-plans", {
      package_code: packageCode,
      month_label: monthLabel,
      layer_name: planForm.layer_name,
      planned_km: Number(planForm.planned_km),
      actor_id: activeUser.id,
      actor_role: activeUser.role,
    });
    if (data) {
      setFeedback({
        type: "success",
        message: `Saved plan: ${data.plan.layer_name} (${data.plan.month_label}) = ${data.plan.planned_km} km.`,
        gaps: [],
      });
      await loadAll();
    }
  }

  async function handleBulkPlanUpload(e) {
    e.preventDefault();
    setFeedback(null);
    const data = await apiPost("/monthly-plans/bulk", {
      package_code: packageCode,
      month_label: monthLabel,
      csv_text: bulkCsv,
      actor_id: activeUser.id,
      actor_role: activeUser.role,
    });
    if (data) {
      setFeedback({
        type: "success",
        message: `Uploaded ${data.plans.length} monthly plan entries for ${packageCode}.`,
        gaps: [],
      });
      await loadAll();
    }
  }

  async function handleCreatePackage(e) {
    e.preventDefault();
    setFeedback(null);
    const data = await apiPost("/packages", {
      ...pkgForm,
      actor_id: activeUser.id,
      actor_role: activeUser.role,
    });
    if (data) {
      setFeedback({ type: "success", message: `Created package ${data.package.code}.`, gaps: [] });
      await loadMetadata();
      setPackageCode(data.package.code);
    }
  }

  async function handleMoveLayer(index, delta) {
    const nextIdx = index + delta;
    if (nextIdx < 0 || nextIdx >= layers.length) return;
    const reordered = [...layers];
    const [moved] = reordered.splice(index, 1);
    reordered.splice(nextIdx, 0, moved);
    const data = await apiPost(
      "/layers/order",
      {
        layer_names: reordered.map((l) => l.name),
        actor_id: activeUser.id,
        actor_role: activeUser.role,
      },
      "PUT"
    );
    if (data) {
      setLayers(data.layers);
      setFeedback({ type: "success", message: "Updated layer sequence order.", gaps: [] });
      await loadAll();
    }
  }

  async function handleCreateUser(e) {
    e.preventDefault();
    setFeedback(null);
    const data = await apiPost("/users", {
      ...userForm,
      actor_id: activeUser.id,
      actor_role: activeUser.role,
    });
    if (data) {
      setFeedback({ type: "success", message: `Created user ${data.user.name} (${data.user.role}).`, gaps: [] });
      setUserForm({ name: "", email: "", role: "contractor" });
      await loadMetadata();
    }
  }

  function getStripCellPresentation(cell) {
    if (cell.partially_approved) {
      const pct = Math.max(0, Math.min(100, cell.coverage_pct ?? 0));
      if (cell.state === "under_inspection") {
        return {
          label: `${pct}% • Insp`,
          style: {
            background: `linear-gradient(90deg, #dcfce7 0%, #dcfce7 ${pct}%, #fef9c3 ${pct}%, #fef9c3 100%)`,
            borderColor: "#ca8a04",
            color: "#713f12",
          },
        };
      }
      if (cell.state === "rejected") {
        return {
          label: `${pct}% • Rej`,
          style: {
            background: `linear-gradient(90deg, #dcfce7 0%, #dcfce7 ${pct}%, #fee2e2 ${pct}%, #fee2e2 100%)`,
            borderColor: "#dc2626",
            color: "#7f1d1d",
          },
        };
      }
      return {
        label: `${pct}%`,
        style: {
          background: `linear-gradient(90deg, #dcfce7 0%, #dcfce7 ${pct}%, #f1f5f9 ${pct}%, #f1f5f9 100%)`,
          borderColor: "#16a34a",
          color: "#14532d",
        },
      };
    }

    if (cell.state === "approved") {
      return {
        label: cell.active_rfi_count ? `${cell.active_rfi_count} RFI` : "OK",
        style: { background: "#dcfce7", borderColor: "#16a34a", color: "#14532d" },
      };
    }
    if (cell.state === "under_inspection") {
      return {
        label: `${cell.active_rfi_count || cell.rfis?.length || 1} RFI`,
        style: { background: "#fef9c3", borderColor: "#ca8a04", color: "#713f12" },
      };
    }
    if (cell.state === "rejected") {
      return {
        label: `${cell.active_rfi_count || cell.rfis?.length || 1} RFI`,
        style: { background: "#fee2e2", borderColor: "#dc2626", color: "#7f1d1d" },
      };
    }
    return {
      label: cell.draft_count > 0 ? "Draft" : "-",
      style: {
        background: "#f1f5f9",
        borderColor: cell.draft_count > 0 ? "#94a3b8" : "#cbd5e1",
        borderStyle: cell.draft_count > 0 ? "dashed" : "solid",
        color: "#475569",
      },
    };
  }

  function statusBadgeClass(status) {
    if (status === "Approved") return "badge badge-approved";
    if (status === "Rejected") return "badge badge-rejected";
    if (status === "Partly approved") return "badge badge-partly";
    if (["Submitted", "Scheduled", "Inspected"].includes(status)) return "badge badge-progress";
    return "badge";
  }

  function formatAuditSummary(log) {
    if (!log.old_value && !log.new_value) return "-";
    const oldStatus = log.old_value?.status;
    const newStatus = log.new_value?.status;
    if (oldStatus && newStatus) return `${oldStatus} → ${newStatus}`;
    if (log.new_value?.rfi_number) return `${log.new_value.rfi_number} (${log.new_value.status || ""})`;
    if (log.new_value?.planned_km !== undefined) return `${log.new_value.layer_name}: ${log.new_value.planned_km} km`;
    if (log.new_value?.count !== undefined) return `${log.new_value.count} plans`;
    if (log.new_value?.code) return `Pkg ${log.new_value.code}`;
    if (log.new_value?.email) return `${log.new_value.email} (${log.new_value.role})`;
    return JSON.stringify(log.new_value).slice(0, 80);
  }

  const canCreateRfi = activeUser.role === "contractor";
  const canManagePlans = ["pm", "admin"].includes(activeUser.role);
  const canAdmin = activeUser.role === "admin";
  const canInspect = ["engineer", "admin"].includes(activeUser.role);

  return (
    <div className="container">
      <div className="header">
        <div>
          <h1 style={{ margin: 0, fontSize: "1.4rem" }}>RFI & Layer-Wise Progress Dashboard</h1>
          <div className="muted">
            Lower-layer chainage dependency enforcement, strip view, stuck stretches & progress tracking
          </div>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <select
            aria-label="Active User"
            value={activeUser.id}
            onChange={(e) => setActiveUserId(Number(e.target.value))}
            style={{ minWidth: 190 }}
          >
            {users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name} ({u.role})
              </option>
            ))}
          </select>
          <select
            aria-label="Package"
            value={packageCode}
            onChange={(e) => setPackageCode(e.target.value)}
            style={{ minWidth: 110 }}
          >
            {packages.map((p) => (
              <option key={p.code} value={p.code}>
                {p.code}
              </option>
            ))}
          </select>
          <input
            aria-label="Month"
            value={monthInput}
            onChange={(e) => setMonthInput(e.target.value)}
            onBlur={() => {
              const trimmed = monthInput.trim();
              if (/^\d{4}-\d{2}$/.test(trimmed) && trimmed !== monthLabel) {
                setMonthLabel(trimmed);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && /^\d{4}-\d{2}$/.test(monthInput.trim())) {
                setMonthLabel(monthInput.trim());
              }
            }}
            placeholder="YYYY-MM"
            style={{ width: 110 }}
          />
          <button
            className="btn btn-secondary"
            onClick={() => {
              const trimmed = monthInput.trim();
              if (/^\d{4}-\d{2}$/.test(trimmed) && trimmed !== monthLabel) {
                setMonthLabel(trimmed);
              } else {
                loadAll();
              }
            }}
          >
            Refresh
          </button>
        </div>
      </div>

      <div className="tabs">
        <button
          type="button"
          className={`tab-btn ${activeTab === "dashboard" ? "active" : ""}`}
          onClick={() => setActiveTab("dashboard")}
        >
          Operations & Progress
        </button>
        <button
          type="button"
          className={`tab-btn ${activeTab === "timeline" ? "active" : ""}`}
          onClick={() => setActiveTab("timeline")}
        >
          Cumulative Over Time & Plans
        </button>
        <button
          type="button"
          className={`tab-btn ${activeTab === "admin" ? "active" : ""}`}
          onClick={() => setActiveTab("admin")}
        >
          Admin Setup {canAdmin ? "" : "(View)"}
        </button>
      </div>

      {feedback && (
        <div className={feedback.type === "error" ? "alert-err" : "alert-ok"} style={{ marginBottom: 16 }}>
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

      {activeTab === "dashboard" && (
        <>
          <div className="grid-2">
            <div className="card">
              <h2>Create / Submit RFI</h2>
              {!canCreateRfi && (
                <div className="muted" style={{ marginBottom: 10 }}>
                  Active role is <strong>{activeUser.role}</strong>. Switch to a <strong>contractor</strong> user above to create RFIs.
                </div>
              )}
              <form className="form-grid" onSubmit={handleCreateRfi}>
                <label>
                  Layer
                  <select
                    value={form.layer_name}
                    onChange={(e) => setForm({ ...form, layer_name: e.target.value })}
                  >
                    {layerNames.map((l) => (
                      <option key={l} value={l}>{l}</option>
                    ))}
                  </select>
                </label>
                <label>
                  Acting As
                  <input value={`${activeUser.name} (${activeUser.role})`} disabled />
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
                <label style={{ gridColumn: "span 2" }}>
                  Work Description (optional)
                  <input
                    value={form.description}
                    onChange={(e) => setForm({ ...form, description: e.target.value })}
                    placeholder="e.g. WMM compaction & field density test"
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
                  <button className="btn" type="submit" disabled={submitting || !canCreateRfi}>
                    {submitting ? "Saving..." : form.submit ? "Create & Submit RFI" : "Save Draft RFI"}
                  </button>
                </div>
              </form>
            </div>

            <div className="card">
              <h2>Planned vs. Actual Progress ({monthLabel})</h2>
              {progress.length === 0 ? (
                <div className="muted">No progress summary rows returned.</div>
              ) : (
                progress.map((row) => (
                  <div className="progress-row" key={row.layer}>
                    <div className="progress-meta">
                      <span>
                        <strong>{row.layer}</strong> (Seq {row.seq_order})
                      </span>
                      <span>
                        Month ({monthLabel}): {row.month_actual_km ?? 0} / {row.planned_km} km ({row.month_achievement_pct ?? 0}%)
                      </span>
                    </div>
                    <div className="muted" style={{ fontSize: "0.78rem", marginBottom: 4 }}>
                      Cumulative (through {monthLabel}): {row.cumulative_actual_km ?? row.achieved_km} / {row.cumulative_planned_km ?? row.planned_km} km ({row.cumulative_achievement_pct ?? row.achievement_pct}%){" "}
                      {row.days_behind > 0 ? `• ${row.days_behind}d behind` : "• On track"}
                    </div>
                    <div className="bar-bg">
                      <div
                        className="bar-fill"
                        style={{ width: `${Math.min(100, Math.max(0, row.cumulative_achievement_pct ?? row.achievement_pct ?? 0))}%` }}
                      />
                    </div>
                  </div>
                ))
              )}

              {canManagePlans && (
                <form onSubmit={handleSavePlan} style={{ display: "flex", gap: 8, marginTop: 14, flexWrap: "wrap" }}>
                  <select
                    value={planForm.layer_name}
                    onChange={(e) => setPlanForm({ ...planForm, layer_name: e.target.value })}
                    style={{ width: 130 }}
                  >
                    {layerNames.map((l) => (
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
              )}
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
                  <div className="muted">No stretches stuck &gt; 30 days.</div>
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
                  <div className="muted">No inspections overdue &gt; 48 hours.</div>
                )}
              </div>
            </div>
          </div>

          <div className="card" style={{ marginBottom: 20 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
              <h2 style={{ margin: 0 }}>Chainage × Layer Strip View</h2>
              <div style={{ display: "flex", alignItems: "center", gap: 10, fontSize: "0.82rem", flexWrap: "wrap" }}>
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
                          const { label, style: cellVisualStyle } = getStripCellPresentation(cell);
                          return (
                            <td key={`${row.layer}-${cell.from_m}`} style={{ padding: 0 }}>
                              <button
                                type="button"
                                onClick={() => setSelectedCell({ layer: row.layer, ...cell })}
                                title={`${row.layer} (${cell.from_chainage} - ${cell.to_chainage}) • ${cell.state} (${cell.coverage_pct ?? 0}% approved) • ${cell.active_rfi_count ?? 0} active / ${cell.draft_count ?? 0} draft RFIs`}
                                style={{
                                  borderStyle: "solid",
                                  ...cellVisualStyle,
                                  borderWidth: active ? 2 : 1,
                                  borderRadius: 4,
                                  padding: "6px 8px",
                                  fontSize: "0.72rem",
                                  cursor: "pointer",
                                  minWidth: 68,
                                }}
                              >
                                {label}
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
              <div className="muted" style={{ marginTop: 10 }}>Loading strip view...</div>
            )}

            {selectedCell && (
              <div style={{ marginTop: 14, padding: 12, background: "#f8fafc", borderRadius: 6, border: "1px solid #e2e8f0" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <strong>
                    {selectedCell.layer} • {selectedCell.from_chainage} to {selectedCell.to_chainage} ({selectedCell.state}, {selectedCell.coverage_pct ?? 0}% approved)
                  </strong>
                  <button className="btn btn-sm btn-secondary" onClick={() => setSelectedCell(null)}>Close</button>
                </div>
                {selectedCell.rfis?.length > 0 && (
                  <ul style={{ marginTop: 8, marginBottom: 0 }}>
                    {selectedCell.rfis.map((r) => (
                      <li key={r.id} style={{ fontSize: "0.86rem", marginBottom: 4 }}>
                        <strong>{r.rfi_number}</strong> ({r.from_chainage} - {r.to_chainage}) — <strong>{r.status}</strong>
                        {r.status === "Draft" ? " (not yet submitted)" : ""} (v{r.version})
                        {r.rejection_reason ? ` — Reason: ${r.rejection_reason}` : ""}
                      </li>
                    ))}
                  </ul>
                )}
                {selectedCell.approved_stretches?.length > 0 && (
                  <ul style={{ marginTop: 8, marginBottom: 0 }}>
                    {selectedCell.approved_stretches.map((a, idx) => (
                      <li key={idx} style={{ fontSize: "0.86rem", marginBottom: 4 }}>
                        Approved Stretch: <strong>{a.from_chainage} - {a.to_chainage}</strong>
                      </li>
                    ))}
                  </ul>
                )}
                {!selectedCell.rfis?.length && !selectedCell.approved_stretches?.length && (
                  <div className="muted" style={{ marginTop: 6 }}>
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
                {layerNames.map((l) => (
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
                    <th>Details / Reason</th>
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
                      <td><span className={statusBadgeClass(rfi.status)}>{rfi.status}</span></td>
                      <td style={{ maxWidth: 220, fontSize: "0.8rem" }}>
                        {rfi.assigned_engineer_name && <div>Eng: {rfi.assigned_engineer_name}</div>}
                        {rfi.rejection_reason && <div style={{ color: "#991b1b" }}>{rfi.rejection_reason}</div>}
                        {rfi.description && <div className="muted">{rfi.description}</div>}
                      </td>
                      <td>v{rfi.version}</td>
                      <td>
                        <div className="actions">
                          {canCreateRfi && (rfi.status === "Draft" || rfi.status === "Rejected") && (
                            <>
                              <button
                                className="btn btn-sm btn-secondary"
                                onClick={() => {
                                  setFeedback(null);
                                  setModal({
                                    kind: "edit",
                                    rfi,
                                    fromChainage: rfi.from_chainage,
                                    toChainage: rfi.to_chainage,
                                    description: rfi.description || "",
                                  });
                                }}
                              >
                                Edit
                              </button>
                              <button
                                className="btn btn-sm"
                                onClick={() => handleTransitionClick(rfi, "Submitted")}
                              >
                                {rfi.status === "Rejected" ? "Resubmit" : "Submit"}
                              </button>
                            </>
                          )}
                          {canInspect && rfi.status === "Submitted" && (
                            <button className="btn btn-sm" onClick={() => handleTransitionClick(rfi, "Scheduled")}>
                              Schedule
                            </button>
                          )}
                          {canInspect && rfi.status === "Scheduled" && (
                            <button className="btn btn-sm" onClick={() => handleTransitionClick(rfi, "Inspected")}>
                              Inspect
                            </button>
                          )}
                          {canInspect && rfi.status === "Inspected" && (
                            <>
                              <button className="btn btn-sm" onClick={() => handleTransitionClick(rfi, "Approved")}>
                                Approve
                              </button>
                              <button className="btn btn-sm btn-secondary" onClick={() => handleTransitionClick(rfi, "Partly approved")}>
                                Partly Approve
                              </button>
                              <button className="btn btn-sm btn-secondary" onClick={() => handleTransitionClick(rfi, "Rejected")}>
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
                      <td colSpan="8" style={{ textAlign: "center", color: "#52606d" }}>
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
                    <th>Entity</th>
                    <th>Actor</th>
                    <th>Summary</th>
                    <th>Time</th>
                  </tr>
                </thead>
                <tbody>
                  {auditLogs.map((log) => (
                    <tr key={log.id}>
                      <td>{log.id}</td>
                      <td><code>{log.action}</code></td>
                      <td>{log.entity_type} #{log.entity_id}</td>
                      <td>{log.actor_name || log.actor_role || "-"}</td>
                      <td style={{ fontSize: "0.8rem" }}>{formatAuditSummary(log)}</td>
                      <td>{log.created_at ? new Date(log.created_at).toLocaleString() : "-"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {activeTab === "timeline" && (
        <div className="grid-2">
          <div className="card">
            <h2>Cumulative Planned vs. Actual Over Time ({packageCode})</h2>
            {timeline.length === 0 ? (
              <div className="muted">No timeline data available yet.</div>
            ) : (
              timeline.map((m) => (
                <div key={m.month_label} style={{ marginBottom: 16 }}>
                  <h3 style={{ marginBottom: 8 }}>Month: {m.month_label}</h3>
                  <table>
                    <thead>
                      <tr>
                        <th>Layer</th>
                        <th>Month Plan</th>
                        <th>Month Actual</th>
                        <th>Cum. Planned</th>
                        <th>Cum. Actual</th>
                      </tr>
                    </thead>
                    <tbody>
                      {m.layers.map((l) => (
                        <tr key={`${m.month_label}-${l.layer}`}>
                          <td><strong>{l.layer}</strong></td>
                          <td>{l.month_planned_km} km</td>
                          <td>{l.month_actual_km} km</td>
                          <td>{l.cumulative_planned_km} km</td>
                          <td>{l.cumulative_actual_km} km</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ))
            )}
          </div>

          <div className="card">
            <h2>Upload Monthly Plan (PM / Admin)</h2>
            {!canManagePlans && (
              <div className="muted" style={{ marginBottom: 10 }}>
                Switch to <strong>Meera PM (pm)</strong> or <strong>Admin User (admin)</strong> to upload monthly plans.
              </div>
            )}
            <form onSubmit={handleBulkPlanUpload}>
              <label style={{ marginBottom: 10 }}>
                CSV Rows (<code>Layer,PlannedKm</code> or <code>YYYY-MM,Layer,PlannedKm</code> for {packageCode} / {monthLabel})
                <textarea
                  rows="8"
                  value={bulkCsv}
                  onChange={(e) => setBulkCsv(e.target.value)}
                  style={{ padding: 10, borderRadius: 6, border: "1px solid #c6d0db", fontFamily: "monospace" }}
                />
              </label>
              <button className="btn" type="submit" disabled={!canManagePlans}>
                Upload Monthly Plan Batch
              </button>
            </form>
          </div>
        </div>
      )}

      {activeTab === "admin" && (
        <div className="grid-2">
          <div className="card">
            <h2>Packages ({packages.length})</h2>
            <table style={{ marginBottom: 14 }}>
              <thead>
                <tr>
                  <th>Code</th>
                  <th>Name</th>
                  <th>Range</th>
                  <th>Length</th>
                </tr>
              </thead>
              <tbody>
                {packages.map((p) => (
                  <tr key={p.code}>
                    <td><strong>{p.code}</strong></td>
                    <td>{p.name}</td>
                    <td>{p.start_chainage} - {p.end_chainage}</td>
                    <td>{p.length_km} km</td>
                  </tr>
                ))}
              </tbody>
            </table>

            {canAdmin && (
              <form className="form-grid" onSubmit={handleCreatePackage}>
                <label>
                  Code
                  <input value={pkgForm.code} onChange={(e) => setPkgForm({ ...pkgForm, code: e.target.value })} required />
                </label>
                <label>
                  Name
                  <input value={pkgForm.name} onChange={(e) => setPkgForm({ ...pkgForm, name: e.target.value })} required />
                </label>
                <label>
                  From Chainage
                  <input value={pkgForm.from_chainage} onChange={(e) => setPkgForm({ ...pkgForm, from_chainage: e.target.value })} required />
                </label>
                <label>
                  To Chainage
                  <input value={pkgForm.to_chainage} onChange={(e) => setPkgForm({ ...pkgForm, to_chainage: e.target.value })} required />
                </label>
                <div style={{ gridColumn: "span 2" }}>
                  <button className="btn btn-sm" type="submit">Add Package</button>
                </div>
              </form>
            )}
          </div>

          <div className="card">
            <h2>Layer Order (Bottom → Top)</h2>
            <table style={{ marginBottom: 16 }}>
              <thead>
                <tr>
                  <th>Seq</th>
                  <th>Layer</th>
                  {canAdmin && <th>Reorder</th>}
                </tr>
              </thead>
              <tbody>
                {layers.map((l, idx) => (
                  <tr key={l.id}>
                    <td>{l.seq_order}</td>
                    <td><strong>{l.name}</strong></td>
                    {canAdmin && (
                      <td>
                        <div className="actions">
                          <button className="btn btn-sm btn-secondary" disabled={idx === 0} onClick={() => handleMoveLayer(idx, -1)}>Up</button>
                          <button className="btn btn-sm btn-secondary" disabled={idx === layers.length - 1} onClick={() => handleMoveLayer(idx, 1)}>Down</button>
                        </div>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>

            <h2>Users ({users.length})</h2>
            <table style={{ marginBottom: 14 }}>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Email</th>
                  <th>Role</th>
                </tr>
              </thead>
              <tbody>
                {users.map((u) => (
                  <tr key={u.id}>
                    <td>{u.name}</td>
                    <td>{u.email}</td>
                    <td><span className="badge">{u.role}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>

            {canAdmin && (
              <form className="form-grid" onSubmit={handleCreateUser}>
                <label>
                  Name
                  <input value={userForm.name} onChange={(e) => setUserForm({ ...userForm, name: e.target.value })} required />
                </label>
                <label>
                  Email
                  <input type="email" value={userForm.email} onChange={(e) => setUserForm({ ...userForm, email: e.target.value })} required />
                </label>
                <label>
                  Role
                  <select value={userForm.role} onChange={(e) => setUserForm({ ...userForm, role: e.target.value })}>
                    <option value="contractor">contractor</option>
                    <option value="engineer">engineer</option>
                    <option value="pm">pm</option>
                    <option value="admin">admin</option>
                  </select>
                </label>
                <div style={{ display: "flex", alignItems: "flex-end" }}>
                  <button className="btn btn-sm" type="submit">Add User</button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {modal && (
        <div className="modal-backdrop">
          <div className="modal-card">
            <h3 style={{ marginTop: 0 }}>
              {modal.kind === "schedule" && `Schedule ${modal.rfi.rfi_number}`}
              {modal.kind === "partial" && `Partly Approve ${modal.rfi.rfi_number}`}
              {modal.kind === "reject" && `Reject ${modal.rfi.rfi_number}`}
              {modal.kind === "edit" && `Edit ${modal.rfi.rfi_number}`}
            </h3>
            {feedback?.type === "error" && (
              <div className="alert-err" style={{ marginTop: 0, marginBottom: 12 }}>
                <strong>{feedback.code ? `[${feedback.code}] ` : ""}</strong>
                {feedback.message}
              </div>
            )}
            <form onSubmit={handleModalSubmit} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              {modal.kind === "schedule" && (
                <label>
                  Assign Engineer
                  <select
                    value={modal.assignedEngineerId}
                    onChange={(e) => setModal({ ...modal, assignedEngineerId: e.target.value })}
                  >
                    {engineers.map((eng) => (
                      <option key={eng.id} value={eng.id}>{eng.name}</option>
                    ))}
                  </select>
                </label>
              )}

              {modal.kind === "partial" && (
                <>
                  <div className="muted">
                    Approved sub-stretch within <strong>{modal.rfi.from_chainage}</strong> to <strong>{modal.rfi.to_chainage}</strong>. Any unapproved start/end remainder becomes a <code>/R</code> draft revision.
                  </div>
                  <label>
                    Approved From Chainage
                    <input
                      value={modal.approvedFromChainage}
                      onChange={(e) => setModal({ ...modal, approvedFromChainage: e.target.value })}
                      required
                    />
                  </label>
                  <label>
                    Approved To Chainage
                    <input
                      value={modal.approvedToChainage}
                      onChange={(e) => setModal({ ...modal, approvedToChainage: e.target.value })}
                      required
                    />
                  </label>
                  <label>
                    Note / Reason for Rejected Remainder (optional)
                    <input
                      value={modal.rejectionReason}
                      onChange={(e) => setModal({ ...modal, rejectionReason: e.target.value })}
                      placeholder="e.g. Compaction failed beyond 10+300"
                    />
                  </label>
                </>
              )}

              {modal.kind === "reject" && (
                <label>
                  Rejection Reason
                  <input
                    value={modal.rejectionReason}
                    onChange={(e) => setModal({ ...modal, rejectionReason: e.target.value })}
                    required
                  />
                </label>
              )}

              {modal.kind === "edit" && (
                <>
                  <label>
                    From Chainage
                    <input
                      value={modal.fromChainage}
                      onChange={(e) => setModal({ ...modal, fromChainage: e.target.value })}
                      required
                    />
                  </label>
                  <label>
                    To Chainage
                    <input
                      value={modal.toChainage}
                      onChange={(e) => setModal({ ...modal, toChainage: e.target.value })}
                      required
                    />
                  </label>
                  <label>
                    Description
                    <input
                      value={modal.description}
                      onChange={(e) => setModal({ ...modal, description: e.target.value })}
                    />
                  </label>
                </>
              )}

              <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
                <button type="button" className="btn btn-secondary" onClick={() => setModal(null)}>Cancel</button>
                <button type="submit" className="btn">Confirm</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
