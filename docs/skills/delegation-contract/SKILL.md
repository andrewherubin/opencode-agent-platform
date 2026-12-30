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
- **No git writes:** no commit/push/merge/rebase/stash/branch-switch, unless the parent task explicitly assigns them.
- **Worktree isolation:** stay on the assigned task branch/worktree; do not switch to main/master or other worktrees unless the task requires it.
- **PR creation:** if the task involves code changes and the parent/user requests a PR, report the branch name and be prepared to run `gh pr create --title "<title>" --body "..."` or write the PR body to a file; include the PR URL in your final report.
- Do not revert or overwrite unrelated user changes; escalate if blocked by them.
- Keep changes consistent with surrounding code.

## Required report
- **Files changed**: list.
- **Why**: brief rationale per change.
- **Risks**: edge cases, follow-ups, or unknowns.
- **Tests**: commands run and results (or why not run).