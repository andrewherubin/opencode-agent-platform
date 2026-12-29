import { useCallback, useEffect, useMemo, useState } from "react";

interface Health {
  status?: string;
  version?: string;
  pid?: number;
  startedAt?: number;
  home?: string;
}

interface UsageSummary {
  calls?: number;
  inputTokens?: number;
  outputTokens?: number;
  reasoningTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  reportedCost?: number;
  estimatedCost?: number;
  failures?: number;
}

interface AlertRow {
  id?: string;
  kind?: string;
  severity?: string;
  message?: string;
  created_at?: number;
  read_at?: number | null;
  dismissed_at?: number | null;
  [k: string]: unknown;
}

interface TaskRow {
  id?: string;
  title?: string;
  goal?: string;
  status?: string;
  agent?: string | null;
  priority?: number;
  updated_at?: number;
  created_at?: number;
  project_path?: string;
  parent_task_id?: string | null;
  root_task_id?: string | null;
  result?: string | null;
  [k: string]: unknown;
}

interface EventRow {
  id?: string;
  type?: string;
  aggregate_type?: string;
  aggregate_id?: string;
  data?: unknown;
  created_at?: number;
  [k: string]: unknown;
}

async function getJson<T>(path: string): Promise<T> {
  const r = await fetch(path, { headers: { Accept: "application/json" } });
  if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
  return (await r.json()) as T;
}

async function postJson<T>(path: string, body: unknown): Promise<T> {
  const r = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json", Accept: "application/json" },
    body: JSON.stringify(body),
  });
  if (!r.ok) {
    let msg = `${r.status} ${r.statusText}`;
    try {
      const j = await r.json();
      if (j && typeof j === "object" && "message" in j) msg = String((j as { message?: unknown }).message ?? msg);
    } catch {
      // ignore
    }
    throw new Error(msg);
  }
  return (await r.json()) as T;
}

function fmtNum(n: unknown): string {
  return typeof n === "number" && Number.isFinite(n) ? n.toLocaleString() : "-";
}

function fmtCost(n: unknown): string {
  if (typeof n !== "number" || !Number.isFinite(n)) return "-";
  return `$${n.toFixed(4)}`;
}

function fmtTime(ms: unknown): string {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return "-";
  try {
    return new Date(ms).toLocaleString();
  } catch {
    return String(ms);
  }
}

function fmtUptime(startedAt: unknown): string {
  if (typeof startedAt !== "number" || !Number.isFinite(startedAt)) return "-";
  const sec = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) return `${h}h ${m}m ${s}s`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

function statusBadge(status: unknown) {
  const s = typeof status === "string" ? status.toLowerCase() : "";
  if (["ok", "done", "completed", "resolved", "healthy"].includes(s)) return "good";
  if (["running", "in_progress", "claimed", "active", "pending", "queued"].includes(s)) return "info";
  if (["warn", "warning", "blocked"].includes(s)) return "warn";
  if (["error", "failed", "cancelled", "critical", "limited"].includes(s)) return "bad";
  return "";
}

function severityBadge(sev: unknown) {
  const s = typeof sev === "string" ? sev.toLowerCase() : "";
  if (s === "critical" || s === "error") return "bad";
  if (s === "warn" || s === "warning") return "warn";
  if (s === "info") return "info";
  return "";
}

function shortId(id: unknown): string {
  if (typeof id !== "string") return "-";
  return id.length > 14 ? `${id.slice(0, 8)}…${id.slice(-4)}` : id;
}

function readStoredProjectPath(): string {
  if (typeof window === "undefined") return "";
  for (const key of ["projectPath", "project_path", "opencode.projectPath", "lastProjectPath"]) {
    try {
      const v = window.localStorage.getItem(key);
      if (v) return v;
    } catch {
      // ignore
    }
  }
  return "";
}

function extractTask(value: unknown): TaskRow | null {
  if (!value || typeof value !== "object") return null;
  const v = value as { task?: unknown };
  if (v.task && typeof v.task === "object") return v.task as TaskRow;
  if ("id" in (value as object)) return value as TaskRow;
  return null;
}

function extractTaskList(value: unknown): TaskRow[] {
  if (Array.isArray(value)) return value as TaskRow[];
  if (value && typeof value === "object") {
    const v = value as { items?: unknown; tasks?: unknown };
    if (Array.isArray(v.items)) return v.items as TaskRow[];
    if (Array.isArray(v.tasks)) return v.tasks as TaskRow[];
  }
  return [];
}

