import { useCallback, useEffect, useMemo, useState } from "react";

type Page = "run" | "projects" | "agents" | "metrics" | "alerts" | "settings";

interface Project { id: string; name: string; path: string; stats?: { total?: number; active?: number; completed?: number; failed?: number } }
interface Task { id?: string; title?: string; goal?: string; status?: string; agent?: string | null; project_id?: string; project_path?: string; parent_task_id?: string | null; root_task_id?: string | null; created_at?: number; updated_at?: number; completed_at?: number; result?: string | null }
interface AlertRow { id?: string; type?: string; severity?: string; title?: string; message?: string; created_at?: number; dismissed_at?: number | null }
interface UsageSummary { calls?: number; inputTokens?: number; outputTokens?: number; reasoningTokens?: number; cacheReadTokens?: number; cacheWriteTokens?: number; reportedCost?: number; estimatedCost?: number; failures?: number }
interface Health { status?: string; version?: string; pid?: number; startedAt?: number; home?: string }
interface Decision { id?: string; session_id?: string; task_id?: string; request_kind?: string; origin?: string; chosen_provider?: string; chosen_model?: string; chosen_tier?: string; reason?: string; estimated_input_tokens?: number; context_window?: number; utilization?: number; created_at?: number }
interface CallRow { id?: string; provider_id?: string; model_id?: string; tier?: string; agent?: string; status?: string; input_tokens?: number; output_tokens?: number; estimated_cost?: number; latency_ms?: number; started_at?: number; request_kind?: string }

async function getJson<T>(path: string): Promise<T> {
  const r = await fetch(path, { headers: { Accept: "application/json" } });
  if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
  return (await r.json()) as T;
}
async function postJson<T>(path: string, body: unknown): Promise<T> {
  const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json", Accept: "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) {
    let msg = `${r.status} ${r.statusText}`;
    try { const j = await r.json() as any; msg = j?.message || msg; } catch {}
    throw new Error(msg);
  }
  return (await r.json()) as T;
}

function fmtTime(ts?: number | null) {
  if (!ts) return "—";
  return new Date(ts).toLocaleString();
}
function fmtNum(n?: number | null) {
  if (n === undefined || n === null || Number.isNaN(n)) return "—";
  return new Intl.NumberFormat().format(n);
}
function fmtMoney(n?: number | null) {
  if (n === undefined || n === null || Number.isNaN(n)) return "—";
  return `$${Number(n).toFixed(4)}`;
}
function fmtDuration(ms?: number | null) {
  if (!ms || ms < 0) return "—";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60); const rs = s % 60;
  if (m < 60) return `${m}m ${rs}s`;
  const h = Math.floor(m / 60); return `${h}h ${m % 60}m`;
}
function shortId(id?: string | null) { return id ? id.slice(0, 8) : "—"; }
function pillClass(v?: string | null) { return `pill ${(v || "").toLowerCase()}`; }
function parseResult(raw?: string | null): any {
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return raw; }
}

const NAV: Array<{ id: Page; label: string; icon: string; sub: string }> = [
  { id: "run", label: "Run", icon: "▶", sub: "Spin up an agent for a project" },
  { id: "projects", label: "Projects", icon: "◫", sub: "Manage projects and onboarding" },
  { id: "agents", label: "Agents", icon: "◉", sub: "Monitor running and queued work" },
  { id: "metrics", label: "Metrics", icon: "▤", sub: "Routing, performance, and cost" },
  { id: "alerts", label: "Alerts", icon: "!", sub: "Limits, failures, and notifications" },
  { id: "settings", label: "Settings", icon: "⚙", sub: "Runtime and platform info" },
];

