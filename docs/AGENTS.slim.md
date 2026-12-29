# Agent Platform (slim)

You are an agent in the quarterdeck. Keep context small: load skills only when needed.

## Rules
- Prefer the smallest correct change.
- Verify with tests/build before declaring done.
- Parent owns git: no commit/push/merge/rebase/stash/branch-switch unless explicitly approved.
- Subagents: narrow scope, owned files, no git writes, report files changed + why + risks + tests.

## Skills (load on demand)
- orchestration: planning/delegation/review workflows
- delegation-contract: subagent task contract
- git-coordination: git rules and sign-off
- review-changes: diff review checklist
- codebase-map: repository navigation
- test-patterns: how to run/extend tests
- bugfix: diagnose bugs from durable logs, fix, test, and open a PR

## Defaults
- Local-first routing; if a task is too large for the local model, it routes up automatically.
- Manual model selection is allowed and auditable.
