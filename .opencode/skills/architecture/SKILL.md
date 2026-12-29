---
name: architecture
description: Quarterdeck process boundaries, request/task flows, and where to add code across core, daemon, plugin, CLI, and UI.
---

# Quarterdeck Architecture

Load when exploring the codebase or changing behavior across components. Full design: `DESIGN.md`; HTTP details: `docs/API-CONTRACT.md`.

## Components and boundaries
- **OpenCode** — model inventory, provider calls, inference, tool execution, sessions, compaction.
- **Plugin (`src/plugin/`)** — thin, latency-sensitive: `session.context` routing, local model lifecycle/lease calls, telemetry spooling, task execution bridge, platform tools, agent profiles. No SQLite or cross-task scheduling.
- **Daemon (`src/daemon/`)** - single source of truth: SQLite via `node:sqlite` (`db.ts`, `migrations.ts`), usage/cost, limits/budgets/alerts, cooldowns/issues, local leases, task DAG + scheduler, notifications, dashboard hosting, update checks. Binds loopback `127.0.0.1:4097`; the plugin auto-starts it, while the CLI is a pure HTTP client that expects it running.
- **CLI (`src/cli/main.ts`)** — HTTP client for daemon (`daemon status`, `run`, `task list/show/cancel`, `usage`, `alerts`, `ui`).
- **Core (`src/core/`)** — pure, dependency-free logic shared by daemon and plugin: `classify`, `estimate`, `ranking`, `limits`, `pricing`, `state`, `types`.

## Routing flow (plugin + core)
1. OpenCode calls the `session.context` hook with the assembled request.
2. Classify intent (`classify.ts`); estimate real input tokens + output reserve (`estimate.ts`).
3. Build feasible set and rank (`ranking.ts`): tier order local -> free -> subscription -> paid; context fit, modalities, tools, policy, cooldown/issue/quarantine checks.
4. Per-request model override; record decision/usage to daemon (`router.ts`, `telemetry.ts`). Manual pins override tiers but still must pass feasibility.
See `docs/OPENCODE-PROMPTING.md` for OpenCode integration details.

## Where to add things
- New routing/decision rule: pure helper in `src/core/` + unit test in `tests/unit/core/`.
- New HTTP route: `src/daemon/api.ts` (core) or `src/daemon/extended-routes.ts` (projects/settings/metrics/update); update `docs/API-CONTRACT.md` if the contract changes.
- New persistence: migration in `src/daemon/migrations.ts`, access via `db.ts`; keep SQL in the daemon only.
- New daemon service: `src/daemon/<name>-service.ts`, wired from `main.ts`/`api.ts`.
- New plugin hook/tool: `src/plugin/plugin.ts` plus `router.ts`/`tools.ts`; tests in `tests/unit/plugin/`.
- New CLI command: `src/cli/main.ts` calling the daemon API.
- Dashboard change: `ui/src/` (React + Vite); daemon serves built `ui/dist`.

## Tasks and orchestration
`task-service.ts` owns task state/DAG; plugin `task-executor.ts` claims and runs tasks through OpenCode; `tools.ts` exposes delegate/wait/finish/signoff; approvals and git guardrails are enforced platform-side. Project scan/onboarding logic lives in `extended-routes.ts` and `project-service.ts`.
