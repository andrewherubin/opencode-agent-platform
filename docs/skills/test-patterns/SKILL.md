---
name: test-patterns
description: How to run and extend tests in the Quarterdeck repo (use project-native commands in other repos).
---

# Test Patterns (Quarterdeck)

Use when verifying changes or adding tests in this Quarterdeck repository. In other repositories, prefer that project's documented test/build/lint commands instead.

## Commands
- `npm run typecheck` - TypeScript type check (`tsc --noEmit`).
- `npm run test:unit` - unit tests only (vitest).
- `npm run test:coverage` - unit tests with v8 coverage report (`coverage/`).
- `npm run test:integration` - builds then runs integration tests (requires `opencode` CLI).
- `npm test` - build + all tests.
- `npm run build` - bundle via `scripts/build.mjs` (needed before integration/daemon/cli runs).

## Layout
- `tests/unit/core/*.test.ts` - pure core logic.
- `tests/unit/daemon/*.test.ts` - daemon services.
- `tests/unit/plugin/*.test.ts` - plugin behavior.
- `tests/integration/` - end-to-end/integration (build-dependent).
- `tests/helpers/` - shared test helpers (`mini.ts`, `models.ts`).

## Adding/extending tests
- Use vitest (`describe`/`it`/`expect`).
- Place tests next to the matching area under `tests/unit/<area>/`.
- Prefer small, deterministic unit tests for `core/` logic; mock boundaries for daemon/plugin.
- Reuse helpers from `tests/helpers/` where applicable.
- Run the narrowest relevant test first, then broaden (`typecheck`, full unit, or `npm test`) based on risk.
