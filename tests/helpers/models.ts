import type { RawModel, RawProvider } from "../../src/core/types.js";

const zero = { input: 0, output: 0, cache: { read: 0, write: 0 } };

function model(
  providerID: string,
  id: string,
  name: string,
  options: {
    cost?: { input: number; output: number } | null;
    context?: number;
    output?: number;
    input?: string[];
    tools?: boolean;
    status?: string;
    enabled?: boolean;
    type?: string;
  } = {},
): RawModel {
  const cost = options.cost === null ? [] : [{ ...(options.cost ?? zero), cache: { read: 0, write: 0 } }];
  return {
    id,
    providerID,
    name,
    cost,
    limit: { context: options.context ?? 200_000, output: options.output ?? 32_000 },
    capabilities: { tools: options.tools ?? true, input: options.input ?? ["text"], output: ["text"] },
    status: options.status ?? "active",
    enabled: options.enabled ?? true,
    type: options.type ?? "chat",
  };
}

/** Representative slice of a real OpenCode inventory (names, costs and limits copied from 2.6.7). */
export function sampleInventory(): { models: RawModel[]; providers: RawProvider[] } {
  const providers: RawProvider[] = [
    { id: "opencode", name: "OpenCode", activation: "enabled", settings: {} },
    { id: "opencode-go", name: "OpenCode Go", activation: "enabled", settings: {} },
    { id: "openrouter", name: "OpenRouter", activation: "enabled", settings: { baseURL: "https://openrouter.ai/api/v1" } },
    { id: "lmstudio", name: "LM Studio", activation: "enabled", settings: { baseURL: "http://127.0.0.1:1234/v1" } },
    { id: "acme", name: "Acme Cloud", activation: "enabled", settings: { baseURL: "https://acme.example/v1" } },
    { id: "off", name: "Disabled", activation: "disabled", settings: {} },
  ];
  const models: RawModel[] = [
    model("opencode", "deepseek-v4.1-flash-free", "DeepSeek V4.1 Flash 1214 Free", { context: 200_000, input: ["text", "image"] }),
    model("opencode", "muse-ember-1.1-free", "Muse Ember 1.1 Free", { context: 1_048_576, input: ["text", "image", "video", "pdf"] }),
    model("opencode", "flint-v1.1-free", "Flint 1.1 Free", { context: 262_144 }),
    model("opencode", "hy4-flash-free", "Hy4.1 flash Free", { context: 1_048_576, input: ["text", "image"] }),
    model("opencode", "iceman-free", "Iceman Free", { context: 262_144 }),
    model("opencode", "nemotron-3.5-super-vl-free", "Nemotron 3.5 Super VL Free", { context: 1_048_576 }),
    model("opencode", "mimo-v2.6-flash-free", "MiMo-V2.6-Flash Free", { context: 200_000, input: ["text", "image", "audio", "video"] }),
    model("opencode", "nemotron-3.5-lightning-free", "Nemotron 3.5 Lightning Free", { context: 262_144 }),
    model("opencode", "big-pickle", "Big Pickle", { context: 200_000 }),

    model("opencode-go", "beam-contributor", "Beam Contributor", { context: 1_048_576, output: 131_072 }),
    model("opencode-go", "iceman-contributor-free", "Iceman Contributor Free", { context: 262_144 }),
    model("opencode-go", "subq-savant-1.5", "SubQ Savant 1.5", { cost: { input: 0.1, output: 0.5 }, context: 4_194_304, input: ["text", "image", "pdf"] }),
    model("opencode-go", "kimi-k3.2-flash", "Kimi K3.2 Flash", { cost: { input: 0.3, output: 1.2 }, context: 1_048_576, input: ["text", "image", "video"] }),
    model("opencode-go", "deepseek-v4.1-flash", "DeepSeek V4.1 Flash 1214", { cost: { input: 0.15, output: 0.6 }, context: 1_000_000, input: ["text", "image"] }),
    model("opencode-go", "glm-5.4", "GLM 5.4", { cost: { input: 1.4, output: 4.4 }, context: 1_000_000, input: ["text", "image", "pdf"] }),
    model("opencode-go", "minimax-m4", "MiniMax M4", { cost: { input: 0.8, output: 3.1 }, context: 1_000_000, input: ["text", "image", "video"] }),

    model("openrouter", "z-ai/glm-5.3:free", "GLM 5.3 (free)", { context: 1_048_576 }),
    model("openrouter", "nvidia/nemotron-3.5-lightning:free", "Nemotron 3.5 Lightning (free)", { context: 1_000_000 }),
    model("openrouter", "nvidia/nemotron-3.5-super-vl:free", "Nemotron 3.5 Super VL (free)", { context: 1_000_000 }),
    model("openrouter", "google/gemma-4-31b-it:free", "Gemma 4 31B (free)", { context: 262_144 }),
    model("openrouter", "openrouter/free", "Free Models Router", { context: 200_000 }),
    model("openrouter", "openrouter/auto", "Auto Router", { context: 2_000_000 }),
    model("openrouter", "openrouter/fusion", "Fusion Router", { context: 2_000_000 }),
    model("openrouter", "openrouter/pareto-code", "Pareto Code Router", { context: 2_000_000 }),
    model("openrouter", "anthropic/claude-sonnet-4.5", "Claude Sonnet 4.5", { cost: { input: 3, output: 15 }, context: 1_000_000, input: ["text", "image", "pdf"] }),
    model("openrouter", "openai/gpt-5", "GPT-5", { cost: { input: 1.25, output: 10 }, context: 400_000, input: ["text", "image"] }),

    model("lmstudio", "qwen/qwen3-1.7b", "Qwen3 1.7B", { cost: null, context: 8192, output: 32_000 }),

    model("acme", "omega", "Acme Coder Free", { context: 200_000 }),
    model("acme", "paid-pro", "Acme Pro", { cost: { input: 5, output: 15 }, context: 200_000 }),

    model("opencode", "disabled-model", "Disabled Free", { enabled: false }),
    model("opencode", "deprecated-model", "Old Model", { status: "deprecated" }),
    model("opencode", "no-tools", "No Tools", { tools: false }),
    model("opencode", "embedding", "Embedding", { type: "embedding" }),
    model("off", "hidden", "Hidden Free"),
  ];
  return { models, providers };
}
