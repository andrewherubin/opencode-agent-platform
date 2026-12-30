---
name: orchestration
description: Planning, delegation, and review workflows for multi-step work in this repo.
---

# Orchestration

Use when a task needs planning, multiple changes, or subagents.

## Workflow
1. **Understand**: read the request, inspect relevant code/docs, confirm constraints.
2. **Plan**: break work into small, verifiable steps. Prefer the smallest correct change.
3. **Partition**: define disjoint ownership (files/modules) per worker to avoid conflicts.
4. **Delegate**: give each subagent a clear contract (goal, owned files, constraints, deliverable, verification). See `delegation-contract`.
5. **Review**: check results against the contract and repo patterns. See `review-changes`.
6. **Integrate**: apply/merge changes as the parent, resolve gaps, run verification.
7. **Report**: summarize what changed, why, risks, and test results.

## Rules
- Parent owns git (no commit/push/merge/rebase/stash/branch-switch unless explicitly approved).
- Subagents get narrow scope and owned files; no git writes.
- **When tasks involve git, prefer isolated worktrees:** have each subagent work on a dedicated branch/worktree branched from the default/base branch so their changes don't conflict with the main checkout or other concurrent tasks.
- Verify with tests/build before declaring done.
- If a subtask is ambiguous or crosses ownership boundaries, stop and clarify rather than guessing.