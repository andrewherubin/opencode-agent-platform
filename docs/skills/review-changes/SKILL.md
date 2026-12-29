---
name: review-changes
description: Checklist for reviewing diffs and agent-produced changes before acceptance.
---

# Review Changes

Use before accepting subagent work or declaring a task done.

## Checklist
- **Correctness**: does it solve the requested problem? any logic/edge-case bugs?
- **Scope**: only owned/necessary files changed; no drive-by refactors or unrelated edits.
- **Consistency**: matches existing structure, naming, style, and patterns.
- **Safety**: no secrets leaked, no destructive defaults, errors handled appropriately.
- **Contracts**: public APIs/types/config behavior remain compatible unless change was requested.
- **Tests**: adequate coverage for the change; existing tests still pass.
- **Docs**: update docs/config examples when behavior or commands change.

## Verification
- Run `npm run typecheck` when TS/config types changed.
- Run targeted tests, then `npm test` / relevant suite as warranted.
- If something cannot be verified, state the gap and risk explicitly.
