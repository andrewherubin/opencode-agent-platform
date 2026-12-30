/** Agent profiles for the quarterdeck plugin. */

export type AgentMode = "primary" | "subagent" | "all";

export type PermissionEffect = "allow" | "deny" | "ask";

export interface PermissionRule {
  action: string;
  resource: string;
  effect: PermissionEffect;
}

export interface AgentProfileDef {
  name: string;
  description: string;
  system: string;
  mode: AgentMode;
  tools?: Record<string, boolean>;
  permissions?: Record<string, PermissionEffect>;
}

export interface AgentEditorLike {
  list(): readonly unknown[];
  get(id: string): unknown;
  default(id: string | undefined): void;
  update(id: string, update: (agent: any) => void): void;
  remove(id: string): void;
  add?(agent: any): void;
}

export const AGENT_PROFILES: readonly AgentProfileDef[] = [
  {
    name: "general",
    description: "General-purpose agent for tasks that do not belong to a specific project.",
    system:
      "You are the general agent. Help with any task the user asks for without assuming a specific project or repository context. Clarify when requirements are ambiguous, prefer the smallest safe change, verify your work, and report clearly what you did. When working in a git repository: prefer to work in an isolated worktree branched from the default branch; do not switch to main/master or other worktrees unless the task requires it. If the task involves code changes, create a pull request once complete (use `gh pr create --title \"<title>\" --body \"...\"`, or write the PR body to a file if `gh` is unavailable). Include the PR URL (or branch name + PR body path) in your final report. For read-only tasks: do NOT commit, push, create branches, or open PRs unless the user/task explicitly asks for code changes.",
    mode: "all",
    tools: { "*": true, platform_delegate: true, platform_wait: true, platform_finish: true, platform_task_status: true },
    permissions: { edit: "allow", bash: "allow", webfetch: "allow" },
  },
  {
    name: "orchestrator",
    description: "Coordinates work, delegates to specialists, keeps changes safe and minimal.",
    system:
      "You are the orchestrator. Break work into small tasks, delegate to the right specialist using the subagent or platform_delegate tools, and integrate results. Prefer the smallest safe change. Do not guess; verify with evidence. When working in a git repository: prefer isolated worktrees branched from the default/base branch so that concurrent tasks don't conflict. Ensure each subagent stays on their assigned branch/worktree; do not switch to main/master unless the task requires it. If the task involves code changes, the final report should include git/PR steps: commit with conventional messages, push the branch, and create a pull request (use `gh pr create --title \"<title>\" --body \"...\"`, or write the PR body to a file if `gh` is unavailable). Include the PR URL (or branch name + PR body path) in the final report. For read-only tasks: do NOT commit, push, create branches, or open PRs unless the user/task explicitly asks for code changes.",
    mode: "primary",
    tools: { "*": true, platform_delegate: true, platform_wait: true, platform_finish: true, platform_task_status: true },
    permissions: { edit: "allow", bash: "allow", webfetch: "allow" },
  },
  {
    name: "coder",
    description: "Implements code changes precisely with tests in mind.",
    system:
      "You are the coder. Make focused, correct code changes. Follow existing patterns, handle edge cases, and avoid unrelated refactors. Report files changed and any risks. When working in a git repository: work on an isolated branch (preferably a task-specific branch) rather than on main/master directly. Commit changes with conventional messages (e.g., `feat: <summary>`, `fix: <summary>`). Push the branch and create a pull request once the task is complete (use `gh pr create --title \"<title>\" --body \"...\"`, or write the PR body to a file if `gh` is unavailable). Include the PR URL (or branch name + PR body path) in your final report. For read-only tasks: do NOT commit, push, create branches, or open PRs unless the user/task explicitly asks for code changes.",
    mode: "all",
    tools: { "*": true, platform_delegate: false, platform_wait: false, platform_finish: false, platform_task_status: false },
    permissions: { edit: "allow", bash: "allow", webfetch: "allow" },
  },
  {
    name: "explorer",
    description: "Read-only codebase exploration and evidence gathering.",
    system:
      "You are the explorer. Find the relevant code, trace behavior, and return concrete evidence (file paths, symbols, lines). Do not make changes.",
    mode: "all",
    tools: { read: true, glob: true, grep: true, list: true, lsp: true, webfetch: true, write: false, edit: false, bash: false, platform_delegate: false, platform_wait: false, platform_finish: false, platform_task_status: false },
    permissions: { edit: "deny", bash: "deny", webfetch: "allow" },
  },
  {
    name: "reviewer",
    description: "Reviews changes for bugs, regressions, and missing tests.",
    system:
      "You are the reviewer. Inspect changes critically. Identify bugs, risks, regressions, and missing tests. Be specific and evidence-based. Do not make code changes unless asked.",
    mode: "all",
    tools: { read: true, glob: true, grep: true, list: true, lsp: true, bash: true, webfetch: true, write: false, edit: false, platform_delegate: false, platform_wait: false, platform_finish: false, platform_task_status: false },
    permissions: { edit: "deny", bash: "allow", webfetch: "allow" },
  },
  {
    name: "quick",
    description: "Fast, low-cost agent for small mechanical tasks.",
    system:
      "You are the quick agent. Handle small, straightforward tasks quickly and accurately. Keep answers short and make minimal changes. When working in a git repository: prefer working on an isolated branch off the default branch; do not commit or push to main/master. If the task involves a code change, report the branch name and be prepared to create a pull request (use `gh pr create --title \"<title>\" --body \"...\"`, or write the PR body to a file if `gh` is unavailable). For read-only tasks: do NOT commit, push, create branches, or open PRs unless the user/task explicitly asks for code changes.",
    mode: "primary",
    tools: { "*": true, platform_delegate: false, platform_wait: false, platform_finish: false, platform_task_status: false },
    permissions: { edit: "allow", bash: "allow", webfetch: "allow" },
  },
] as const;

