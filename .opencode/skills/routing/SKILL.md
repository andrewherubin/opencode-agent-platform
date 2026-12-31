---
name: routing
description: Model routing pipeline, tier/feasibility rules, token estimation, and failure cooldown semantics in src/core and the plugin router.
---

# Model Routing

Load when changing `src/core/*`, `src/plugin/router.ts`, or daemon router state (`router-service.ts`). Canonical design: `DESIGN.md` section 3; component map: `architecture` skill.

## Pipeline
`analyzePrompt` (classify.ts) then `estimateRequestTokens` (estimate.ts) then `normalizeModels` + `rankCandidates` (ranking.ts), driven by the plugin's `SmartRouter.choose`.
- Classification precedence: agent name (`explore`/`explorer`, `plan`/`planner`) -> attachments (`vision`) -> explore lead-in -> code -> reasoning -> writing -> quick -> general. The subagent prefix (`You are a subagent spawned...`) is stripped first. Tune heuristics in `classify.ts`, not in the router.
- Tiers: `TIER_LOCAL=0`, `TIER_FREE=1`, `TIER_SUBSCRIPTION=2`, `TIER_PAID=3`. Local is decided by provider-ID allowlist (`isLocalProvider`), never by loopback base URL. Free requires explicit zero cost and, for OpenRouter, an explicit `:free`/`openrouter/free` id (meta-routers can route to paid). Subscription is the `opencode-go` provider. `allowPaid=false` drops `paid`-labelled candidates only.
- `SmartRouter.choose` first ranks non-cooling candidates, then falls back to cooled ones; a local pick needs `ensureLocal` to succeed, else it is excluded and the next candidate is tried (up to 4 attempts).

## Ranking rules (ranking.ts)
- Sort order: non-cooled before cooled (cooled by earliest recovery) -> task-aware tier order -> higher `score` -> lower price -> key. Quick tasks put local first; for other task kinds free and subscription rank side by side on `score` (a capable subscription model can beat a weak free one), with local as a fallback and paid last.
- `scoreModel` = family base (`FAMILY_BASES`) + task-kind bonuses + context/session bonuses; `costPenalty` is log-scaled (paid x4, subscription x2). Free and subscription candidates rank side by side on `score` (capability minus cost) so a subscriber's `opencode-go` model is not pushed aside by the shared, rate-limited free bucket — never fall back to the free tier *over* subscription just to save a close call.
- Token efficiency: `scoreModel` no longer rewards oversized context windows for heavy sessions; instead a window far larger than the request needs gets a small penalty (non-`explore`), so a tight context fit wins and OpenCode compacts sooner. Reasoning (`flags.reason`) models are penalized for `quick` and `explore` to avoid burning reasoning tokens on mechanical loops.
- Modality and context-fit filters soften when nothing matches: modality filtering applies only if some candidate supports the required modalities, and context fit falls back to all non-local candidates. Callers must still handle "no feasible candidate".
- `candidateCooldownKeys` checks model and provider keys plus shared `openrouter:free` / `opencode:free` buckets.

## Estimation (estimate.ts)
- `estimateRequestTokens`: chars/3.6 + 8 per message + 64 + attachment estimates (image 1000, pdf 2000, audio/video 1000, other 500); tool descriptions and schemas are included.
- `fitsContext`: reserve 1024 local / 4096 cloud; fit factor 0.90 local / 0.95 cloud; local input is inflated to `max(input, 1.4 x input + 1200)`. Loosening this changes feasibility; update tests.

## Context efficiency (context.ts, router.ts)
- Before estimation, `SmartRouter.onContext` prunes the assembled request with `pruneRequestContext` when it exceeds `contextBudgetTokens` (default 100 000; 0 disables; env `SMART_ROUTER_CONTEXT_BUDGET`). Old tool-result payloads outside the last `keepRecentMessages` are replaced with short placeholders so the provider request (and the feasibility estimate) shrink instead of re-sending unbounded history. Only reassign `event.messages` when a prune actually happens.
- Auxiliary OpenCode request kinds route on kind, not prompt text: `event.kind === "title"` -> `quick`, `"compaction"` -> `explore`. Title model calls are also short-circuited entirely by a `session.title` hook (`plugin/titles.ts`).
- Per-kind stickiness drops a locked subscription/paid model once a non-cooled free candidate outranks it, so paid fallback does not outlive a recovered free tier.

## Failures and state (limits.ts, state.ts)
- `assessFailure` classifies by status/text/type into `rate_limit | quota | payment | auth | outage | unavailable`; non-switchable 4xx return null. Retry-after/reset hints from headers, body, and text are parsed; the longest wins, capped at 31 days. Per-day/week/hour/minute/month text selects bucket cooldowns; otherwise backoff is exponential from 30s (cap 15 min). Shared buckets get a 60s base.
- State: cooldowns are retained 7 days after expiry, max 500 entries; reports within the 10s dedup window count once and only extend cooldowns. `sanitizeState` drops unknown versions and invalid entries.
- Durable cooldowns, issues, and local leases are owned by the daemon (`router-service.ts`, SQLite). The plugin keeps a `RouterState` snapshot (OpenCode storage) for in-request ranking and reports failures to the daemon; never make the plugin the source of truth.

## Tests
`tests/unit/core/{classify,ranking,limits,state}.test.ts`, `tests/unit/plugin/router.test.ts`, `tests/unit/daemon/router-service.test.ts`. Run the narrowest one, then `npm run test:unit` and `npm run typecheck`.