function extractEventList(value: unknown): EventRow[] {
  if (Array.isArray(value)) return value as EventRow[];
  if (value && typeof value === "object") {
    const v = value as { items?: unknown; events?: unknown };
    if (Array.isArray(v.items)) return v.items as EventRow[];
    if (Array.isArray(v.events)) return v.events as EventRow[];
  }
  return [];
}

export function App() {
  const [health, setHealth] = useState<Health | null>(null);
  const [usage, setUsage] = useState<UsageSummary | null>(null);
  const [alerts, setAlerts] = useState<AlertRow[]>([]);
  const [tasks, setTasks] = useState<TaskRow[]>([]);
  const [events, setEvents] = useState<EventRow[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [lastUpdated, setLastUpdated] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);

  const [view, setView] = useState<"dashboard" | "tasks">("dashboard");
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [taskDetail, setTaskDetail] = useState<TaskRow | null>(null);
  const [taskTree, setTaskTree] = useState<TaskRow[]>([]);
  const [taskDetailError, setTaskDetailError] = useState<string | null>(null);

  const [handoff, setHandoff] = useState({
    projectPath: readStoredProjectPath(),
    prompt: "",
    agent: "orchestrator",
    model: "",
  });
  const [sending, setSending] = useState(false);
  const [handoffResult, setHandoffResult] = useState<unknown>(null);
  const [handoffError, setHandoffError] = useState<string | null>(null);

  useEffect(() => {
    try {
      window.localStorage.setItem("projectPath", handoff.projectPath);
    } catch {
      // ignore
    }
  }, [handoff.projectPath]);

  const refresh = useCallback(async () => {
    const nextErrors: Record<string, string> = {};
    const results = await Promise.allSettled([
      getJson<Health>("/api/health"),
      getJson<{ summary?: UsageSummary } | UsageSummary>("/api/usage/summary"),
      getJson<{ items?: AlertRow[] } | AlertRow[]>("/api/alerts"),
      getJson<{ items?: TaskRow[] } | TaskRow[]>("/api/tasks"),
      getJson<{ items?: EventRow[] } | EventRow[]>("/api/events?limit=50"),
    ]);

    const [h, u, a, t, e] = results;
    if (h.status === "fulfilled") setHealth(h.value);
    else nextErrors.health = h.reason instanceof Error ? h.reason.message : String(h.reason);

    if (u.status === "fulfilled") {
      const v = u.value as { summary?: UsageSummary };
      setUsage(v && typeof v === "object" && "summary" in v ? (v.summary ?? null) : (u.value as UsageSummary));
    } else nextErrors.usage = u.reason instanceof Error ? u.reason.message : String(u.reason);

    if (a.status === "fulfilled") {
      const v = a.value as { items?: AlertRow[] };
      setAlerts(Array.isArray(v?.items) ? v.items : Array.isArray(a.value) ? (a.value as AlertRow[]) : []);
    } else nextErrors.alerts = a.reason instanceof Error ? a.reason.message : String(a.reason);

    if (t.status === "fulfilled") {
      const v = t.value as { items?: TaskRow[] };
      setTasks(Array.isArray(v?.items) ? v.items : Array.isArray(t.value) ? (t.value as TaskRow[]) : []);
    } else nextErrors.tasks = t.reason instanceof Error ? t.reason.message : String(t.reason);

    if (e.status === "fulfilled") {
      setEvents(extractEventList(e.value));
    } else nextErrors.events = e.reason instanceof Error ? e.reason.message : String(e.reason);

    // Selected task details
    if (selectedTaskId) {
      const [d, tr] = await Promise.allSettled([
        getJson<unknown>(`/api/tasks/${encodeURIComponent(selectedTaskId)}`),
        getJson<unknown>(`/api/tasks/${encodeURIComponent(selectedTaskId)}/tree`),
      ]);
      if (d.status === "fulfilled") {
        const task = extractTask(d.value);
        if (task) setTaskDetail(task);
        else setTaskDetailError("Unexpected task response");
      } else {
        setTaskDetailError(d.reason instanceof Error ? d.reason.message : String(d.reason));
      }
      if (tr.status === "fulfilled") {
        setTaskTree(extractTaskList(tr.value));
      } else if (!taskDetailError) {
        // keep prior error precedence; store tree error separately if needed
      }
    }

    setErrors(nextErrors);
    setLastUpdated(Date.now());
    setLoading(false);
  }, [selectedTaskId]);

  useEffect(() => {
    void refresh();
    const id = setInterval(() => void refresh(), 5000);
    return () => clearInterval(id);
  }, [refresh]);

  const activeAlerts = useMemo(
    () => alerts.filter((a) => !a.dismissed_at),
    [alerts],
  );

  const recentTasks = useMemo(() => {
    return [...tasks]
      .sort((a, b) => (Number(b.updated_at ?? b.created_at ?? 0) - Number(a.updated_at ?? a.created_at ?? 0)))
      .slice(0, 20);
  }, [tasks]);

  const healthOk = health?.status === "ok";

  const treeWithDepth = useMemo(() => {
    const depthById = new Map<string, number>();
    return taskTree.map((t) => {
      const parent = t.parent_task_id;
      const d = parent && depthById.has(String(parent)) ? (depthById.get(String(parent))! + 1) : 0;
      if (t.id) depthById.set(String(t.id), d);
      return { task: t, depth: d };
    });
  }, [taskTree]);

  const handleSelectTask = useCallback((id: string) => {
    setSelectedTaskId(id);
    setTaskDetail(null);
    setTaskTree([]);
    setTaskDetailError(null);
    setView("tasks");
  }, []);

  const handleSend = useCallback(async () => {
    if (!handoff.prompt.trim() || !handoff.projectPath.trim()) return;
    setSending(true);
    setHandoffError(null);
    setHandoffResult(null);
    try {
      const body: Record<string, unknown> = {
        projectPath: handoff.projectPath.trim(),
        goal: handoff.prompt.trim(),
        prompt: handoff.prompt.trim(),
        agent: handoff.agent,
      };
      if (handoff.model.trim()) body.model = handoff.model.trim();
      // POST /api/run (or /api/handoff)
      const res = await postJson<unknown>("/api/handoff", body);
      setHandoffResult(res);
      setHandoff((prev) => ({ ...prev, prompt: "" }));
      void refresh();
    } catch (err) {
      setHandoffError(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  }, [handoff, refresh]);

  return (
    <>
      <header>
        <div className="brand">
          <h1>opencode-agent-platform</h1>
          <div className="sub">Local-first agent control plane dashboard</div>
        </div>
        <div className="header-right">
          <div className="view-tabs">
            <button
              className={view === "dashboard" ? "tab active" : "tab"}
              onClick={() => setView("dashboard")}
            >
              Dashboard
            </button>
            <button
              className={view === "tasks" ? "tab active" : "tab"}
              onClick={() => setView("tasks")}
            >
              Tasks
            </button>
          </div>
          <span className="pill">
            <span className={`dot ${healthOk ? "ok" : health ? "bad" : ""}`} />
            {healthOk ? "Daemon healthy" : health ? "Daemon issue" : "Connecting..."}
          </span>
          <span className="muted">
            {lastUpdated ? `Updated ${new Date(lastUpdated).toLocaleTimeString()}` : "Loading..."}
          </span>
          <button onClick={() => void refresh()} title="Refresh now">Refresh</button>
        </div>
      </header>

      <main>
        {view === "dashboard" ? (
          <div className="grid">
            <section className="card span-4">
              <h2>
                Health
                {health?.status ? <span className={`badge ${statusBadge(health.status)}`}>{health.status}</span> : null}
              </h2>
              {errors.health ? <div className="error">Failed to load: {errors.health}</div> : null}
              {!health && loading ? <div className="empty">Loading...</div> : null}
              {health ? (
                <div className="kv">
                  <div className="k">Status</div>
                  <div className="v">{health.status ?? "-"}</div>
                  <div className="k">Version</div>
                  <div className="v mono">{health.version ?? "-"}</div>
                  <div className="k">PID</div>
                  <div className="v mono">{health.pid ?? "-"}</div>
                  <div className="k">Uptime</div>
                  <div className="v">{fmtUptime(health.startedAt)}</div>
                  <div className="k">Started</div>
                  <div className="v">{fmtTime(health.startedAt)}</div>
                  <div className="k">Home</div>
                  <div className="v mono" title={health.home ?? ""}>{health.home || "-"}</div>
                </div>
              ) : null}
            </section>

            <section className="card span-8">
              <h2>
                Usage summary
                <span className="muted" style={{ fontWeight: 400, textTransform: "none", letterSpacing: 0 }}>
                  all-time totals
                </span>
              </h2>
              {errors.usage ? <div className="error">Failed to load: {errors.usage}</div> : null}
              {!usage && loading ? <div className="empty">Loading...</div> : null}
              {usage ? (
                <>
                  <div className="stat-row">
                    <div className="stat">
                      <div className="label">Calls</div>
                      <div className="value">{fmtNum(usage.calls)}</div>
                    </div>
                    <div className="stat">
                      <div className="label">Failures</div>
                      <div className="value" style={{ color: (usage.failures ?? 0) > 0 ? "var(--bad)" : undefined }}>
                        {fmtNum(usage.failures)}
                      </div>
                    </div>
                    <div className="stat">
                      <div className="label">Input tokens</div>
                      <div className="value small">{fmtNum(usage.inputTokens)}</div>
                    </div>
                    <div className="stat">
                      <div className="label">Output tokens</div>
                      <div className="value small">{fmtNum(usage.outputTokens)}</div>
                    </div>
                    <div className="stat">
                      <div className="label">Reasoning</div>
                      <div className="value small">{fmtNum(usage.reasoningTokens)}</div>
                    </div>
                    <div className="stat">
                      <div className="label">Est. cost</div>
                      <div className="value small">{fmtCost(usage.estimatedCost)}</div>
                    </div>
                    <div className="stat">
                      <div className="label">Reported cost</div>
                      <div className="value small">{fmtCost(usage.reportedCost)}</div>
                    </div>
                  </div>
                  <div className="kv" style={{ marginTop: 4 }}>
                    <div className="k">Cache read</div>
                    <div className="v mono">{fmtNum(usage.cacheReadTokens)}</div>
                    <div className="k">Cache write</div>
                    <div className="v mono">{fmtNum(usage.cacheWriteTokens)}</div>
                  </div>
                </>
              ) : null}
              {!usage && !loading && !errors.usage ? <div className="empty">No usage data.</div> : null}
            </section>

            <section className="card span-12">
              <h2>Handoff / Prompt</h2>
              <div className="form-grid">
                <label className="form-field span-6">
                  <span className="label">Project path</span>
                  <input
                    type="text"
                    value={handoff.projectPath}
                    onChange={(e) => setHandoff((p) => ({ ...p, projectPath: e.target.value }))}
                    placeholder="/path/to/project"
                  />
                </label>
                <label className="form-field span-3">
                  <span className="label">Agent</span>
                  <select
                    value={handoff.agent}
                    onChange={(e) => setHandoff((p) => ({ ...p, agent: e.target.value }))}
                  >
                    <option value="orchestrator">orchestrator</option>
                    <option value="coder">coder</option>
                    <option value="quick">quick</option>
                  </select>
                </label>
                <label className="form-field span-3">
                  <span className="label">Model (optional)</span>
                  <input
                    type="text"
                    value={handoff.model}
                    onChange={(e) => setHandoff((p) => ({ ...p, model: e.target.value }))}
                    placeholder="provider/model"
                  />
                </label>
                <label className="form-field span-12">
                  <span className="label">Prompt</span>
                  <textarea
                    rows={4}
                    value={handoff.prompt}
                    onChange={(e) => setHandoff((p) => ({ ...p, prompt: e.target.value }))}
                    placeholder="Describe the task or goal..."
                  />
                </label>
                <div className="form-actions span-12">
                  <button
                    onClick={() => void handleSend()}
                    disabled={sending || !handoff.prompt.trim() || !handoff.projectPath.trim()}
                  >
                    {sending ? "Sending..." : "Send"}
                  </button>
                  {handoffError ? <span className="error">{handoffError}</span> : null}
                  {handoffResult ? (
                    <span className="muted">
                      Result: {JSON.stringify(handoffResult).slice(0, 200)}
                    </span>
                  ) : null}
                </div>
              </div>
            </section>

            <section className="card span-6">
              <h2>
                Alerts
                <span className={`badge ${activeAlerts.length > 0 ? "warn" : "good"}`}>
                  {activeAlerts.length} active
                </span>
              </h2>
              {errors.alerts ? <div className="error">Failed to load: {errors.alerts}</div> : null}
              {!loading && activeAlerts.length === 0 && !errors.alerts ? (
                <div className="empty">No active alerts.</div>
              ) : null}
              {activeAlerts.length > 0 ? (
                <div style={{ overflowX: "auto" }}>
                  <table>
                    <thead>
                      <tr>
                        <th>Severity</th>
                        <th>Kind</th>
                        <th>Message</th>
                        <th>Created</th>
                      </tr>
                    </thead>
                    <tbody>
                      {activeAlerts.slice(0, 20).map((a, i) => (
                        <tr key={String(a.id ?? i)}>
                          <td>
                            <span className={`badge ${severityBadge(a.severity)}`}>{String(a.severity ?? "info")}</span>
                          </td>
                          <td className="mono">{String(a.kind ?? "-")}</td>
                          <td>{String(a.message ?? "-")}</td>
                          <td className="muted">{fmtTime(a.created_at)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}
            </section>

            <section className="card span-6">
              <h2>
                Tasks
                <span className={`badge info`}>{tasks.length} total</span>
              </h2>
              {errors.tasks ? <div className="error">Failed to load: {errors.tasks}</div> : null}
              {!loading && tasks.length === 0 && !errors.tasks ? (
                <div className="empty">No tasks yet.</div>
              ) : null}
              {recentTasks.length > 0 ? (
                <div style={{ overflowX: "auto" }}>
                  <table>
                    <thead>
                      <tr>
                        <th>Status</th>
                        <th>Title / Goal</th>
                        <th>Agent</th>
                        <th>Updated</th>
                        <th>ID</th>
                      </tr>
                    </thead>
                    <tbody>
                      {recentTasks.map((t, i) => (
                        <tr
                          key={String(t.id ?? i)}
                          onClick={() => t.id && handleSelectTask(String(t.id))}
                          style={{ cursor: t.id ? "pointer" : "default" }}
                        >
                          <td>
                            <span className={`badge ${statusBadge(t.status)}`}>{String(t.status ?? "-")}</span>
                          </td>
                          <td>
                            <div>{String(t.title || t.goal || "-")}</div>
                            {t.title && t.goal && t.title !== t.goal ? (
                              <div className="muted" style={{ fontSize: 11, marginTop: 2 }}>{String(t.goal)}</div>
                            ) : null}
                          </td>
                          <td className="mono">{String(t.agent ?? "-")}</td>
                          <td className="muted">{fmtTime(t.updated_at ?? t.created_at)}</td>
                          <td className="mono muted" title={String(t.id ?? "")}>{shortId(t.id)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}
            </section>

            <section className="card span-12">
              <h2>
                Events
                <span className={`badge info`}>{events.length}</span>
              </h2>
              {errors.events ? <div className="error">Failed to load: {errors.events}</div> : null}
              {!loading && events.length === 0 && !errors.events ? (
                <div className="empty">No events.</div>
              ) : null}
              {events.length > 0 ? (
                <div style={{ overflowX: "auto" }}>
                  <table>
                    <thead>
                      <tr>
                        <th>Type</th>
                        <th>Aggregate</th>
                        <th>ID</th>
                        <th>Created</th>
                        <th>Data</th>
                      </tr>
                    </thead>
                    <tbody>
                      {events.slice(0, 50).map((ev, i) => (
                        <tr key={String(ev.id ?? i)}>
                          <td className="mono">{String(ev.type ?? "-")}</td>
                          <td className="mono">{String(ev.aggregate_type ?? "-")} {ev.aggregate_id ? `/${shortId(ev.aggregate_id)}` : ""}</td>
                          <td className="mono muted" title={String(ev.id ?? "")}>{shortId(ev.id)}</td>
                          <td className="muted">{fmtTime(ev.created_at)}</td>
                          <td className="mono" style={{ fontSize: 11, maxWidth: 360, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {typeof ev.data === "string" ? ev.data : JSON.stringify(ev.data ?? {})}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}
            </section>
          </div>
        ) : (
          <div className="grid">
            <section className="card span-12">
              <h2>
                Tasks
                <span className={`badge info`}>{tasks.length} total</span>
              </h2>
              {errors.tasks ? <div className="error">Failed to load: {errors.tasks}</div> : null}
              <div className="task-view">
                <div className="task-list">
                  {tasks.length === 0 ? (
                    <div className="empty">No tasks yet.</div>
                  ) : (
                    <table>
                      <thead>
                        <tr>
                          <th>Status</th>
                          <th>Title / Goal</th>
                          <th>Agent</th>
                          <th>Updated</th>
                          <th>ID</th>
                        </tr>
                      </thead>
                      <tbody>
                        {tasks.map((t, i) => (
                          <tr
                            key={String(t.id ?? i)}
                            className={selectedTaskId === t.id ? "selected" : ""}
                            onClick={() => t.id && handleSelectTask(String(t.id))}
                            style={{ cursor: t.id ? "pointer" : "default" }}
                          >
                            <td>
                              <span className={`badge ${statusBadge(t.status)}`}>{String(t.status ?? "-")}</span>
                            </td>
                            <td>
                              <div>{String(t.title || t.goal || "-")}</div>
                            </td>
                            <td className="mono">{String(t.agent ?? "-")}</td>
                            <td className="muted">{fmtTime(t.updated_at ?? t.created_at)}</td>
                            <td className="mono muted" title={String(t.id ?? "")}>{shortId(t.id)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>

                <div className="task-detail">
                  <h3>Task details</h3>
                  {!selectedTaskId ? <div className="empty">Select a task to view details.</div> : null}
                  {taskDetailError ? <div className="error">Failed to load: {taskDetailError}</div> : null}
                  {selectedTaskId && taskDetail ? (
                    <>
                      <div className="kv">
                        <div className="k">ID</div>
                        <div className="v mono">{String(taskDetail.id ?? "-")}</div>
                        <div className="k">Title</div>
                        <div className="v">{String(taskDetail.title ?? "-")}</div>
                        <div className="k">Goal</div>
                        <div className="v">{String(taskDetail.goal ?? "-")}</div>
                        <div className="k">Status</div>
                        <div className="v">
                          <span className={`badge ${statusBadge(taskDetail.status)}`}>{String(taskDetail.status ?? "-")}</span>
                        </div>
                        <div className="k">Agent</div>
                        <div className="v mono">{String(taskDetail.agent ?? "-")}</div>
                        <div className="k">Priority</div>
                        <div className="v">{taskDetail.priority ?? "-"}</div>
                        <div className="k">Updated</div>
                        <div className="v">{fmtTime(taskDetail.updated_at ?? taskDetail.created_at)}</div>
                        <div className="k">Parent</div>
                        <div className="v mono">{taskDetail.parent_task_id ? shortId(taskDetail.parent_task_id) : "-"}</div>
                        <div className="k">Root</div>
                        <div className="v mono">{taskDetail.root_task_id ? shortId(taskDetail.root_task_id) : "-"}</div>
                      </div>
                      {taskDetail.result ? (
                        <div style={{ marginTop: 12 }}>
                          <div className="muted" style={{ fontSize: 11, marginBottom: 4 }}>Result</div>
                          <pre>{typeof taskDetail.result === "string" ? taskDetail.result : JSON.stringify(taskDetail.result, null, 2)}</pre>
                        </div>
                      ) : null}
                      <div style={{ marginTop: 12 }}>
                        <div className="muted" style={{ fontSize: 11, marginBottom: 4 }}>Tree</div>
                        {taskTree.length === 0 ? (
                          <div className="empty">No tree data.</div>
                        ) : (
                          <div className="task-tree">
                            {treeWithDepth.map(({ task: t, depth }) => (
                              <div key={String(t.id)} className="tree-row" style={{ paddingLeft: depth * 16 }}>
                                <span className={`badge ${statusBadge(t.status)}`}>{String(t.status ?? "-")}</span>
                                <span className="mono muted">{shortId(t.id)}</span>
                                <span>{String(t.title || t.goal || "-")}</span>
                                <span className="muted">{String(t.agent ?? "-")}</span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </>
                  ) : selectedTaskId && !taskDetailError ? (
                    <div className="empty">Loading task...</div>
                  ) : null}
                </div>
              </div>
            </section>
          </div>
        )}

        <div className="footer-note">
          Polling every 5s from <span className="mono">/api/health</span>, <span className="mono">/api/usage/summary</span>,{" "}
          <span className="mono">/api/alerts</span>, <span className="mono">/api/tasks</span>, <span className="mono">/api/events?limit=50</span>.
        </div>
      </main>
    </>
  );
}