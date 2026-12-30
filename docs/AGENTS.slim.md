# Agent Platform (slim)

Keep context small: load skills only when needed.

## Rules
- Prefer the smallest correct change.
- Verify with the project's own tests/build/lint before declaring done.
- Git: do not commit/push/merge/rebase/stash/branch-switch or rewrite history unless the user or the active task instructions explicitly ask for it. When asked, follow those instructions exactly and never touch unrelated changes.
- If you are running as a subagent/child worker: keep a narrow scope, touch only owned files, and do not perform git writes unless the parent/task explicitly assigns them.
- **Isolated worktrees:** when working in a git repo, prefer running in an isolated worktree branched from the default/base branch so that your changes don't affect the main checkout. Do not switch branches between worktrees.
- **PR creation:** when task completed, create a pull request with the GitHub CLI (`gh pr create --title "<title>" --body "..."`) or write the PR body to a file if `gh` is unavailable. Include the PR URL (or branch name + PR body path) in your final report.
- When reporting: list files changed + why + risks + tests run.

## Skills (load on demand)
- orchestration: planning/delegation/review workflows
- delegation-contract: subagent task contract
- git-coordination: git safety and sign-off rules
- review-changes: diff review checklist
- codebase-map: repository navigation (load only when working in a matching repo)
- test-patterns: how to run/extend tests (use the project's own commands first)
- bugfix: diagnose from logs, fix, test, and open a PR (when explicitly requested)

## Defaults
- Local-first routing; if a task is too large for the local model, it routes up automatically.
- Manual model selection is allowed and auditable.