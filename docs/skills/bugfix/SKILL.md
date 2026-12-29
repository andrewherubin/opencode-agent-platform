---
name: bugfix
description: Diagnose bugs from Quarterdeck durable logs, fix them with tests, and open a PR on the repo.
---

# Bugfix from logs

Use when asked to fix a bug from Quarterdeck logs or a diagnostic bundle.

## Where the evidence lives
- Daemon/executor/plugin/desktop logs: `<AGENT_PLATFORM_HOME>/logs/quarterdeck-YYYY-MM-DD*.jsonl` (daily JSONL, size-rotated, retention-pruned).
- Plugin fallback log: `SMART_ROUTER_LOG_FILE` (default `~/.config/opencode/smart-router.log`), JSONL, forwarded to the daemon when connected.
- Desktop shell log: `<home>/logs/desktop.jsonl`.
- Diagnostic bundles created by the bugfix workflow: `<home>/diagnostics/<diagnostic-id>.json` (logs + summary + failed tasks + open alerts).
- Query from CLI: `agentos logs --level warn --since 24h --scope executor --q <text>` or `agentos logs export --out bundle.json`.
- Query from UI: Logs page filters + Export JSON + "Fix with agent".

## Workflow
1. Read the diagnostic bundle and the inline log excerpt. List exact file:line evidence used.
2. Reproduce the problem with a failing test whenever feasible.
3. Make the smallest safe fix that follows repo patterns.
4. Run repository checks: `npm run typecheck`, `npm test`, and `npm run ui:build` if the UI changed.
5. Inspect `git status`; never touch or commit unrelated pre-existing changes.
6. Create branch `fix/qd-<diagnostic-id-8>` from current HEAD.
7. Stage only your files; commit with a conventional message (`fix: ...`).
8. Push the branch (`git push -u origin <branch>`) and open a PR with `gh pr create`.
   - Include the diagnostic id/window, root cause with evidence, fix summary, and tests run in the PR body.
   - No force-push and no history rewriting.
   - If `gh` is unavailable/unauthenticated, save the PR body to `<bundleDir>/PR-<id8>.md` and report the branch plus manual PR instructions.
9. Report: PR URL (or branch + PR body path), root cause, files changed, tests run, risks.

## Guardrails
- If logs are insufficient, request the missing evidence instead of inventing a fix.
- Do not commit generated artifacts, logs, or unrelated refactors.