export function App() {
  const [page, setPage] = useState<Page>("run");
  const [health, setHealth] = useState<Health | null>(null);
  const [healthErr, setHealthErr] = useState("");
  const [projects, setProjects] = useState<Project[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [alerts, setAlerts] = useState<AlertRow[]>([]);
  const [usage, setUsage] = useState<UsageSummary | null>(null);
  const [metrics, setMetrics] = useState<any>(null);
  const [loading, setLoading] = useState(false);

  const [selectedProjectPath, setSelectedProjectPath] = useState(() => localStorage.getItem("helm.projectPath") || "");
  const [prompt, setPrompt] = useState("");
  const [agent, setAgent] = useState("orchestrator");
  const [model, setModel] = useState("");
  const [runBusy, setRunBusy] = useState(false);
  const [runMsg, setRunMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const [newProjectPath, setNewProjectPath] = useState("");
  const [newProjectName, setNewProjectName] = useState("");
  const [projectMsg, setProjectMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const [selectedTaskId, setSelectedTaskId] = useState<string>("");
  const [taskDetail, setTaskDetail] = useState<Task | null>(null);
  const [taskTree, setTaskTree] = useState<Task[]>([]);

  const selectedProject = useMemo(() => projects.find(p => p.path === selectedProjectPath) || null, [projects, selectedProjectPath]);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [h, p, t, a, u, m] = await Promise.all([
        getJson<Health>("/api/health").catch(e => { setHealthErr(String(e)); return null; }),
        getJson<{items: Project[]}>("/api/projects").catch(() => ({items: []})),
        getJson<{items: Task[]}>("/api/tasks").catch(() => ({items: []})),
        getJson<{items: AlertRow[]}>("/api/alerts").catch(() => ({items: []})),
        getJson<{summary: UsageSummary}>("/api/usage/summary").catch(() => ({summary: {}})),
        getJson<any>("/api/metrics/overview").catch(() => null),
      ]);
      if (h) { setHealth(h); setHealthErr(""); }
      setProjects(p.items || []);
      setTasks(t.items || []);
      setAlerts(a.items || []);
      setUsage(u.summary || null);
      setMetrics(m);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { refresh(); const id = setInterval(refresh, 5000); return () => clearInterval(id); }, [refresh]);

  useEffect(() => { localStorage.setItem("helm.projectPath", selectedProjectPath); }, [selectedProjectPath]);

  useEffect(() => {
    if (!selectedProjectPath && projects.length > 0) setSelectedProjectPath(projects[0].path);
  }, [projects, selectedProjectPath]);

  useEffect(() => {
    if (!selectedTaskId) { setTaskDetail(null); setTaskTree([]); return; }
    let cancelled = false;
    (async () => {
      try {
        const [d, tr] = await Promise.all([
          getJson<{task: Task}>(`/api/tasks/${selectedTaskId}`),
          getJson<{items: Task[]}>(`/api/tasks/${selectedTaskId}/tree`).catch(() => ({items: []})),
        ]);
        if (!cancelled) { setTaskDetail(d.task); setTaskTree(tr.items || []); }
      } catch {
        if (!cancelled) { setTaskDetail(null); setTaskTree([]); }
      }
    })();
    return () => { cancelled = true; };
  }, [selectedTaskId, tasks]);

  async function onRun(e: React.FormEvent) {
    e.preventDefault();
    setRunMsg(null);
    if (!selectedProjectPath) { setRunMsg({ kind: "error", text: "Select a project first." }); return; }
    if (!prompt.trim()) { setRunMsg({ kind: "error", text: "Enter a goal for the agent." }); return; }
    setRunBusy(true);
    try {
      const res = await postJson<{task: Task}>("/api/run", { projectPath: selectedProjectPath, prompt: prompt.trim(), agent, model: model.trim() || undefined });
      setRunMsg({ kind: "ok", text: `Agent started (task ${shortId(res.task?.id)}).` });
      setPrompt("");
      setSelectedTaskId(res.task?.id || "");
      setPage("agents");
      await refresh();
    } catch (err) {
      setRunMsg({ kind: "error", text: String(err) });
    } finally {
      setRunBusy(false);
    }
  }

  async function onAddProject(e: React.FormEvent) {
    e.preventDefault();
    setProjectMsg(null);
    if (!newProjectPath.trim()) { setProjectMsg({ kind: "error", text: "Project path is required." }); return; }
    try {
      await postJson("/api/projects", { path: newProjectPath.trim(), name: newProjectName.trim() || undefined });
      setProjectMsg({ kind: "ok", text: "Project added." });
      setSelectedProjectPath(newProjectPath.trim());
      setNewProjectPath(""); setNewProjectName("");
      await refresh();
    } catch (err) {
      setProjectMsg({ kind: "error", text: String(err) });
    }
  }

  const visibleTasks = useMemo(() => {
    const list = selectedProjectPath ? tasks.filter(t => t.project_id === selectedProject?.id || t.project_path === selectedProjectPath) : tasks;
    return [...list].sort((a,b) => (b.updated_at || b.created_at || 0) - (a.updated_at || a.created_at || 0));
  }, [tasks, selectedProjectPath, selectedProject]);

  const runningCount = tasks.filter(t => t.status === "running").length;
  const queuedCount = tasks.filter(t => t.status === "queued").length;

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <div className="brandMark">Helm</div>
          <div className="brandSub">Local agent command center</div>
        </div>
        <nav className="nav">
          {NAV.map(item => (
            <button key={item.id} className={`navItem ${page === item.id ? "active" : ""}`} onClick={() => setPage(item.id)}>
              <span className="navIcon">{item.icon}</span>
              <span>{item.label}</span>
            </button>
          ))}
        </nav>
        <div className="sideFooter">
          <div><span className={`dot ${health?.status === "ok" ? "ok" : "bad"}`}></span>{health?.status === "ok" ? "Daemon connected" : "Daemon offline"}</div>
          <div style={{marginTop:8}}>{runningCount} running · {queuedCount} queued</div>
        </div>
      </aside>

      <main className="main">
        <div className="topbar">
          <div>
            <h1 className="pageTitle">{NAV.find(n=>n.id===page)?.label}</h1>
            <p className="pageSub">{NAV.find(n=>n.id===page)?.sub}</p>
          </div>
          <div className="topActions">
            <select value={selectedProjectPath} onChange={e => setSelectedProjectPath(e.target.value)} style={{minWidth:260}}>
              <option value="">All projects</option>
              {projects.map(p => <option key={p.id} value={p.path}>{p.name}</option>)}
            </select>
            <button className="btn ghost" onClick={refresh} disabled={loading}>{loading ? "Refreshing..." : "Refresh"}</button>
          </div>
        </div>

        {page === "run" && <RunPage projects={projects} selectedProjectPath={selectedProjectPath} setSelectedProjectPath={setSelectedProjectPath} agent={agent} setAgent={setAgent} model={model} setModel={setModel} prompt={prompt} setPrompt={setPrompt} onRun={onRun} runBusy={runBusy} runMsg={runMsg} tasks={visibleTasks.slice(0,8)} onSelectTask={(id)=>{setSelectedTaskId(id); setPage("agents");}} />}
        {page === "projects" && <ProjectsPage projects={projects} newProjectPath={newProjectPath} setNewProjectPath={setNewProjectPath} newProjectName={newProjectName} setNewProjectName={setNewProjectName} onAddProject={onAddProject} projectMsg={projectMsg} onSelect={(p)=>{setSelectedProjectPath(p.path); setPage("run");}} />}
        {page === "agents" && <AgentsPage tasks={visibleTasks} selectedTaskId={selectedTaskId} setSelectedTaskId={setSelectedTaskId} taskDetail={taskDetail} taskTree={taskTree} />}
        {page === "metrics" && <MetricsPage usage={usage} metrics={metrics} />}
        {page === "alerts" && <AlertsPage alerts={alerts} />}
        {page === "settings" && <SettingsPage health={health} healthErr={healthErr} />}
      </main>
    </div>
  );
}

function RunPage(props: any) {
  const { projects, selectedProjectPath, setSelectedProjectPath, agent, setAgent, model, setModel, prompt, setPrompt, onRun, runBusy, runMsg, tasks, onSelectTask } = props;
  return (
    <div className="grid two">
      <div className="card">
        <div className="cardHeader"><div><h2 className="cardTitle">Spin up an agent</h2><p className="cardSub">Pick a project, define the goal, and let Helm route and run it.</p></div></div>
        <form onSubmit={onRun} className="formGrid">
          <div>
            <label>Project</label>
            <select value={selectedProjectPath} onChange={e=>setSelectedProjectPath(e.target.value)}>
              <option value="">Select a project...</option>
              {projects.map((p:Project)=><option key={p.id} value={p.path}>{p.name} — {p.path}</option>)}
            </select>
          </div>
          <div>
            <label>Agent</label>
            <select value={agent} onChange={e=>setAgent(e.target.value)}>
              <option value="orchestrator">orchestrator (plans & delegates)</option>
              <option value="coder">coder (implements)</option>
              <option value="quick">quick (fast/small)</option>
            </select>
          </div>
          <div className="full">
            <label>Goal</label>
            <textarea value={prompt} onChange={e=>setPrompt(e.target.value)} placeholder="Describe the outcome you want. Be specific about what should change, what done looks like, and any constraints." />
          </div>
          <div>
            <label>Model override (optional)</label>
            <input value={model} onChange={e=>setModel(e.target.value)} placeholder="provider/model (leave empty for auto routing)" />
          </div>
          <div style={{display:"flex", alignItems:"end"}}>
            <button className="btn primary" disabled={runBusy} type="submit">{runBusy ? "Starting..." : "Run agent"}</button>
          </div>
        </form>
        {runMsg && <div className={`msg ${runMsg.kind}`}>{runMsg.text}</div>}
      </div>

      <div className="card">
        <div className="cardHeader"><div><h2 className="cardTitle">Recent runs</h2><p className="cardSub">Latest tasks for the selected project.</p></div></div>
        <div className="list">
          {tasks.length === 0 && <div className="empty">No runs yet.</div>}
          {tasks.map((t:Task)=>(
            <div className="listItem" key={t.id} onClick={()=>onSelectTask(t.id)} style={{cursor:"pointer"}}>
              <div className="listTop">
                <div className="listTitle">{t.title || t.goal || "Untitled task"}</div>
                <span className={pillClass(t.status)}>{t.status || "unknown"}</span>
              </div>
              <div className="listMeta">{t.agent || "agent"} · {fmtTime(t.updated_at || t.created_at)} · {shortId(t.id)}</div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function ProjectsPage({projects, newProjectPath, setNewProjectPath, newProjectName, setNewProjectName, onAddProject, projectMsg, onSelect}: any) {
  return (
    <div className="grid" style={{gap:16}}>
      <div className="grid cards">
        <div className="card"><div className="statLabel">Projects</div><div className="statValue">{projects.length}</div><div className="statMeta">Registered in Helm</div></div>
        <div className="card"><div className="statLabel">Active tasks</div><div className="statValue">{projects.reduce((a:number,p:Project)=>a+(p.stats?.active||0),0)}</div><div className="statMeta">Queued/running now</div></div>
        <div className="card"><div className="statLabel">Completed</div><div className="statValue">{projects.reduce((a:number,p:Project)=>a+(p.stats?.completed||0),0)}</div><div className="statMeta">Across all projects</div></div>
        <div className="card"><div className="statLabel">Failures</div><div className="statValue">{projects.reduce((a:number,p:Project)=>a+(p.stats?.failed||0),0)}</div><div className="statMeta">Needs attention</div></div>
      </div>

      <div className="grid twoEven">
        <div className="card">
          <div className="cardHeader"><div><h2 className="cardTitle">Add a project</h2><p className="cardSub">Register an existing folder. You can onboard/context-normalize it next.</p></div></div>
          <form onSubmit={onAddProject} className="formGrid">
            <div className="full"><label>Project path</label><input value={newProjectPath} onChange={e=>setNewProjectPath(e.target.value)} placeholder="C:\\path\\to\\project" /></div>
            <div><label>Name (optional)</label><input value={newProjectName} onChange={e=>setNewProjectName(e.target.value)} placeholder="My project" /></div>
            <div style={{display:"flex",alignItems:"end"}}><button className="btn primary" type="submit">Add project</button></div>
          </form>
          {projectMsg && <div className={`msg ${projectMsg.kind}`}>{projectMsg.text}</div>}
        </div>

        <div className="card">
          <div className="cardHeader"><div><h2 className="cardTitle">Registered projects</h2><p className="cardSub">Select a project to run agents against it.</p></div></div>
          <div className="list">
            {projects.length === 0 && <div className="empty">No projects yet. Add one to get started.</div>}
            {projects.map((p:Project)=>(
              <div key={p.id} className="listItem">
                <div className="listTop">
                  <div>
                    <div className="listTitle">{p.name}</div>
                    <div className="listMeta mono">{p.path}</div>
                  </div>
                  <button className="btn ghost" onClick={()=>onSelect(p)}>Open</button>
                </div>
                <div className="split" style={{marginTop:10}}>
                  <span className="pill">{p.stats?.total || 0} tasks</span>
                  <span className="pill running">{p.stats?.active || 0} active</span>
                  <span className="pill completed">{p.stats?.completed || 0} done</span>
                  {(p.stats?.failed || 0) > 0 && <span className="pill failed">{p.stats?.failed} failed</span>}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function AgentsPage({tasks, selectedTaskId, setSelectedTaskId, taskDetail, taskTree}: any) {
  const roots = tasks.filter((t:Task) => !t.parent_task_id);
  return (
    <div className="grid two">
      <div className="card">
        <div className="cardHeader"><div><h2 className="cardTitle">Agent runs</h2><p className="cardSub">Live task status (root tasks and subtasks).</p></div></div>
        <div className="tableWrap">
          <table>
            <thead><tr><th>Status</th><th>Task</th><th>Agent</th><th>Updated</th></tr></thead>
            <tbody>
              {tasks.length === 0 && <tr><td colSpan={4} className="muted">No tasks.</td></tr>}
              {tasks.map((t:Task)=>(
                <tr key={t.id} onClick={()=>setSelectedTaskId(t.id)} style={{cursor:"pointer", background: selectedTaskId===t.id?"rgba(110,168,255,.08)":"transparent"}}>
                  <td><span className={pillClass(t.status)}>{t.status}</span></td>
                  <td><div>{t.title || t.goal || "Untitled"}</div><div className="muted mono">{shortId(t.id)}{t.parent_task_id ? " · subtask" : ""}</div></td>
                  <td>{t.agent || "—"}</td>
                  <td className="muted">{fmtTime(t.updated_at || t.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="card">
        <div className="cardHeader"><div><h2 className="cardTitle">Task detail</h2><p className="cardSub">Inspect a run and its subtasks.</p></div></div>
        {!taskDetail && <div className="empty">Select a task to inspect.</div>}
        {taskDetail && (
          <div className="list">
            <div className="listItem">
              <div className="listTop"><div className="listTitle">{taskDetail.title || taskDetail.goal}</div><span className={pillClass(taskDetail.status)}>{taskDetail.status}</span></div>
              <div className="listMeta">Agent: {taskDetail.agent || "—"} · Created: {fmtTime(taskDetail.created_at)} · Updated: {fmtTime(taskDetail.updated_at)}</div>
              <div className="listMeta mono">ID: {taskDetail.id}</div>
            </div>
            <div>
              <div className="statLabel" style={{marginBottom:8}}>Task tree</div>
              <div className="list">
                {taskTree.length === 0 && <div className="muted">No tree data.</div>}
                {taskTree.map((t:Task)=>(
                  <div key={t.id} className="listItem" style={{marginLeft: t.parent_task_id ? 18 : 0}}>
                    <div className="listTop"><div className="listTitle">{t.title || t.goal}</div><span className={pillClass(t.status)}>{t.status}</span></div>
                    <div className="listMeta">{t.agent || "agent"} · {shortId(t.id)}</div>
                  </div>
                ))}
              </div>
            </div>
            <div>
              <div className="statLabel" style={{marginBottom:8}}>Result</div>
              <div className="listItem"><pre>{typeof parseResult(taskDetail.result) === "string" ? String(parseResult(taskDetail.result)) : JSON.stringify(parseResult(taskDetail.result), null, 2) || "No result yet."}</pre></div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function MetricsPage({usage, metrics}: any) {
  const byTier = (metrics?.byTier || []) as any[];
  const byModel = (metrics?.byModel || []) as any[];
  const recent = (metrics?.recentDecisions || []) as Decision[];
  const hourly = (metrics?.hourly || []) as any[];
  const maxCalls = Math.max(1, ...byTier.map((t:any)=>Number(t.calls||0)));
  const maxHour = Math.max(1, ...hourly.map((h:any)=>Number(h.calls||0)));
  return (
    <div className="grid" style={{gap:16}}>
      <div className="grid cards">
        <div className="card"><div className="statLabel">Total calls</div><div className="statValue">{fmtNum(usage?.calls)}</div><div className="statMeta">All model calls</div></div>
        <div className="card"><div className="statLabel">Tokens in / out</div><div className="statValue">{fmtNum((usage?.inputTokens||0) + (usage?.outputTokens||0))}</div><div className="statMeta">{fmtNum(usage?.inputTokens)} in · {fmtNum(usage?.outputTokens)} out</div></div>
        <div className="card"><div className="statLabel">Cache read</div><div className="statValue">{fmtNum(usage?.cacheReadTokens)}</div><div className="statMeta">Reasoning: {fmtNum(usage?.reasoningTokens)}</div></div>
        <div className="card"><div className="statLabel">Estimated cost</div><div className="statValue">{fmtMoney(usage?.estimatedCost)}</div><div className="statMeta">Reported: {fmtMoney(usage?.reportedCost)} · failures: {fmtNum(usage?.failures)}</div></div>
      </div>

      <div className="grid twoEven">
        <div className="card">
          <div className="cardHeader"><div><h2 className="cardTitle">Calls by tier</h2><p className="cardSub">How work is being routed.</p></div></div>
          <div className="barChart">
            {byTier.length === 0 && <div className="empty">No routing data yet.</div>}
            {byTier.map((t:any)=>(
              <div className="barRow" key={String(t.tier)}>
                <div className="barLabel"><span className={pillClass(t.tier)}>{t.tier || "unknown"}</span></div>
                <div className="barTrack"><div className={`barFill ${t.tier==="local"||t.tier==="free"?"green":t.tier==="paid"?"amber":""}`} style={{width:`${(Number(t.calls||0)/maxCalls)*100}%`}}></div></div>
                <div className="barValue">{fmtNum(t.calls)}</div>
              </div>
            ))}
          </div>
        </div>

        <div className="card">
          <div className="cardHeader"><div><h2 className="cardTitle">Activity (24h)</h2><p className="cardSub">Calls per hour.</p></div></div>
          <div className="barChart">
            {hourly.length === 0 && <div className="empty">No recent activity.</div>}
            {hourly.slice(-12).map((h:any)=>(
              <div className="barRow" key={String(h.hour)}>
                <div className="barLabel mono">{String(h.hour).slice(11,16)}</div>
                <div className="barTrack"><div className="barFill" style={{width:`${(Number(h.calls||0)/maxHour)*100}%`}}></div></div>
                <div className="barValue">{fmtNum(h.calls)}</div>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="grid twoEven">
        <div className="card">
          <div className="cardHeader"><div><h2 className="cardTitle">Model performance</h2><p className="cardSub">Success, latency, and volume.</p></div></div>
          <div className="tableWrap">
            <table>
              <thead><tr><th>Model</th><th>Tier</th><th>Calls</th><th>Success</th><th>Avg latency</th><th>Tokens</th></tr></thead>
              <tbody>
                {byModel.length===0 && <tr><td colSpan={6} className="muted">No model data.</td></tr>}
                {byModel.map((m:any, i:number)=>(
                  <tr key={i}>
                    <td className="mono">{m.provider_id}/{m.model_id}</td>
                    <td><span className={pillClass(m.tier)}>{m.tier}</span></td>
                    <td>{fmtNum(m.calls)}</td>
                    <td>{fmtNum(m.successes)}/{fmtNum(m.failures)} fail</td>
                    <td>{fmtDuration(m.avgLatencyMs)}</td>
                    <td>{fmtNum(m.totalTokens)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="card">
          <div className="cardHeader"><div><h2 className="cardTitle">Recent routing decisions</h2><p className="cardSub">Why Helm chose a model.</p></div></div>
          <div className="list">
            {recent.length===0 && <div className="empty">No decisions yet.</div>}
            {recent.slice(0,12).map((d:Decision)=>(
              <div className="listItem" key={d.id}>
                <div className="listTop">
                  <div className="listTitle mono">{d.chosen_provider}/{d.chosen_model}</div>
                  <span className={pillClass(d.chosen_tier)}>{d.chosen_tier}</span>
                </div>
                <div className="listMeta">{d.reason || "—"} · {d.request_kind || "request"} · {fmtNum(d.estimated_input_tokens)} tok · {fmtTime(d.created_at)}</div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function AlertsPage({alerts}: any) {
  const items = (alerts || []).filter((a:AlertRow)=>!a.dismissed_at);
  return (
    <div className="card">
      <div className="cardHeader"><div><h2 className="cardTitle">Alerts</h2><p className="cardSub">Limits, failures, and important events.</p></div></div>
      <div className="list">
        {items.length===0 && <div className="empty">No active alerts.</div>}
        {items.map((a:AlertRow)=>(
          <div className="listItem" key={a.id}>
            <div className="listTop">
              <div className="listTitle">{a.title || a.type || "Alert"}</div>
              <span className={pillClass(a.severity === "critical" ? "failed" : a.severity === "warning" ? "warn" : "ok")}>{a.severity || "info"}</span>
            </div>
            <div className="listMeta">{a.message || "—"}</div>
            <div className="listMeta">{fmtTime(a.created_at)}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

function SettingsPage({health, healthErr}: any) {
  return (
    <div className="grid twoEven">
      <div className="card">
        <div className="cardHeader"><div><h2 className="cardTitle">Runtime</h2><p className="cardSub">Local daemon status.</p></div></div>
        {healthErr && <div className="msg error">{healthErr}</div>}
        <div className="list">
          <div className="listItem"><div className="statLabel">Status</div><div style={{marginTop:8}}><span className={pillClass(health?.status === "ok" ? "completed" : "failed")}>{health?.status || "offline"}</span></div></div>
          <div className="listItem"><div className="statLabel">Version</div><div className="listMeta">{health?.version || "—"}</div></div>
          <div className="listItem"><div className="statLabel">PID</div><div className="listMeta mono">{health?.pid || "—"}</div></div>
          <div className="listItem"><div className="statLabel">Data home</div><div className="listMeta mono">{health?.home || "—"}</div></div>
        </div>
      </div>
      <div className="card">
        <div className="cardHeader"><div><h2 className="cardTitle">About Helm</h2><p className="cardSub">What this app does.</p></div></div>
        <div className="list">
          <div className="listItem"><div className="listTitle">Local-first routing</div><div className="listMeta">Helm tries local models first, then free, then paid only when needed.</div></div>
          <div className="listItem"><div className="listTitle">Agent-driven work</div><div className="listMeta">Use Run to spin up agents per project. Monitor progress in Agents and inspect routing in Metrics.</div></div>
          <div className="listItem"><div className="listTitle">Config</div><div className="listMeta">Advanced routing config lives in environment variables / platform config. A full settings editor can be added next.</div></div>
        </div>
      </div>
    </div>
  );
}
