# quarterdeck - Design Document (Rev 2)

A self-hosted agent platform built on top of OpenCode V2: hand work off to agents that can
spin up their own sub-agents, route every request (yours and theirs) across local -> free ->
subscription -> paid tiers, track tokens/costs/limits, persist everything, and show all of it
in a live dashboard.

This revision folds in the review answers:

| Topic | Decision |
|-------|----------|
| Repo | New repo: `quarterdeck` (separate from `opencode-smart-router`) |
| Persistence | SQLite (WAL) owned by a local daemon; plugin talks to it over loopback HTTP |
| Local model | Configurable, always tier 0, single instance coordinated by a lease; when busy, **offload to the next tier instead of queueing** |
| Git authority | Technical enforcement + contract: sub-agents are denied git-mutating tools; parent owns git; commits require explicit user sign-off |
| Context / rejection | Route on the **actual assembled request**, not just prompt text. Prefer compaction over rejection. Reject only when no eligible model can physically serve the request |
| Monitoring | Local web dashboard + desktop notifications (+ optional webhooks) |

---

## 1. Core Principles

1. **Task-aware, cost-aware.** Local LLM usage is opt-in and off by default, so only OpenCode
   providers are used until local LLM is enabled in settings. When enabled, local is tier 0 and
   wins for quick/lightweight tasks whenever it can actually serve the request. Real work
   (coding, reasoning, exploration, writing) prefers cloud free -> subscription models, with
   local as a fallback before metered paid. Paid models are allowed by default (can be disabled).
2. **Never compromise.** The router only picks models that satisfy every hard constraint: context
   window (including output reserve), required modalities, tools, policy, and health. If nothing
   qualifies, it rejects the request with a clear explanation instead of silently degrading.
3. **Reject only when work is impossible.** Small local windows do not cause rejection; they just
   move the request to a bigger model. History that is too large is compacted first. Rejection is
   reserved for "no eligible model can serve this even after compaction" (or an explicit
   local-only policy that cannot be satisfied).
4. **Slim context, skills on demand.** Agents carry a minimal system prompt and a small tool set.
   Detailed knowledge lives in skills that are loaded only when needed. This is what makes an
   8K local model useful for "hi" and quick tasks.
5. **Measure the real request.** Routing uses the full assembled request (system + tools +
   messages + attachments), because tool schemas and system prompts dominate token counts in
   OpenCode.
6. **One source of truth.** The daemon owns SQLite: usage, costs, cooldowns, issues, leases,
   tasks, decisions. Every OpenCode process and the CLI/UI share it.
7. **Failures are learned once.** Failed models/providers produce durable, scoped issues and
   cooldowns. The same failure is not repeatedly paid for.
8. **Observable and explainable.** Every routing decision records the chosen model, the reason,
   and why the alternatives were rejected. UI and logs tell the same story.

---

## 2. Architecture

```
+----------------------------------------------------------------------+
|                        OpenCode V2 (one or more processes)           |
|                                                                      |
|  +-----------------------------+      +----------------------------+ |
|  |  quarterdeck plugin       |      |  existing OpenCode         | |
|  |  - request router hooks      |      |  providers / models /      | |
|  |  - local model manager       |      |  inference / tools /       | |
|  |  - usage + event capture     |      |  sessions / compaction     | |
|  |  - task executor + tools     |      |                            | |
|  +--------------+--------------+      +----------------------------+ |
+-----------------|----------------------------------------------------+
                  | loopback HTTP + SSE (token auth)
                  v
+----------------------------------------------------------------------+
|  agent-platformd (local daemon, Node 24)                              |
|                                                                      |
|  +----------------+  +----------------+  +-------------------------+ |
|  | Orchestration  |  | Usage Manager  |  | Routing Services        | |
|  | Scheduler      |  | costs, limits, |  | cooldowns, issues,      | |
|  | task DAG,      |  | budgets,       |  | local leases, model     | |
|  | handoff queue  |  | alerts         |  | health cache            | |
|  +--------+-------+  +--------+-------+  +------------+------------+ |
|           |                   |                       |              |
|  +--------v-------------------v-----------------------v-----------+  |
|  |                    SQLite (WAL) + migrations                   |  |
|  +----------------------------------------------------------------+  |
|                                                                      |
|  +----------------------+   +----------------------+                 |
|  | Dashboard SPA + SSE  |   | Notifications        |                 |
|  | 127.0.0.1:4097       |   | toast, webhook       |                 |
|  +----------------------+   +----------------------+                 |
+----------------------------------------------------------------------+
                  ^
                  | HTTP API
        +---------+----------+
        | agentos CLI        |
        +--------------------+
```

### Why a separate local daemon?

- **Runtime safety for SQLite.** OpenCode is a bundled runtime; the daemon runs on Node 24 and
  uses built-in `node:sqlite`. No native-module surprises inside OpenCode.
- **One source of truth across processes.** Desktop + CLI runs can load the plugin multiple
  times. Cooldowns, local leases, usage and tasks live in one database.
- **UI and CLI work independently.** The dashboard stays up while OpenCode restarts, and the CLI
  can inspect usage/tasks without starting OpenCode.
- **Orchestration outlives a single request.** Queued tasks, dependency unlocks, alerts, and
  notifications run in the daemon.
- **Thin plugin.** The plugin still does the latency-sensitive work (routing decision in the
  request path, local model lease calls, hooks), but delegates persistence and policy state.

