# Agent Profiles Configuration

This document describes how Quarterdeck agent profiles work and how they're synchronized between OpenCode configuration and the Quarterdeck plugin.

## Single Source of Truth

**All agent profiles are defined in ONE place: `src/plugin/agents.ts`**

The OpenCode configuration (`.opencode/agents.jsonc`) is **automatically generated** from this source during build. This ensures:
- ✅ Changes only need to be made in one place
- ✅ No manual synchronization required
- ✅ OpenCode and Quarterdeck always use identical agent definitions
- ✅ Type-safe TypeScript source with compile-time validation

## Build Process

```
src/plugin/agents.ts  →  (build)  →  .opencode/agents.jsonc  →  (install:config)  →  ~/.config/opencode/agents.jsonc
     (SOURCE)                    (GENERATED)                          (INSTALLED)
```

1. **Build** (`npm run build`): Generates `.opencode/agents.jsonc` from `src/plugin/agents.ts`
2. **Install** (`npm run install:config`): Deploys generated config to `~/.config/opencode/agents.jsonc`

## Agent Roles

| Agent | Mode | Description |
|-------|------|-------------|
| **orchestrator** | primary | Default agent. Coordinates work, delegates to specialists, integrates results. |
| **coder** | all | Implements code changes precisely with tests in mind. |
| **explorer** | all | Read-only codebase exploration and evidence gathering. |
| **reviewer** | all | Reviews changes for bugs, regressions, and missing tests. |
| **quick** | primary | Fast, low-cost agent for small mechanical tasks. |
| **general** | all | General-purpose agent for tasks without project context. |

## Configuration Files

### Source of Truth: `src/plugin/agents.ts`

The canonical agent profile definitions live in `src/plugin/agents.ts` as TypeScript code. This file contains:
- System prompts for each agent
- Permission settings (edit, bash, webfetch)
- Mode settings (primary, all, subagent)
- Tool access controls (for plugin runtime)

**To change agent behavior, edit only this file.** Then run:
```bash
npm run build        # Generates .opencode/agents.jsonc
npm run install:config  # Deploys to ~/.config/opencode/
```

### Generated: `.opencode/agents.jsonc`

This file is **automatically generated** during build. Do not edit manually - changes will be overwritten.

### Installed: `~/.config/opencode/agents.jsonc`

Deployed via `npm run install:config`. This is what OpenCode reads at runtime.

### Plugin Runtime: `src/plugin/agents.ts`

The Quarterdeck plugin uses the same `AGENT_PROFILES` array at runtime via OpenCode's `agent.transform` hook. This ensures:
- Profiles are applied even if the config file is modified
- Plugin can enforce consistent behavior for daemon-managed tasks
- Task tracking and telemetry work correctly for each agent type

## Permission Model

Each agent has explicit permissions for three action types:

| Permission | Description |
|------------|-------------|
| `edit` | File editing (write, patch) |
| `bash` | Shell command execution |
| `webfetch` | Web search and fetching |

Permission effects:
- `allow` - Action is permitted
- `deny` - Action is blocked
- `ask` - Action requires user confirmation (not used by default profiles)

## Mode Settings

| Mode | Behavior |
|------|----------|
| `primary` | Agent appears in primary agent selection |
| `all` | Agent available for all contexts including subagents |
| `subagent` | Agent restricted to subagent/spawned sessions only |

## Updating Agent Profiles

To modify agent behavior:

1. **Edit the source**: Update `src/plugin/agents.ts` with new system prompts, permissions, or profiles
2. **Build**: Run `npm run build` to regenerate `.opencode/agents.jsonc`
3. **Install**: Run `npm run install:config` to deploy to global OpenCode config
4. **Restart OpenCode**: Reloads the new agent profiles
5. **Verify**: Both OpenCode and Quarterdeck-prompted agents will use the updated behavior

## Synchronization Guarantee

The build process generates `.opencode/agents.jsonc` **directly from** `src/plugin/agents.ts`. This ensures:
- Automatic synchronization - no manual updates needed
- No drift between config file and plugin runtime
- Both OpenCode and Quarterdeck sessions use identical agent definitions
- Single source of truth with type safety

## Troubleshooting

### Agents not appearing in OpenCode
1. Verify `~/.config/opencode/agents.jsonc` exists and is valid JSON
2. Run `npm run build` to regenerate the config
3. Run `npm run install:config` to deploy
4. Restart OpenCode to reload configuration
5. Check that agent names don't conflict with built-in agents

### Plugin agents differ from config agents
1. Verify `src/plugin/agents.ts` is the source (don't edit `.opencode/agents.jsonc` manually)
2. Run `npm run build && npm run install:config` to regenerate and deploy
3. Check plugin logs for errors during `agent.transform` registration

### Permission conflicts
The plugin merges permissions with host defaults. Host-level `.env` or global config `ask` rules take precedence over plugin `allow`/`deny` settings when both exist.

### Build fails to generate config
The generation script parses TypeScript source. If you change the `AGENT_PROFILES` structure, update `scripts/generate-agents-config.mjs` accordingly.
