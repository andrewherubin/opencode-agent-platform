import { useCallback, useEffect, useMemo, useState } from "react";

type Json = Record<string, unknown>;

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
  [k: string]: unknown;
}

async function getJson<T>(path: string): Promise<T> {
  const r = await fetch(path, { headers: { Accept: "application/json" } });
  if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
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
  if (["running", "in_progress", "claimed", "active", "pending"].includes(s)) return "info";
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

export function App() {
  const [health, setHealth] = useState<Health | null>(null);
  const [usage, setUsage] = useState<UsageSummary | null>(null);
  const [alerts, setAlerts] = useState<AlertRow[]>([]);
  const [tasks, setTasks] = useState<TaskRow[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [lastUpdated, setLastUpdated] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    const nextErrors: Record<string, string> = {};
    const results = await Promise.allSettled([
      getJson<Health>("/api/health"),
      getJson<{ summary?: UsageSummary } | UsageSummary>("/api/usage/summary"),
      getJson<{ items?: AlertRow[] } | AlertRow[]>("/api/alerts"),
      getJson<{ items?: TaskRow[] } | TaskRow[]>("/api/tasks"),
    ]);

    const [h, u, a, t] = results;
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

    setErrors(nextErrors);
    setLastUpdated(Date.now());
    setLoading(false);
  }, []);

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

  return (
    <>
      <header>
        <div className="brand">
          <h1>opencode-agent-platform</h1>
          <div className="sub">Local-first agent control plane dashboard</div>
        </div>
        <div className="header-right">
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
                      <tr key={String(t.id ?? i)}>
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
        </div>

        <div className="footer-note">
          Polling every 5s from <span className="mono">/api/health</span>, <span className="mono">/api/usage/summary</span>,{" "}
          <span className="mono">/api/alerts</span>, <span className="mono">/api/tasks</span>. Read-only dashboard.
        </div>
      </main>
    </>
  );
}