The plugin and CLI auto-start the daemon if it is not running (single-instance lock, background
process). It can also be registered to start at login (`agentos service install`). Bind is
loopback only (`127.0.0.1`), with a per-install bearer token stored in the platform home dir.

### Process boundaries

| Component | Owns | Does not do |
|-----------|------|-------------|
| OpenCode | model inventory, provider calls, inference, tool execution, sessions, compaction | persistence, orchestration queue, dashboard |
| `quarterdeck plugin` | in-request routing, local model lifecycle, event capture, task execution bridge, platform tools, agent profiles | SQLite, scheduling across tasks, UI |
| `agent-platformd` | SQLite, usage/cost rollups, limits polling, budgets/alerts, cooldown/issue state, local leases, task DAG + scheduler, notifications, dashboard hosting | inference, file edits |
| `agentos` CLI | task handoff, usage queries, limits, task inspection, approvals, daemon control, opening UI | direct provider access |

---

## 3. Smart Router (v2)

The router keeps the good parts of `opencode-smart-router` (inventory normalization, tiering,
task classification, failure classification, cooldowns, LM Studio lifecycle) and changes how
requests are routed.

### 3.1 Tier order

```
Tier 0  LOCAL          local model(s) via LM Studio/Ollama (single instance; lease-coordinated)
Tier 1  FREE           explicit zero-cost models (opencode, OpenRouter :free, custom zero-cost)
Tier 2  SUBSCRIPTION   opencode-go allowance-covered models
Tier 3  PAID           metered pay-as-you-go models (allowed by default; opt-out allowed)
```

Tier order only applies to **feasible** candidates. A model that cannot hold the request, lacks a
required modality, lacks tools, is cooling, is quarantined by an open issue, is blocked by policy
or budget, or (for local) cannot get the lease is not feasible and never wins. For non-quick task
kinds, tier 0 local only acts as a fallback after free and subscription candidates (and before
paid), so a small local model does not capture every request merely because it fits the context
window.

Within a tier: non-cooling before cooling; then task-specific quality score; then price.
For demanding (non-quick) task kinds, free and subscription candidates rank side by side on their
quality score rather than in a hard tier order, so a capable subscription model can beat a weak
free model that would otherwise receive a task it cannot handle (and a strong free model still
beats a weak subscription one). Free models are still preferred over paid within the target tier
and across tiers as above.

Paid default: `allowPaid: true` (matching the updated smart-router). Users can disable paid per
project, per task, or globally. Note: even with paid enabled, a paid model is used only when no
local/free/subscription candidate is feasible.

**Manual model selection is supported.** A user or task can pin a model (per session, per task,
or globally via policy). A pinned model takes precedence over automatic tier routing but still
must pass hard feasibility checks (context fit, modalities, tools, availability, budget); if it
cannot serve the request, the router rejects with a clear message rather than silently
substituting. Manual selection is recorded in the decision log (`reason=manual-pin`) so it is
auditable. This is exposed in the UI model picker, in `agentos task --model`, and in
`agentos session pin`.

### 3.2 Route on the assembled request

Primary interception is the OpenCode `session.context` hook, which receives the full request
before it is sent: `sessionID`, `agent`, `model`, `system`, `messages`, `tools`, `options`.
The router can override `model` for this request without changing the session's selected model
(per-request routing). If a particular model change requires a session-level switch, the plugin
falls back to `switchModel` for that request.

Per request, the plugin:

1. **Classify.** Latest user intent -> `coding | reasoning | writing | quick | explore | vision |
   general`. Request kind overrides: `title` -> `quick`; `compaction` -> long-context summarize;
   `generate` -> its own classification. Subagent requests include the child agent role. Title
   model calls are short-circuited entirely by a `session.title` hook that derives the title from
   the first user message.
2. **Prune accumulated history.** Before estimating, `pruneRequestContext` trims old tool-result
   payloads when the assembled request exceeds `contextBudgetTokens` (default 100 000), so a long
   agent loop does not re-send unbounded history every step; OpenCode still handles full heuristics
   compaction when a model's window is actually exceeded.
3. **Estimate real input tokens.** System parts + messages (text, tool calls/results,
   attachments) + tool JSON schemas + per-message framing overhead. Calibrated conservative
   estimator (chars/token with content-type adjustment) plus configurable safety margin.
   Attachments contribute modality requirements and token estimates (images: per-image budget).
4. **Reserve output.** `required = estimatedInput + outputReserve` (output reserve from request
   options/config, default e.g. 1024 for local, 4096 cloud). A model fits only if
   `required <= contextWindow * fitFactor` (local factor stricter, e.g. 0.90).
5. **Build feasible set.** Filter inventory by:
   - context fit (above)
   - required input modalities (image/pdf/audio/video) and text output
   - tools available
   - agent/task/project policy (tier permissions, local-only, allowed providers, budgets)
   - not on active cooldown, not quarantined by an open issue, not excluded for this request
6. **Try tier order.** Pick top feasible candidate by tier then score.
7. **Reuse-friendly stickiness.** When a session repeats a task kind it has already routed, the
   router reuses the model it chose for that kind while it remains feasible (not cooling, not
   excluded after a failure, still context/modality fit), so a multi-step chat or agent loop keeps
   one model per kind and preserves provider prompt-cache locality instead of re-ranking on every
   request. A genuinely different task kind still re-selects a model that fits it. A locked
   subscription/paid model is released once a non-cooled free candidate outranks it, so a paid
   fallback does not outlive a recovered free tier.
