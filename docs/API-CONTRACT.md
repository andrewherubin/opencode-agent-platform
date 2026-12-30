# Quarterdeck API contract (v0.2)

Base: `http://127.0.0.1:4097`

## Projects
- `GET /api/projects` → `{ items: Project[] }` where `Project = { id, name, path, created_at, updated_at, stats: { total, active, completed, failed }, git?: GitSummary }`
- `POST /api/projects` `{ path, name? }` → `{ project }`
- `GET /api/projects/:id` → `{ project, stats, git: GitInfo, context: ContextInfo, tasks: Task[] }`
  - `GitInfo = { available, branch?, remote?, dirty?, changedFiles?, lastCommit?: { hash, message, date? }, status?, worktrees?: WorktreeEntry[] }`
  - `WorktreeEntry = { path, branch?, detached?, bare?, isMain?, prunable?, taskId?, active? }`
  - `ContextInfo = { agentsMd: boolean, skillsDir: boolean, skills: number, configFiles: string[], hasPackageJson: boolean, hasTests: boolean }`
- `POST /api/projects/:id/scan` → same shape as detail (fresh scan)
- `POST /api/projects/:id/git-sync` -> `{ ok, result: GitHygieneResult, detail }` (safe hygiene: `git fetch --prune --tags`, ff-only local default branch when clean/on-default/not-diverged, delete merged local branches, remove stale worktrees for completed/failed/cancelled tasks (unmerged worktrees with local changes are preserved); never force-reset)
- `POST /api/projects/git-sync` -> `{ ok, items: Array<{ project, result: GitHygieneResult }> }` (sync all registered projects)
- `POST /api/projects/:id/onboard` `{ mode?: "agent" | "local" }` → `{ task }`
  - mode "agent" (default): creates a task run by the orchestrator agent with a structured onboarding prompt
  - mode "local": ports minimal context files (AGENTS.md + skills) immediately, returns `{ task: null, applied: string[] }`
- `DELETE /api/projects/:id` → `{ ok: true }` (tasks in that project remain, with `project_id: null`)

## Tasks and runs
- `projectPath` is optional on task/run endpoints. When omitted (or equal to the internal general workspace), the task is created with `project_id: null`.
- Tasks without a project default to the `general` agent when no `agent` is supplied; the daemon executor runs them in `<platform home>/general`.
- `POST /api/run` `{ projectPath?, prompt, agent?, model? }` → `{ task }`
- `POST /api/tasks` `{ projectPath?, goal, title?, agent?, parentTaskID?, dependsOn?, priority?, scope?, acceptance?, budget?, policy? }` → `{ task }`
- `POST /api/handoff` `{ projectPath?, goal, title?, agent?, budget? }` → `{ task }`
- `GET /api/tasks?projectPath=&status=&rootTaskID=` → `{ items: Task[] }` (`projectPath` filter matches registered projects; omit it to include general tasks).
- `POST /api/tasks/:id/cancel` → `{ task }`
- `POST /api/tasks/:id/followup` `{ prompt }` → `{ task }` (creates a follow-up task that continues the original task's OpenCode session).

## Settings
- `GET /api/settings` → `{ settings: { allowPaid, localModel, lmsContextLength, outputReserve, localFallback, manualModel, retentionDays, warnThreshold, criticalThreshold } }`
- `PUT /api/settings` partial object → `{ settings }`

## Metrics
- `GET /api/metrics/overview` → adds to existing: `daily`, `byProject`, `failuresByKind`, `latency` (avg/p50/p95 if computable), `tierShare`, `byCategory`, `byProvider`, `overview` (totals, successRate, cacheHitRate), `recentCalls`
- `GET /api/metrics/timeseries?days=7` → `{ days: [{ day, calls, tokens, cost, failures }] }`

## Update
- `GET /api/update/check` → `{ currentVersion, latestVersion, updateAvailable, url, publishedAt, assets: [{ name, size, url }] }`
  - Fetches GitHub releases (`HELM_REPO` env, default `andrewherubin/quarterdeck`); never throws (returns `error` field on failure).
  - `currentVersion` comes from the daemon process (`AGENT_PLATFORM_VERSION`, the app's `package.json`, or the build).
- In-place upgrade (desktop): the Electron preload exposes `window.quarterdeck.updater.install()` and
  `onProgress(cb)`. The shell downloads the release `.exe` from the check result, verifies its size, runs it
  with `/S --updated --force-run` (NSIS in-place update), and quits so the installer can relaunch the app.
  Browsers have no desktop bridge and fall back to opening the installer download URL.

## OpenCode-originated tasks
- Tasks created by the OpenCode plugin include `policy.origin = "opencode"`. The daemon executor MUST NOT claim tasks whose `policy.origin === "opencode"`.
- Plugin updates its tasks via `POST /api/tasks/:id/status`.

## Durable logs
- `GET /api/logs?since&until&level&scope&q&limit` → `{ items: LogRecord[], dir, level, retentionDays }`
  - `limit` default 200 (max 2000); items newest-first.
  - `level` is minimum severity (`warn` returns warn + error); omit for all levels.
  - `scope` matches exact or dot-prefixed children (`executor` matches `executor.run`).
  - `LogRecord = { ts, level: debug|info|warn|error, scope, event?, msg, data?, err?: { name?, message, stack?, code? }, pid?, version?, source? }`
- `POST /api/logs` `{ records: LogRecord[] }` (or a single record) → `{ ok: true, count }` — used by plugin forwarding.
- `GET /api/logs/stats` → `{ stats: { dir, level, retentionDays, files: [{ name, size, modifiedAt }], totalBytes } }`
- `GET /api/logs/export?since&until&level&scope&q&limit` → `{ generatedAt, version, home, platform, query, counts: { total, byLevel, byScope }, items }`
  - `download=1` serves the JSON as an attachment (`quarterdeck-logs-<ts>.json`).

## Diagnostics & agent bug fixes
- `POST /api/bugfix` `{ title?, description?, since?, until?, level?, scope?, q?, limit?, projectPath?, agent?, createPR? }`
  → `201 { diagnostic, task }`
  - Creates `<home>/diagnostics/<id>.json` and a `diagnostics` row; creates a claimable task on the
    Quarterdeck repo (agent default `coder`, policy `{ kind: "bugfix", diagnosticsId, createPR, repoPath }`).
  - Errors: `400 repo_not_found` (no checkout configured/found) or `400 not_a_git_repo`.
  - Defaults: last 24h, minimum level `warn`, limit 300, `createPR: true`.
- `GET /api/diagnostics?limit=50` → `{ items: DiagnosticRow[] }` (row + `task_status`, `task_title`, `task_result`)
- `GET /api/diagnostics/:id` → `{ diagnostic }`
- Settings (`GET`/`PUT /api/settings`) additionally include `logLevel`, `logRetentionDays`, `bugfixRepoPath`.
