# Quarterdeck

Self-hosted, local-first agent command center built on OpenCode V2: smart model routing, usage/cost tracking, limits and alerts, task orchestration, dashboard, and desktop app. See `README.md` and `DESIGN.md` for product and design details.

## Agent Profiles

This project defines specialized agent profiles that apply to both Quarterdeck and OpenCode. 

**Single source of truth:** `src/plugin/agents.ts` - changes here automatically propagate to both platforms. See `docs/AGENT-PROFILES.md` for details.

- **orchestrator** (default): Coordinates work, delegates to specialists, integrates results. Prefer smallest safe changes and verify with evidence.
- **coder**: Implements code changes precisely with tests in mind. Follow existing patterns, handle edge cases, avoid unrelated refactors.
- **explorer**: Read-only codebase exploration and evidence gathering. Find relevant code, trace behavior, return concrete evidence.
- **reviewer**: Reviews changes for bugs, regressions, and missing tests. Be specific and evidence-based.
- **quick**: Fast, low-cost agent for small mechanical tasks. Keep answers short and make minimal changes.
- **general**: General-purpose agent for tasks without project context. Prefer smallest safe change, verify work, report clearly.

## Stack
- TypeScript (ESM, strict) on Node 24; bundled with esbuild; tested with vitest.
- `node:sqlite` for daemon persistence; `effect` `Schema` for plugin tool schemas.
- OpenCode V2 plugin (`@opencode/plugin`) provides in-request routing and platform tools.
- Dashboard: React 19 + Vite in `ui/` (separate npm project). Desktop: Electron shell in `app/`.

## Key paths
- `src/core/` — pure routing logic: classify, estimate, ranking, limits, pricing, state, types.
- `src/daemon/` — HTTP API, SQLite/migrations, services, task orchestration, notifications; entry `main.ts`.
- `src/plugin/` — OpenCode plugin: `session.context` routing, telemetry, task executor, tools, agent profiles; entry `plugin.ts`.
- `src/cli/` — `agentos` CLI (`main.ts`).
- `src/shared/` — shared protocol/types.
- `tests/` — unit (`core/`, `daemon/`, `plugin/`) and integration tests; helpers in `tests/helpers/`.
- `scripts/` — build (`build.mjs`), plugin/config install, bundled-node prep.
- `docs/` — design/API notes plus installable `AGENTS.slim.md` and `skills/` templates.
- `ui/`, `app/`, `site/`, `build/` — dashboard, Electron shell, marketing page, app icons.

## Commands
- `npm ci` — install dependencies.
- `npm run build` — bundle `dist/daemon.js`, `dist/cli.js`, `dist/plugin.js`.
- `npm run typecheck` — `tsc --noEmit`.
- `npm run test:unit` — fast unit tests.
- `npm run test:integration` — build + integration tests (requires `opencode` CLI).
- `npm test` — build + full test suite.
- `npm run daemon` / `npm run cli -- daemon status` — run daemon / CLI.
- `npm run install:config` — install OpenCode config (agents, skills) to `~/.config/opencode`.
- `npm run ui:dev` / `npm run ui:build` — dashboard dev/build (from `ui/`).
- `npm run desktop:dev` / `npm run desktop:build` — Electron dev / Windows installer.

## Rules
- Keep changes small and verified: run `npm run typecheck` plus the narrowest relevant tests before declaring done.
- Respect process boundaries: pure decision logic in `src/core`; SQLite, scheduling, and policy state in the daemon; in-request routing and hooks in the plugin. Don't add persistence or cross-task scheduling to the plugin.
- Strict TS: no unused locals/params, `verbatimModuleSyntax`, explicit `.js` imports in ESM source.
- Don't edit generated or ignored output (`dist/`, `ui/dist/`, `build/node/`, `release/`); don't commit secrets or `.env`.
- Parent owns git: no commit/push/merge/rebase/stash/branch-switch without explicit approval. Subagents get narrow scope and no git writes.
- Docs are canonical: update `docs/API-CONTRACT.md` when API behavior changes; link to docs instead of duplicating them.

## Skills
Project skills live in `.opencode/skills/` and load on demand:
- `architecture` — process boundaries, request/task flows, where to extend the codebase.
- `routing` — model selection pipeline, tiers/feasibility, token estimation, failure cooldowns.
- `desktop-release` — Electron shell, UI build, installer and release workflow.
Global skills (`orchestration`, `delegation-contract`, `platform-tools`, `git-coordination`, `review-changes`, `codebase-map`, `test-patterns`) cover general agent workflows.