8. **Local lease gate.** If the pick is local: request a lease from the daemon
   (`POST /api/local/lease` with request ID + session). Granted -> ensure local model loaded at
   configured context -> route. Busy or local start failure -> local is infeasible for this
   request; log `local-busy` and pick the next feasible non-local candidate (offload). Never queue
   behind the local model by default.
9. **No feasible candidate:**
   - If context is oversize only because of conversation history and compaction can help, route
     the compaction step to the best long-context model, then re-evaluate the request.
   - Otherwise **reject**: throw a structured routing rejection before any provider call. The
     message names the reason code and the numbers (e.g. required tokens vs. largest available
     window; missing modality; all candidates cooling with earliest reset). The daemon records
     `routing.rejected`, raises an alert and a desktop notification, and the rejection is visible
     in OpenCode and the dashboard.

### 3.3 Local model: configurable, tier 0, single instance

```
local:
  enabled: false                # opt-in via settings/UI toggle
  providerID: lmstudio          # or ollama / other local provider
  model: nvidia/nemotron-3-nano-4b   # configurable; Q4_K_M (4-bit), ~2.8 GB weights, ~3.9 GB at 8K context
  baseURL: http://127.0.0.1:1234/v1
  contextLength: 8192                 # passed to lms load; router uses min(inventory, this) (Nemotron supports up to 256K)
  gpu: max
  ttlSeconds: 600
  slots: 1                      # single instance
  onBusy: offload               # offload (default) | wait
  maxWaitMs: 0                  # only used when onBusy=wait
```

- Larger local models / larger context windows are pure configuration; the router adapts from
  model metadata and `contextLength`.
- **Lease coordination:** one slot per local endpoint/model. Leases are per model call, not per
  session. The daemon stores holder (`sessionID`, `requestID`, `agent`, task), `acquiredAt`,
  `expiresAt`; the plugin renews while the call is in flight and releases on completion, error,
  or session idle. Stale leases expire (default TTL 120 s; configurable). Works across multiple
  OpenCode processes.
- **Offload over queue:** busy local -> next feasible tier immediately. A step of a local agent
  loop can offload to cloud while local is busy and come back to local on a later step.
- **Local-only policies:** projects/tasks can set `localOnly` (privacy/cost). A local-only request
  never goes to cloud: if the local model is busy it waits up to `maxWaitMs` (if `onBusy=wait`) or
  rejects with "local model busy" / "request exceeds local context window". This is opt-in; the
  default is not local-only.
- **LM Studio lifecycle** retained from smart-router: probe, start server if needed, unload other
  LLM instances, load the explicit model at configured context, use `lms ps` for residency, idle
  TTL. Local failures create provider-scoped issues/cooldowns and fall through to the next tier.

### 3.4 Failure handling, retries, durable issues

- Failure sources: `retry` hook error objects, non-2xx `http.response` status + headers (body not
  read for HTTP hook), policy-refusal / content-filter classifications, and local start failures.
- Failure classification stays shared with smart-router: rate limit, quota, payment, auth,
  outage, unavailable (including training-data policy refusals), with retry-after/reset parsing
  and scoped cooldown keys (model, provider, shared `openrouter:free`, `opencode:free`).
- **Cooldowns** are stored in SQLite by the daemon and shared by all plugin processes. On a
  switchable failure the plugin reports it, excludes that candidate for the request, re-routes to
  the next feasible candidate (never re-trying the failed one), and replaces OpenCode's backoff
  with a fast retry delay.
- **Durable issue registry** (new, generalized from the smart-router work):
  - Every failure/incident gets a stable fingerprint: `provider`, `model`, `kind`
    (`rate_limit`, `quota`, `payment`, `auth`, `outage`, `unavailable`, `policy_refusal`,
    `content_filter`, `context_overflow`, `local_start`, `timeout`, `other`), optional task class.
  - Repeated identical reports within a dedup window extend `until` (never shorten) and do not
    inflate hit counts; `firstSeen`, `lastSeen`, `hits`, `reason`, `status` persist across restarts.
  - Issues drive routing avoidance (cooldown/quarantine), UI visibility, and recovery: after
    expiry, a successful real request marks the issue resolved. Failed recovery probes increment
    hits and re-quarantine with backoff.
  - Adaptive `model_task_stats` learns from outcomes: per model/task-class success rate, failures,
    average latency, retries; routing scores can penalize poor performers for a task class. This
    is how "failures are only encountered once".
- **No silent compromise:** if all remaining candidates are cooling or quarantined, either use a
  permitted fallback candidate if one exists (marked `cooled=true` and explained), or reject with
  the earliest recovery time. Never pick a model that fails a hard constraint.

### 3.5 Subagents and routing contexts

Routing uses an explicit **request origin** so root work and leaf work behave differently:

| Origin | Typical source | Can delegate? | Routing preference |
|--------|----------------|---------------|--------------------|
| `user` | direct user prompt in a primary session | yes (when agent profile allows) | prefer delegation-capable model/agent for orchestrator workflows; normal tier order |
| `orchestrator` | root task / orchestrator session | yes | prefer models with reliable tool use for planning/delegation; normal tier order |
| `subagent` | child task / child session | **no by default** | prefer best model for the leaf task; no delegation capability required |
| `system` | title/compaction/generate/internal | no | request-kind-specific (fast/long-context) |

Rules:

