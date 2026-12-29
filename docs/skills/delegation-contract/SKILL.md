---
name: delegation-contract
description: Task contract for subagents (scope, ownership, deliverables, and constraints).
---

# Delegation Contract

Use when spawning or instructing a subagent.

## Required task contract
Include these fields in the prompt:

- **Goal**: the concrete outcome.
- **Context**: relevant files/behavior and why the change is needed.
- **Owned files**: exact files/dirs the subagent may edit.
- **Forbidden**: files/actions out of scope (always forbid git writes for subagents).
- **Constraints**: style/patterns to follow, minimal-change expectation.
- **Deliverable**: the report format below.
- **Verification**: what to run (or "none; parent will run") given ownership.

## Subagent rules
- Narrow scope; touch only owned files.
- No git writes: no commit/push/merge/rebase/stash/branch-switch.
- Do not revert or overwrite unrelated user changes; escalate if blocked by them.
- Keep changes consistent with surrounding code.

## Required report
- **Files changed**: list.
- **Why**: brief rationale per change.
- **Risks**: edge cases, follow-ups, or unknowns.
- **Tests**: commands run and results (or why not run).
