---
name: git-coordination
description: Git safety and sign-off rules for agent work.
---

# Git Coordination

Use when work might touch git or when coordinating multiple agents.

## Rules
- **Do not guess.** Follow explicit instructions from the user or the active task/system prompt. If they explicitly ask for commit/push/PR/branch actions, that is approval to perform those specific actions.
- **No surprise git writes.** Without explicit instruction, do not run `git commit`, `push`, `merge`, `rebase`, `stash`, `checkout`/branch switch, `reset --hard`, or any history-rewriting/destructive action.
- **Isolated worktrees:** if you are already in a git worktree, stay in it. Do not switch branches in other worktrees. Do not create/switch branches unless the task requires it; if already on the correct task branch, use it consistently for commits/push/PR.
- **Subagents/child workers:** do not perform git writes unless the parent or task explicitly assigns them. Report intended changes (files + rationale) instead.
- **Never touch unrelated changes.** Do not revert, discard, or stage files you did not change. If unexpected changes block work, stop and report.

## When git writes are requested
- Confirm the target branch/worktree from `git status` (and `git branch --show-current`) before committing.
- Stage only the files you changed.
- Never force-push and never rewrite history unless the user explicitly asks.
- Prefer showing a short status/diff summary in your report.
- Read-only inspection (`status`, `diff`, `log`, `show`, `branch --show-current`) is always fine when needed.
- If you encounter merge conflicts, pause and resolve them on the task branch before continuing. Do not force-pop or rewrite history unless the user explicitly asks.