- **No sub-subagents by default.** Child sessions receive `spawnDepthRemaining=0` unless a task
  explicitly opts in. The `subagent` / `platform_delegate` / `platform_wait` tools are denied for
  leaf roles (`explorer`, `reviewer`, default `coder` subagent). This prevents runaway trees and
  avoids asking small/free models to orchestrate.
- **Separate routing protocols.** User/orchestrator requests may prefer a model that is known to
  handle tool-driven delegation reliably (learned from `model_task_stats`: delegation success,
  tool-call success). Subagent requests are routed purely on task fit (context, modality, tools
  needed for the leaf task, cost/tier) and never boosted for delegation ability.
- **Free/local models can still be orchestrators only when capable.** Capability is observed, not
  assumed: if a model repeatedly fails to spawn/drive subagents correctly, it gets a delegation
  penalty for `orchestrator` requests but remains eligible for normal leaf tasks.
- Every child session request still goes through the same `session.context` router (per real
  payload). The `subagent` tool `execute.before` hook captures delegation intent (agent, task
  text, owned scope, task ID) before first step.
- Subagents share the single local slot via lease. One gets local; concurrent siblings offload to
  free/subscription/paid instead of waiting.
- Agent-level policy can set `allowLocal`, tier ceilings, `localOnly`, or `canDelegate`
  (default: only orchestrator/root can delegate).

---

## 4. Slim Context, Skills, and Agent Profiles

The old plugin only estimated the prompt text. In OpenCode, a "hi" request also carries the system
prompt, AGENTS.md instructions, tool schemas, skill descriptions, and history. With a full coding
agent this easily exceeds 8K before the user types anything. The platform fixes this in four ways:

### 4.1 Measure the real request

The router's token estimate uses the actual `system`, `messages`, and `tools` in the request
context, including JSON schema overhead. The decision record stores estimated input tokens,
output reserve, model context window, and utilization so the UI can show exactly why local did or
did not fit.

### 4.2 Platform agent profiles (slim by design)

Defined by the plugin via OpenCode agent transforms (and exportable as normal OpenCode agent
files):

| Agent | Mode | Role | Tools | Can delegate | Notes |
|-------|------|------|-------|--------------|-------|
| `orchestrator` | primary | Plans, delegates, reviews, integrates, signs off | platform delegate/wait/finish, read-only repo tools, test shell | yes | Slim prompt; no static docs; uses skills |
| `coder` | primary/subagent | Implements in owned scope | read/edit/write/glob/grep + test shell | no (leaf default) | Uses `coder` skill when needed |
| `explorer` | subagent | Read-only research | read/glob/grep/list | no | Returns concise findings |
| `reviewer` | subagent | Reviews diffs, runs tests | read-only + test shell | no | Uses review skill |
| `quick` | primary | Greetings, quick Q&A, summaries, titles | none or read-only | no | Local-friendly; tiny prompt; ideal for local 8K |

Tool schemas are a large hidden token cost; restricting each role's tool allowlist is as
important as shortening prompts. The default `quick` profile (no tools, tiny system prompt) makes
"hi" fit comfortably in an 8K local window. Larger local models can take on more via config.

### 4.3 Slim AGENTS.md + skills on demand

- Global and project `AGENTS.md` become short: purpose, non-negotiable rules, and a skills index.
  Everything detailed moves into skills (`.opencode/skills/<name>/SKILL.md` or user-level skills).
- Skills use OpenCode's native progressive disclosure: only name + description sit in the prompt;
  the body loads when the skill is activated. Platform skills include `orchestration`,
  `delegation-contract`, `git-coordination`, `review-changes`, `test-patterns`, `codebase-map`,
  `api-docs`, etc. General knowledge (how to run tests, repo map, conventions) stays out of
  always-loaded context.
- The platform tracks skill activations (`session.skill.activated`) and their token impact in
  usage metrics. A project can opt into local-only context rules so heavy tools/skills are not
  offered to local agents.

### 4.4 Compaction-aware routing, not arbitrary budget rejection

- Routing checks fit per request; when a session's context grows past the local window, that
  request simply routes to a larger model. Later small requests can route back to local.
- If the payload is too large for every eligible model, history compaction is attempted first:
  the compaction request is routed to a model that fits the history (OpenCode does the
  compacting). Only if the request still cannot fit (e.g. one huge message/tool output) does the
  router reject, with exact numbers.
- No "85% budget -> reject" rule. Utilization is surfaced (warnings in UI/logs); work is not
  rejected just because context is getting full.

---

## 5. Usage Manager

### 5.1 What is captured

Per model call / step (the atomic unit): request ID, session ID, task ID, root task ID, agent,
project, request kind, provider, model, tier (`local|free|subscription|paid`), decision ID,
input tokens, output tokens, reasoning tokens, cached input (read + write), provider-reported
cost, list-price estimated cost, latency, finish reason, status, error kind. Auxiliary calls
(title, compaction, generate) are recorded from `session.usage.recorded`; primary step usage from
step/usage events and session records. Idempotency keys prevent double counting on retries.

Derived metrics:

- Token totals and breakdown (input, output, reasoning, cached) by project, task, agent, session,
  provider, model, tier, request kind, and time window.
- Free vs paid usage: local/free tokens and $0 cost; subscription metered value (list price) vs
  actual cash (0); pay-as-you-go actual spend. Budgets default to cash spend, with optional
  "metered value" caps.
- Cost: reported cost preferred, independent estimate always computed; both stored.
- Per-task and per-agent expenditure: roll-ups over the task tree (root includes descendants).
- Failed requests and retries: counts/rates by model, provider, agent, error kind; cooldown hits.
- Routing: decisions, chosen tier, rejection reasons, fallback count, local lease granted/busy,
  context utilization per call.
