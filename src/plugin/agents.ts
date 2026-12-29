/** Minimal agent profile constants for the plugin layer. */

export interface AgentProfile {
  name: string;
  description?: string;
}

export const AGENT_PROFILES: Record<string, AgentProfile> = {
  build: { name: "build", description: "Primary coding agent." },
  explore: { name: "explore", description: "Read-only exploration agent." },
  plan: { name: "plan", description: "Planning/reasoning agent." },
  general: { name: "general", description: "General-purpose subagent." },
};

export function agentProfile(name: string | undefined): AgentProfile | undefined {
  if (!name) return undefined;
  return AGENT_PROFILES[name.trim().toLowerCase()];
}