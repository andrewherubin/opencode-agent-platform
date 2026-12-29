---
name: codebase-map
description: Quick map of the opencode-agent-platform repository structure and entry points.
---

# Codebase Map

Use to locate code quickly before editing.

## Top level
- `src/` — TypeScript source (ESM).
- `docs/` — design notes and slim agent config (`AGENTS.slim.md`, `skills/`).
- `scripts/` — build/install scripts (`build.mjs`, `install-plugin.mjs`, `install-config.mjs`).
- `tests/` — vitest tests (`unit/`, `integration/`, `helpers/`).
- `dist/` — build output (generated).
- `ui/` — dashboard/UI assets (separate from TS root build).

## Source layout (`src/`)
- `core/` — pure logic: classify, estimate, limits, pricing, ranking, state, shared types.
- `daemon/` — platform daemon: HTTP API, dashboard, SQLite db/migrations, usage/limits/router/task services, notifications, entry `main.ts`.
- `plugin/` — OpenCode plugin: config, daemon client, local LM Studio integration, router/telemetry/tools, task executor, entry `plugin.ts`.
- `cli/` — CLI entry (`main.ts`).
- `shared/` — shared protocol/types.

## Key config
- `package.json` — scripts and deps; `typecheck` = `tsc --noEmit`; build via `scripts/build.mjs`.
- `tsconfig.json` — strict TS, includes `src/**/*.ts`, `tests/**/*.ts`, `scripts/**/*.mjs`.
- `vitest.config.ts` — test config.

## Navigation tips
- Start from the entry point for the surface you are changing (`plugin/plugin.ts`, `daemon/main.ts`, `cli/main.ts`).
- Follow imports into `core/` for decision logic; prefer changing pure core over wiring when possible.
- Check matching tests under `tests/unit/<area>/` for expected behavior.