- Limits and alerts: current usage vs limits and history of alerts.

### 5.2 Limits monitoring

Sources:

1. **OpenCode usage limits API** (Go allowance rolling/weekly/monthly percent, `limited`,
   `resetsAt`; workspace budgets: limit, spent, scope, resets). Polled by the plugin/daemon every
   60 s and on demand.
2. **Provider HTTP headers** observed on responses (`x-ratelimit-remaining`, reset headers, etc.)
   to track rate-limit windows and approaching exhaustion where providers expose them.
3. **Observed failures** (429/quota resets) update the corresponding window's state.
4. **User budgets**: monthly pay-as-you-go spend, per-project/task/agent caps, daily token caps.

Alert thresholds are configurable (defaults: warning at 80%, critical at 95% or when limited).
Alerts are informational by default; budgets can be set to `enforce: block` to remove a tier or
model from routing. Blocking a budget never forces a worse substitution: if no feasible model
remains, the request is rejected and reported.

### 5.3 Alerts and notifications

Alert types: `limit_approaching`, `limit_exceeded`, `budget_exceeded`, `all_models_cooling`,
`no_eligible_model` (routing rejection), `local_unavailable`, `local_only_blocked`, `task_failed`,
`task_completed`, `daemon_unavailable`.

Delivery: dashboard alert center + live toasts, desktop notifications on Windows (toast via
PowerShell WinRT, with a notifier fallback), optional webhook (ntfy/Discord/Slack/custom).
Deduplicate repeated alerts (e.g. once per limit window/threshold) and mark read/dismissed in UI.

---

## 6. Orchestration Engine

### 6.1 Model

- **Project** = an OpenCode workspace/location (directory).
- **Task** = a unit of work with goal, status, parent/root links, assigned agent, scope, acceptance
  criteria, budget, policy, result summary. Statuses: `queued`, `ready`, `running`, `waiting`
  (children), `blocked`, `review`, `done`, `failed`, `cancelled`.
- **Task DAG** = tasks + `depends_on` edges. A root task with its descendants is a workflow run.
- **Session** = OpenCode session linked to a task and agent. A running task has one or more
  sessions; children are sessions with `parentID` set to the parent session.
- **Handoff** = user hands off work via chat (orchestrator), CLI (`agentos task`), or dashboard.
  Handoff creates a queued root task for a project; the project's online plugin executor claims it
  and starts the orchestrator session.

### 6.2 Agent hierarchy and tools

Agents can spin up agents as needed, within configured limits (defaults: max depth 3, max
parallel child tasks per root 3, configurable per task/project):

- `platform_delegate(task specs[])` — create child tasks (goal, agent, scope/owned files,
  forbidden areas, acceptance criteria, dependencies, budget). Returns task IDs immediately.
- `platform_wait(task IDs[])` — wait for child tasks; returns status + concise results (files
  changed, tests run, risks, summary). Progress is streamed to the UI.
- `platform_update(task ID, status/notes)` — report progress, unblock, fail, or add child tasks
  dynamically.
- `platform_finish(task ID, summary, outcome)` — complete a task with structured result.
- `platform_request_signoff(task ID)` / `platform_approve` — request/receive user approval for
  git writes or high-impact actions.

These tools are only available to roles that have them (orchestrator, optionally coder for
leaf work). The built-in OpenCode `subagent` tool remains usable and is still routed/attributed:
the plugin observes `subagent` calls and records the child task/session automatically. Managed
delegation is preferred for dependency-aware, parallel, resumable work.

### 6.3 Execution flow

```
CLI/UI/chat handoff
  -> daemon: create root task (queued) in SQLite
  -> plugin TaskExecutor for that project claims it
  -> create OpenCode session with orchestrator agent (slim prompt = task goal/acceptance/scope)
  -> router picks model per request (local -> free -> subscription -> paid, feasibility first)
  -> orchestrator plans and calls platform_delegate(...)
  -> daemon stores child tasks + edges; scheduler marks ready tasks (deps satisfied)
  -> plugin TaskExecutor starts child sessions (parentID set), respecting concurrency/depth
  -> child requests route through the same router; usage attributed to child + root task
  -> children finish -> daemon marks done, unlocks dependents, wakes platform_wait
  -> orchestrator reviews results, integrates, runs tests, may spawn follow-ups
  -> orchestrator calls platform_finish -> root task done/failed; user notified
```

- If no OpenCode instance is online for a project, queued tasks wait and the UI/notification says
  so. The executor picks them up when the project opens.
- Each child session starts with only its task prompt (goal, scope, acceptance, output format),
  not the parent's history. It loads skills on demand. That keeps subagent prompts small and lets
  local models serve local-sized child tasks.
- Results are stored on task records; full transcripts remain in OpenCode and are linked by
  session ID.
- Cancellation interrupts active sessions via the plugin and marks unfinished descendants
  cancelled. Failed children do not silently disappear: parent sees failure + issue/alert.

### 6.4 Delegation contract

Each delegated task carries: goal, expected output format, owned files/area, forbidden areas,
constraints, validation commands, budget (tokens/$/time), and acceptance criteria. The
orchestrator is responsible for disjoint ownership or separate worktrees, baseline capture, and
integration. The daemon enforces concurrency/depth/budget limits and records everything.

### 6.5 Git and sign-off enforcement (defense in depth)

