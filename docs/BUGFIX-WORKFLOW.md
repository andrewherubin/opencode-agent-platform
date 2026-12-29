# Quarterdeck logging & agent bugfix workflow

Quarterdeck emits durable, structured logs across every surface so problems can be debugged
after the fact, and it can turn those logs into an agent task that fixes the bug and opens a PR on
the repository.

## 1. Durable logs

All logs are append-only JSON Lines (one JSON object per line). Records are redacted for common
secret shapes (bearer tokens, api keys, passwords) and bounded in size so logging cannot break the
app or grow unbounded.

Record shape (`LogRecord` in `src/core/logger.ts`):

```json
{
  "ts": 1767000000000,
  "level": "error",
  "scope": "executor",
  "event": "task.failed",
  "msg": "Task execution threw an error",
  "data": { "taskID": "…", "sessionID": "…" },
  "err": { "name": "Error", "message": "boom", "stack": "…" },
  "pid": 12345,
  "version": "0.4.0",
  "source": "daemon"
}
```

### Where logs are stored

| Surface | Location | Notes |
|---|---|---|
| Daemon, executor, API, runner, bugfix | `<home>/logs/quarterdeck-YYYY-MM-DD.jsonl` (+ `.1`, `.2` size parts) | Daily files, UTC date, 10 MiB rotation, 30-day default retention. `<home>` is `AGENT_PLATFORM_HOME` or the OS app-data home. |
| OpenCode plugin | `SMART_ROUTER_LOG_FILE` (default `<OPENCODE_CONFIG_DIR>/smart-router.log`) | JSONL, rotated to `<file>.1` at `SMART_ROUTER_MAX_LOG_BYTES`. Forwarded best-effort to the daemon's `/api/logs` so connected plugin logs appear in the daemon log store too. |
| Desktop shell (Electron) | `<home>/logs/desktop.jsonl` | JSONL, rotated to `.1` at 5 MiB. Captures lifecycle, daemon spawn/exit, child output, window load/render failures, uncaught errors. |
| Diagnostic bundles | `<home>/diagnostics/<id>.json` | Created by the bugfix workflow: filtered logs + summary + failed tasks + open alerts. |

### Configuration

| Setting / env | Default | Purpose |
|---|---|---|
| `logLevel` / `QUARTERDECK_LOG_LEVEL` | `info` | Minimum daemon log level (`debug`, `info`, `warn`, `error`). |
| `logRetentionDays` / `QUARTERDECK_LOG_RETENTION_DAYS` | `30` | Delete daemon log files older than this. |
| `bugfixRepoPath` / `QUARTERDECK_REPO_PATH` | auto-detect | Quarterdeck checkout used for agent bugfix PRs (falls back to cwd when `package.json` name is `quarterdeck`). |
| `SMART_ROUTER_LOG_FILE` | config dir | Plugin JSONL log file. |
| `SMART_ROUTER_MAX_LOG_BYTES` | `2000000` | Plugin log rotation threshold. |
| `SMART_ROUTER_DEBUG` / plugin `debug` | `false` | Plugin `debug` level logging. |

### Reading logs

- **API** (see `docs/API-CONTRACT.md`):
  - `GET /api/logs?since=&until=&level=&scope=&q=&limit=`
  - `GET /api/logs/export?…&download=1`
  - `GET /api/logs/stats`
  - `POST /api/logs` (plugin forwarding ingestion)
- **CLI**:
  - `agentos logs --level warn --since 24h --scope executor --q failed`
  - `agentos logs export --since 7d --out logs.json`
- **Dashboard**: Logs page filters, record details (data/stack), and Export JSON.

Level filtering is minimum-severity semantics (`--level warn` returns `warn` and `error`).
Scope filtering matches a scope or its dot-separated children (`executor` matches `executor.run`).

## 2. Agent-driven bug fixes that become PRs

`POST /api/bugfix` (CLI: `agentos bugfix`, UI: Logs page "Fix with agent"):

1. Collects matching log records (default window: last 24h, minimum level `warn`, `limit` 300) plus
   recent failed tasks and open alerts.
2. Writes a durable diagnostic bundle to `<home>/diagnostics/<id>.json` and stores a row in the
   `diagnostics` table (migration v2) with the query, summary, bundle path, and created task id.
3. Creates a queued platform task on the Quarterdeck repo checkout (so the daemon or plugin
   executor can claim it; policy kind `bugfix`, never `origin: "opencode"`). The prompt includes the
   diagnostic id, bundle path, inline excerpt, and explicit instructions:
   - find root cause with file:line evidence, reproduce with a failing test, smallest fix;
   - run `npm run typecheck`, `npm test`, and `npm run ui:build` if the UI changed;
   - create branch `fix/qd-<id8>`, commit only changed files, push, and open a PR with
     `gh pr create` (PR body includes diagnostic id, root cause, fix, tests);
   - if `gh` is unavailable/unauthenticated, write `<bundleDir>/PR-<id8>.md` and report the branch.

With `createPR: false` the prompt instead asks for a local fix and verification only.

### Example

```sh
agentos bugfix "Tasks fail right after spawn with no visible error" --since 24h --level warn --wait
```

Request body fields: `title`, `description`, `since`, `until`, `level`, `scope`, `q`, `limit`,
`projectPath`, `agent` (default `coder`), `createPR` (default `true`).

`GET /api/diagnostics` lists recent diagnostics with their task status; clicking one in the Logs
page opens the agent task in the Agents view.
