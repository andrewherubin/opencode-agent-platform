# Helm API contract (v0.2)

Base: `http://127.0.0.1:4097`

## Projects
- `GET /api/projects` → `{ items: Project[] }` where `Project = { id, name, path, created_at, updated_at, stats: { total, active, completed, failed }, git?: GitSummary }`
- `POST /api/projects` `{ path, name? }` → `{ project }`
- `GET /api/projects/:id` → `{ project, stats, git: GitInfo, context: ContextInfo, tasks: Task[] }`
  - `GitInfo = { available, branch?, remote?, dirty?, changedFiles?, lastCommit?: { hash, message, date? }, status?: string }`
  - `ContextInfo = { agentsMd: boolean, skillsDir: boolean, skills: number, configFiles: string[], hasPackageJson: boolean, hasTests: boolean }`
- `POST /api/projects/:id/scan` → same shape as detail (fresh scan)
- `POST /api/projects/:id/onboard` `{ mode?: "agent" | "local" }` → `{ task }`
  - mode "agent" (default): creates a task run by the orchestrator agent with a structured onboarding prompt
  - mode "local": ports minimal context files (AGENTS.md + skills) immediately, returns `{ task: null, applied: string[] }`
- `DELETE /api/projects/:id` → `{ ok: true }`

## Settings
- `GET /api/settings` → `{ settings: { allowPaid, localModel, lmsContextLength, outputReserve, localFallback, manualModel, retentionDays, warnThreshold, criticalThreshold } }`
- `PUT /api/settings` partial object → `{ settings }`

## Metrics
- `GET /api/metrics/overview` → adds to existing: `daily`, `byProject`, `failuresByKind`, `latency` (avg/p50/p95 if computable), `tierShare`
- `GET /api/metrics/timeseries?days=7` → `{ days: [{ day, calls, tokens, cost, failures }] }`

## Update
- `GET /api/update/check` → `{ currentVersion, latestVersion, updateAvailable, url, publishedAt, assets: [{ name, size, url }] }`
  - Fetches GitHub releases (`HELM_REPO` env, default `andrewherubin/opencode-agent-platform`); never throws (returns `error` field on failure).

## OpenCode-originated tasks
- Tasks created by the OpenCode plugin include `policy.origin = "opencode"`. The daemon executor MUST NOT claim tasks whose `policy.origin === "opencode"`.
- Plugin updates its tasks via `POST /api/tasks/:id/status`.