1. **Contract:** system prompts/skills tell agents the parent owns git; subagents never run
   git-mutating commands unless explicitly instructed.
2. **Technical denial:** subagent roles (`coder`, `explorer`, `reviewer`, any child task) are
   denied git-mutating commands (`git commit`, `git push`, `git rebase`, `git merge`,
   `git cherry-pick`, `git reset`, `git stash`, branch create/switch/delete, etc.) through agent
   permissions and the plugin's `tool.execute.before` / permission hooks. Read-only git is
   allowed. Only the orchestrator session on a root task may run git reads and test commands.
3. **Sign-off gate:** git writes (commit/push) by the orchestrator are denied unless the task has
   `allowGitWrite` approved by the user. `platform_request_signoff` pauses; user approves in
   dashboard/CLI (`agentos approve <task>`), which unlocks git writes for that task and records
   the approval. The platform never commits/pushes on its own; user approval is explicit and
   auditable.
4. Parent/orchestrator reviews diffs and runs tests before requesting sign-off.

---

## 7. Provider Adapters

OpenCode remains the inference gateway and inventory source. The platform adapter layer:

- **Inventory adapter:** reads `ctx.model.list()` / `ctx.provider.list()` (refreshed on changes),
  normalizes into platform candidates: key, provider, id, name, context limit, output limit,
  input/output modalities, tools, pricing incl. cache read/write, tier (`local`, `free`,
  `subscription`, `paid`), provider metadata, local flag. Keeps smart-router rules: local by
  provider identity; OpenRouter meta-routers are paid/unsafe, only explicit `:free` is free;
  disabled/deprecated/non-chat/no-tool models are excluded.
- **Subscription adapter:** `opencode-go` is subscription tier; quota/rate windows come from
  usage limits API and observed failures/headers.
- **Limits adapter:** wraps OpenCode usage-limits API; polls and feeds the limits table/alerts.
- **Local adapter:** LM Studio lifecycle + optional other local endpoints; configurable; lease-
  governed single slot.
- **Usage adapter:** normalizes OpenCode token/cost records across providers into one call
  schema; missing fields estimated/flagged.
- No direct provider HTTP calls in the platform. If OpenCode becomes unavailable, routing has
  nothing to route and reports that.

---

## 8. Persistence (SQLite)

Location: `%LOCALAPPDATA%\quarterdeck\platform.db` on Windows (or
`~/.local/share/quarterdeck` elsewhere), override `AGENT_PLATFORM_HOME`. WAL mode,
foreign keys, busy timeout, versioned migrations.

| Table | Purpose |
|-------|---------|
| `projects` | id, name, path, settings, created_at |
| `tasks` | id, project_id, parent_task_id, root_task_id, title, goal, status, agent, priority, scope_json, acceptance_json, budget, policy_json, result_json, timestamps |
| `task_dependencies` | task_id, depends_on_task_id |
| `sessions` | OpenCode session id, task_id, agent, parent_session_id, model, status, timestamps |
| `model_calls` | per-call usage/cost/tokens/latency/error, model, provider, tier, request kind, timestamps, decision_id |
| `decisions` | routing decisions: chosen model/tier, reason, candidates rejected with reasons, context estimate/window/utilization, lease result, timestamps |
| `failures` | failed requests/retries: model, provider, kind, status, reason, cooldown_until, retry info |
| `cooldowns` | keys, scope, reason, hits, started/until/lastHit (shared router state) |
| `issues` | durable issue registry: key, scope, kind, model, task_class, reason, first/last seen, hits, until, status, resolution |
| `model_task_stats` | adaptive success/failure/latency aggregates per model + task class + time bucket |
| `local_leases` | slot, holder session/request/agent, acquired_at, renewed_at, expires_at |
| `usage_daily` | rollup per day/project/task/agent/provider/model/tier for fast charts |
| `usage_limits` | source, provider, window, percent, limited, resets_at, raw_json, fetched_at |
| `budgets` | scope (global/project/task/agent), period, metric (usd/tokens), limit, thresholds, enforce |
| `alerts` | type, severity, title, message, data_json, created_at, read_at, dismissed_at |
| `events` | append-only execution history (lifecycle, routing, failures, tools, notifications, skill activations) |
| `diagnostics` | log-derived bugfix bundles: id, kind, title, description, query_json, summary_json, bundle_path, task_id, status, timestamps |
| `plugin_instances` | connected OpenCode processes: id, project/path, last seen, capabilities |
| `settings` | platform settings (local config, policy, notifications, retention) |
| `schema_migrations` | migration versioning |

Retention: raw calls/decisions kept (default) 90 days, rollups kept indefinitely; issues/cooldowns
pruned after expiry (7-day grace, cap). Export to JSON/CSV available from CLI/UI.

Durable logs: structured JSONL files under `<home>/logs/` (daemon daily files `quarterdeck-YYYY-MM-DD.jsonl`
with size rotation and retention pruning; plugin log at `SMART_ROUTER_LOG_FILE` forwarded to the daemon;
desktop log `desktop.jsonl`). Log-derived bugfix requests persist a diagnostic bundle under
`<home>/diagnostics/` and create an agent task that fixes the bug and opens a PR. See
`docs/BUGFIX-WORKFLOW.md` and API endpoints `/api/logs*`, `/api/diagnostics*`, `/api/bugfix`.

---

## 9. Dashboard UI

Served by the daemon at `http://127.0.0.1:4097` (configurable). SPA (React + TypeScript + Vite)
with live updates over SSE. No cloud dependency. Pages:

