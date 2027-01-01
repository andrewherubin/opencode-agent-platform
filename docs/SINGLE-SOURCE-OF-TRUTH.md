# Single Source of Truth: Agent Profiles

## Problem Solved

**Before:** Agent profiles existed in TWO places that needed manual synchronization:
- `src/plugin/agents.ts` (Quarterdeck plugin runtime)
- `.opencode/agents.jsonc` (OpenCode config)

**After:** Agent profiles exist in ONE place:
- `src/plugin/agents.ts` ← **THE source**
- `.opencode/agents.jsonc` ← **auto-generated during build**

## How It Works

```
┌─────────────────────────┐
│  src/plugin/agents.ts   │  ← Edit here only (TypeScript)
│  (AGENT_PROFILES array) │
└───────────┬─────────────┘
            │
            │ npm run build
            ▼
┌─────────────────────────┐
│  .opencode/agents.jsonc │  ← Generated (don't edit)
└───────────┬─────────────┘
            │
            │ npm run install:config
            ▼
┌─────────────────────────────┐
│ ~/.config/opencode/agents.  │  ← OpenCode reads this
│            jsonc            │
└─────────────────────────────┘
```

## Workflow

1. **Edit** `src/plugin/agents.ts` to change agent behavior
2. **Build** `npm run build` - generates `.opencode/agents.jsonc`
3. **Install** `npm run install:config` - deploys to OpenCode config
4. **Restart** OpenCode to pick up changes

## Files Changed

| File | Purpose | Edit? |
|------|---------|-------|
| `src/plugin/agents.ts` | **Source of truth** | ✅ YES |
| `.opencode/agents.jsonc` | Generated config | ❌ NO (auto-generated) |
| `scripts/generate-agents-config.mjs` | Parser/generator | ❌ NO (unless AGENT_PROFILES structure changes) |
| `scripts/build.mjs` | Build script | ❌ NO |
| `scripts/install-config.mjs` | Deploy script | ❌ NO |

## Verification

Both OpenCode-prompted and Quarterdeck-prompted agents now use **identical**:
- System prompts
- Permission settings (edit, bash, webfetch)
- Mode settings (primary, all, subagent)

No manual synchronization needed!