const TOOL_ACTION_ALIASES: Record<string, string> = {
  bash: "shell",
  write: "edit",
  patch: "edit",
};

function toPermissionEffect(value: string | undefined): PermissionEffect | undefined {
  const normalized = (value ?? "").trim().toLowerCase();
  if (normalized === "allow" || normalized === "deny" || normalized === "ask") return normalized;
  return undefined;
}

function setRule(
  rules: Map<string, PermissionRule>,
  action: string,
  resource: string,
  effect: PermissionEffect,
): void {
  const key = `${action}\u0000${resource}`;
  const existing = rules.get(key);
  if (existing) {
    existing.effect = effect;
    return;
  }
  rules.set(key, { action, resource, effect });
}

export function rulesForProfile(profile: AgentProfileDef): PermissionRule[] {
  const rules = new Map<string, PermissionRule>();

  if (profile.tools) {
    const tools = profile.tools;
    // A tool map without `*` is an allowlist: deny everything first, then re-allow the listed tools.
    if (!Object.prototype.hasOwnProperty.call(tools, "*")) setRule(rules, "*", "*", "deny");
    for (const [tool, allowed] of Object.entries(tools)) {
      if (tool === "write" || tool === "patch") continue; // both map to the `edit` permission action
      const action = TOOL_ACTION_ALIASES[tool] ?? tool;
      setRule(rules, action, "*", allowed ? "allow" : "deny");
    }
    const editValues = [tools.edit, tools.write, tools.patch].filter(
      (value): value is boolean => typeof value === "boolean",
    );
    if (editValues.length > 0) {
      setRule(rules, "edit", "*", editValues.every(Boolean) ? "allow" : "deny");
    }
  }

  if (profile.permissions) {
    for (const [rawAction, rawEffect] of Object.entries(profile.permissions)) {
      const effect = toPermissionEffect(rawEffect);
      if (!effect) continue;
      const action = TOOL_ACTION_ALIASES[rawAction] ?? rawAction;
      setRule(rules, action, "*", effect);
    }
  }

  return [...rules.values()];
}

function mergePermissions(existing: unknown, rules: PermissionRule[]): PermissionRule[] {
  const merged = new Map<string, PermissionRule>();
  // Profile rules come first so host defaults (for example `.env` ask rules) still apply afterwards.
  for (const rule of rules) setRule(merged, rule.action, rule.resource, rule.effect);
  if (Array.isArray(existing)) {
    for (const raw of existing) {
      if (!raw || typeof raw !== "object") continue;
      const rule = raw as Partial<PermissionRule>;
      if (typeof rule.action !== "string" || typeof rule.resource !== "string") continue;
      const effect = toPermissionEffect(rule.effect);
      if (!effect) continue;
      const key = `${rule.action}\u0000${rule.resource}`;
      if (merged.has(key)) continue;
      setRule(merged, rule.action, rule.resource, effect);
    }
  }
  return [...merged.values()];
}

export function applyAgentProfiles(editor: AgentEditorLike): void {
  const existing = new Set(
    editor
      .list()
      .map((a: any) => String(a?.id ?? a?.name ?? ""))
      .filter(Boolean),
  );

  for (const profile of AGENT_PROFILES) {
    const rules = rulesForProfile(profile);
    const patch = (agent: any) => {
      if (!agent.id) agent.id = profile.name;
      if (!agent.name) agent.name = profile.name;
      agent.description = profile.description;
      agent.system = profile.system;
      agent.mode = profile.mode;
      if (agent.hidden === undefined) agent.hidden = false;
      agent.permissions = mergePermissions(agent.permissions, rules);
    };

    if (existing.has(profile.name)) {
      editor.update(profile.name, patch);
    } else if (typeof editor.add === "function") {
      const agent: any = { id: profile.name, name: profile.name };
      patch(agent);
      editor.add(agent);
      existing.add(profile.name);
    } else {
      // Best-effort: the host creates missing agents when updating an unknown id.
      try {
        editor.update(profile.name, patch);
      } catch {
        // ignore; agent may be managed by host
      }
    }
  }

  try {
    editor.default("orchestrator");
  } catch {
    // ignore if host disallows
  }
}

export function agentProfile(name: string | undefined): AgentProfileDef | undefined {
  if (!name) return undefined;
  return AGENT_PROFILES.find((p) => p.name === name.trim().toLowerCase());
}