1. **Overview:** live status (daemon, connected OpenCode instances, local slot busy/idle, active
   tasks/sessions), today's tokens & cost by tier, limit gauges, active alerts, recent routing
   decisions, quick handoff box.
2. **Live Activity:** streaming request/decision feed: time, session, agent, task, chosen
   model/tier, why, fallback/cooldown/offload events; local slot timeline; filter by project/agent.
3. **Tasks:** projects and task tree/DAG with statuses, assignees, budgets, durations, token/cost
   roll-up, result summaries; hand off new task; cancel/retry; approval queue for sign-off.
4. **Usage:** filters (time range, project, task, agent, provider, model, tier, free/paid);
   token breakdown (input/output/reasoning/cached), reported vs estimated cost, per-task and
   per-agent tables, time-series charts, failed requests/retries, export.
5. **Limits & Budgets:** Go rolling/weekly/monthly gauges with reset times, workspace budgets,
   provider rate-limit windows, user budgets with edit/create, alert thresholds, alert history.
6. **Models & Routing:** live inventory (tier, context, modalities, prices, status, cooldown,
   open issues, success stats), routing policy (allowPaid, local settings, tier toggles, local-only
   rules), recent decisions and why alternatives lost, manual "clear cooldown/issue".
7. **Issues:** durable issue registry, scope, hits, reason, status, expiry/resolution; learned
   model/task stats.
8. **Settings:** daemon/port/token info, local model config, notification channels, retention,
   plugin status.

Desktop notifications: limit approaching/exceeded, budget exceeded, routing rejection (no
eligible model), all models cooling, local unavailable, task completed/failed, sign-off requested.
Clicking opens the relevant dashboard page where supported.

---

## 10. CLI (`agentos`)

```bash
agentos daemon start|stop|status          # manage local daemon
agentos ui                                # open dashboard (starts daemon if needed)

agentos task "<goal>" [--project <path>] [--agent orchestrator] [--model provider/model] [--budget <usd>] [--wait]
agentos tasks [--status ...] [--project ...]
agentos task show <id>                    # tree, sessions, usage, events, result
agentos task cancel <id>
agentos task approve <id>                 # sign-off for git writes
agentos task retry <id>
agentos session pin <sessionID> <provider/model>   # manual model selection

agentos usage [--today|--since 7d] [--by agent|model|task|project|tier] [--json]
agentos limits                            # Go allowance, budgets, approaching limits
agentos models                            # inventory + health/cooldowns/issues
agentos models clear <key>                # clear cooldown/issue
agentos issues [--open]
agentos policy show|set ...                # allowPaid, local settings, budgets, thresholds
agentos export --format json|csv --out <path>
```

CLI is a thin client over the daemon API (Node 24, no extra runtime). It starts the daemon if
needed and exits non-zero with clear messages when the daemon is unavailable. `--json` on
read commands for scripting.

---

## 11. Repo Layout (new repo)

```
quarterdeck/
├── DESIGN.md
├── README.md
├── package.json                  # scripts: build, test, typecheck, install, daemon, cli
├── src/
│   ├── core/                     # pure logic, shared by daemon + plugin
│   │   ├── types.ts              # candidates, tiers, decisions, failures, issues, tasks
│   │   ├── classify.ts           # intent classification (ported/extended from smart-router)
│   │   ├── estimate.ts           # real request token estimation
│   │   ├── ranking.ts            # tiers, feasibility, scoring, ranking
│   │   ├── limits.ts             # failure classification, cooldown durations, header parsing
│   │   ├── policy.ts             # budgets, tier permissions, local-only rules
│   │   └── pricing.ts            # cost estimates
│   ├── daemon/
│   │   ├── server.ts             # HTTP/SSE API + static UI hosting
│   │   ├── db.ts + migrations/   # SQLite + schema migrations
│   │   ├── router-service.ts     # cooldowns, issues, leases, health snapshots
│   │   ├── usage-service.ts      # call ingestion, rollups, queries
│   │   ├── limits-service.ts     # usage limits polling, budgets, alerts
│   │   ├── orchestrator.ts       # task DAG, scheduler, handoff queue
│   │   ├── notifications.ts      # desktop + webhook
│   │   └── main.ts
│   ├── plugin/
│   │   ├── plugin.ts             # OpenCode plugin setup, hooks
│   │   ├── router.ts             # session.context routing, retries, decisions
│   │   ├── local.ts              # LM Studio/local model manager (ported)
│   │   ├── telemetry.ts          # usage/event capture, spooling/retry
│   │   ├── task-executor.ts      # claims tasks, starts/awaits sessions
│   │   ├── tools.ts              # platform_delegate/wait/finish/signoff tools
│   │   └── agents.ts             # slim agent profiles, skills glue
│   ├── cli/                      # agentos
│   └── shared/                   # HTTP protocol schemas/types
├── ui/                           # React + Vite dashboard
├── tests/                        # unit + integration (mock provider + real opencode CLI)
├── scripts/                      # build, install, service install
└── docs/                         # skills templates, slim AGENTS.md examples, runbooks
```

---

## 12. Implementation Phases

