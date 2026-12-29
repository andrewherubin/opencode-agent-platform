---
name: git-coordination
description: Git ownership and sign-off rules for parent/child agent work.
---

# Git Coordination

Use when work might touch git or when coordinating multiple agents.

## Rules
- **Parent owns git.** Subagents must not perform git writes.
- Forbidden for subagents (and for parent without explicit user approval): `git commit`, `push`, `merge`, `rebase`, `stash`, `checkout`/branch switch, `reset --hard`, or any history-rewriting/destructive action.
- Subagents report intended changes (files + rationale); parent reviews and performs any approved git actions.
- Never revert or discard unrelated user changes. If unexpected changes block work, stop and ask.

## Sign-off
- Before any git write action, get explicit user approval naming the action (e.g., "commit these files", "create branch X").
- Prefer showing `git status`/diff summary when asking for sign-off.
- Default: no git commands that modify state; read-only inspection (`status`, `diff`, `log --oneline`) is fine when needed.
