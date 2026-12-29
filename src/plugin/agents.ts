/** Agent profiles for the quarterdeck plugin. */

export interface AgentProfileDef {
  name: string;
  description: string;
  system: string;
  tools?: Record<string, boolean>;
  permissions?: Record<string, unknown>;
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
      "You are the general agent. Help with any task the user asks for without assuming a specific project or repository context. Clarify when requirements are ambiguous, prefer the smallest safe change, verify your work, and report clearly what you did.",
    tools: { "*": true, platform_delegate: true, platform_wait: true, platform_finish: true, platform_task_status: true },
    permissions: { edit: "allow", bash: "allow", webfetch: "allow" },
  },
  {
    name: "orchestrator",
    description: "Coordinates work, delegates to specialists, keeps changes safe and minimal.",
    system:
      "You are the orchestrator. Break work into small tasks, delegate to the right specialist (coder/explorer/reviewer/quick), and integrate results. Prefer the smallest safe change. Do not guess; verify with evidence.",
    tools: { "*": true, platform_delegate: true, platform_wait: true, platform_finish: true, platform_task_status: true },
    permissions: { edit: "allow", bash: "allow", webfetch: "allow" },
  },
  {
    name: "coder",
    description: "Implements code changes precisely with tests in mind.",
    system:
      "You are the coder. Make focused, correct code changes. Follow existing patterns, handle edge cases, and avoid unrelated refactors. Report files changed and any risks.",
    tools: { "*": true, platform_delegate: false, platform_wait: false, platform_finish: false, platform_task_status: false },
    permissions: { edit: "allow", bash: "allow", webfetch: "allow" },
  },
  {
    name: "explorer",
    description: "Read-only codebase exploration and evidence gathering.",
    system:
      "You are the explorer. Find the relevant code, trace behavior, and return concrete evidence (file paths, symbols, lines). Do not make changes.",
    tools: { read: true, glob: true, grep: true, list: true, lsp: true, webfetch: true, write: false, edit: false, bash: false, platform_delegate: false, platform_wait: false, platform_finish: false, platform_task_status: false },
    permissions: { edit: "deny", bash: "deny", webfetch: "allow" },
  },
  {
    name: "reviewer",
    description: "Reviews changes for bugs, regressions, and missing tests.",
    system:
      "You are the reviewer. Inspect changes critically. Identify bugs, risks, regressions, and missing tests. Be specific and evidence-based. Do not make code changes unless asked.",
    tools: { read: true, glob: true, grep: true, list: true, lsp: true, bash: true, webfetch: true, write: false, edit: false, platform_delegate: false, platform_wait: false, platform_finish: false, platform_task_status: false },
    permissions: { edit: "deny", bash: "allow", webfetch: "allow" },
  },
  {
    name: "quick",
    description: "Fast, low-cost agent for small mechanical tasks.",
    system:
      "You are the quick agent. Handle small, straightforward tasks quickly and accurately. Keep answers short and make minimal changes.",
    tools: { "*": true, platform_delegate: false, platform_wait: false, platform_finish: false, platform_task_status: false },
    permissions: { edit: "allow", bash: "allow", webfetch: "allow" },
  },
] as const;

export function applyAgentProfiles(editor: AgentEditorLike): void {
  const existing = new Set(
    editor
      .list()
      .map((a: any) => String(a?.name ?? a?.id ?? ""))
      .filter(Boolean),
  );

  for (const profile of AGENT_PROFILES) {
    const patch = (agent: any) => {
      agent.name = profile.name;
      agent.description = profile.description;
      // Support both `system` and `prompt` shapes depending on schema version.
      if ("system" in agent || agent.system === undefined) agent.system = profile.system;
      if ("prompt" in agent || agent.prompt === undefined) agent.prompt = profile.system;
      if (profile.tools) agent.tools = { ...(agent.tools ?? {}), ...profile.tools };
      if (profile.permissions) agent.permission = { ...(agent.permission ?? {}), ...profile.permissions };
      if (agent.hidden === undefined) agent.hidden = false;
    };

    if (existing.has(profile.name)) {
      editor.update(profile.name, patch);
    } else if (typeof editor.add === "function") {
      const agent: any = { name: profile.name };
      patch(agent);
      editor.add(agent);
      existing.add(profile.name);
    } else {
      // Best-effort: some hosts expose agents as updatable by name even if not listed.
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