| Phase | Scope | Done when |
|-------|-------|-----------|
| 0 | Repo scaffold, build/test/CI, core types, port smart-router tests | `npm test` green; pure core compiles |
| 1 | Core router v2: feasibility, tier order (local->free->subscription->paid), estimator, decisions | Unit tests cover fit, local-first, offload/busy, cooling, rejection |
| 2 | Daemon + SQLite + API + plugin bridge (auto-start, auth, SSE); local leases; cooldown/issue services | Daemon/plugin integration tests pass; multiple plugin clients share state |
| 3 | Plugin router v2 on `session.context`: per-request routing, rejection, retry/fallback, subagent routing; call/decision telemetry | Real OpenCode E2E: "hi" routes local when it fits; large prompt routes free; second session offloads when local busy; impossible request rejected with alert |
| 4 | Usage manager: full metrics, cost estimates vs reported, budgets, OpenCode usage-limits polling, header windows, alerts, desktop notifications | `agentos usage` / `limits` accurate; threshold alerts fire; notification shown |
| 5 | Slim context: agent profiles, slim AGENTS.md templates, skills extraction, skill usage telemetry | Local model answers "hi"/quick Q&A within 8K with slim `quick` agent; UI shows context utilization |
| 6 | Dashboard UI (overview, live, usage, limits, models, issues) | Live dashboard reflects routing, usage, limits, alerts |
| 7 | Orchestration engine: tasks/DAG, handoff queue, TaskExecutor, platform tools, git guardrails, sign-off; Tasks UI + CLI commands | Handoff from CLI/UI runs a multi-agent workflow; children route and roll up usage to root; subagent git writes blocked; approval gate works |
| 8 | Hardening: crash recovery (leases/cooldowns/tasks), E2E suite, installer/service registration, docs, export/retention | Full suite green; clean install on this machine |

Phases 1-4 are the core value (routing + usage + limits + notifications) and should land first.
Phase 5 makes the local tier genuinely useful rather than theoretical. Phase 7 delivers full
agent handoff and orchestration.

---

## 13. Defaults (editable in Settings/CLI/JSON)

| Setting | Default |
|---------|---------|
| Tier order | local -> free -> subscription -> paid |
| `allowPaid` | `true` (opt-out per project/task/global) |
| Local model | Disabled by default (opt-in toggle); when enabled, LM Studio model via config, tier 0, 1 slot |
| Local busy policy | `offload` (no waiting) |
| Local-only | off; per-project/task opt-in |
| Output reserve | 1024 local / 4096 cloud (bounded by model output limit) |
| Context budget | `contextBudgetTokens` 100 000 per request; older tool output pruned; 0 disables |
| Fit factor | 0.90 local / 0.95 cloud |
| Lease TTL | 120 s, renew every 15 s |
| Alert thresholds | warn 80%, critical 95% / limited |
| Budget enforcement | warn by default; optional hard block |
| Paid budget default | none (user sets monthly cap) |
| Max parallel children / depth | 3 / 3 (per root task) |
| Raw data retention | 90 days for raw calls/decisions; rollups kept |
| Daemon bind | `127.0.0.1:4097` |

---

## 14. Verification Scenarios (acceptance tests)

1. Tiny prompt + slim `quick` agent -> local model receives it; full request fits configured local
   context; lease acquired and released; log shows `tier=local`.
2. Large coding request (full agent context) -> local filtered out by fit; best free model chosen.
3. Local busy in session A; session B request -> decision `local-busy=offload`, B uses free (or
   next tier) immediately; no queue wait; A's local lease released on completion.
4. Local-only task while local busy -> waits up to configured timeout or rejects with clear
   reason; never sent to cloud.
5. Local model fails to start -> issue/cooldown recorded for local; same request falls through to
   free/subscription/paid; subsequent requests do not retry local until cooldown expires.
6. Free provider returns 429 with reset -> cooldown persisted; retry moves to next feasible model;
   second OpenCode process sees the same cooldown; after expiry a success resolves the issue.
7. All paid disabled and free/subscription cooling, local too small -> rejection with estimates
   and earliest reset; alert + notification raised; no provider call made.
8. Request larger than every model's window but history is compactable -> compaction runs on a
   long-context model, then the request routes normally.
9. Usage: run a task tree -> root task cost = sum of all descendants; cached tokens, reasoning
   tokens, free vs subscription metered value vs paid spend all reported correctly; retries/failures
   counted once per real call.
10. Limits: Go allowance near a threshold / limited flag set -> UI gauge and warning/critical
    alert fire; paid budget block removes paid from routing; if nothing feasible remains, reject.
11. Handoff: `agentos task` creates root task; orchestrator delegates two independent children;
    both run concurrently when possible; dependent third task starts after them; root finishes
    with summary; everything visible in Tasks UI.
12. Git guardrails: child agent attempts `git commit` -> denied and logged; orchestrator commit
    is denied until `agentos task approve`; after approval allowed; audit trail stored.
13. Restart recovery: kill daemon/OpenCode mid-task; leases expire, queued tasks resume/requeue,
    active task marked interrupted with resume/cancel options, usage already recorded is intact.

---

## 15. Open Items for Review

1. Repo name `quarterdeck` and private GitHub repo under `andrewherubin` OK?
2. Default local model set to `nvidia/nemotron-3-nano-4b` (4B Q4_K_M, ~3.9 GB at 8K context,
   256K max context, tool-capable, reasoning toggle). Default context length 8192; users with more
   VRAM can raise it. OK? 
3. Default agent profiles: should `orchestrator` be the default primary agent for platform
   projects, with stock OpenCode agents still available? (Recommended, so handoff workflows work
   out of the box.)
4. Anything to change in phases/defaults before I start Phase 0-1?

Once approved, implementation starts in the new repo, beginning with the core router and its
tests.
