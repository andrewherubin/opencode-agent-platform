# Prompting through OpenCode (reduced-monitoring mode)

Quarterdeck is standalone-first, but OpenCode remains a first-class prompt surface. When you prompt
inside OpenCode with the `agent-platform` plugin installed:

- **Same routing**: every request goes through Quarterdeck's `session.context` router (local →
  free → subscription → paid, feasibility-checked, with manual pin support).
- **Same orchestration**: the `platform_delegate`, `platform_wait`, `platform_finish`, and
  `platform_task_status` tools are registered, and general/orchestrator/coder/quick agent profiles
  are applied. Subagents route through the same router. The `general` profile works without a
  specific project context.
- **Tracked, not re-run**: prompts that start in OpenCode are recorded as platform tasks with
  `policy.origin = "opencode"` and linked to the session. The daemon executor skips them, so work
  started in OpenCode is never executed twice. Quarterdeck shows them in the Agents view.
- **Reduced monitoring**: OpenCode gives you a terminal/TUI view. For dashboards, metrics, alert
  history, and project onboarding, use the Quarterdeck desktop app.
