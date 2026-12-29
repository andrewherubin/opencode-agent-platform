import type { RawModel, RawProvider } from "../../src/core/types.js";

export function miniInventory(): { models: RawModel[]; providers: RawProvider[] } {
  const zero = { input: 0, output: 0, cache: { read: 0, write: 0 } };
  const free = (providerID: string, id: string, name: string, context = 200_000, input = ["text", "image"]): RawModel => ({
    id,
    providerID,
    name,
    cost: [{ ...zero }],
    limit: { context, output: 32_000 },
    capabilities: { tools: true, input, output: ["text"] },
    status: "active",
    enabled: true,
  });
  const providers: RawProvider[] = [
    { id: "mockfree", name: "Mock Free", activation: "enabled", settings: { baseURL: "http://127.0.0.1:4998/v1" } },
    { id: "mockpaid", name: "Mock Paid", activation: "enabled", settings: { baseURL: "http://127.0.0.1:4999/v1" } },
    { id: "openrouter", name: "OpenRouter", activation: "enabled", settings: { baseURL: "https://openrouter.ai/api/v1" } },
    { id: "opencode-go", name: "OpenCode Go", activation: "enabled", settings: {} },
    { id: "lmstudio", name: "LM Studio", activation: "enabled", settings: { baseURL: "http://127.0.0.1:1234/v1" } },
  ];
  const models: RawModel[] = [
    free("mockfree", "alpha", "DeepSeek V4.1 Coder Free", 200_000),
    free("mockfree", "beta", "Flint Lightning Explore Free", 262_144),
    free("mockfree", "gamma", "GLM-5.3 Free", 1_000_000),
    free("mockfree", "acme/omega", "Gemini Flash Explore Free", 1_000_000),
    free("openrouter", "z-ai/glm-5.3:free", "GLM 5.3 (free)", 1_048_576, ["text"]),
    {
      id: "anthropic/claude-sonnet-4.5",
      providerID: "openrouter",
      name: "Claude Sonnet 4.5",
      cost: [{ input: 3, output: 15, cache: { read: 0, write: 0 } }],
      limit: { context: 1_000_000, output: 32_000 },
      capabilities: { tools: true, input: ["text", "image"], output: ["text"] },
      status: "active",
      enabled: true,
    },
    {
      id: "beam-contributor",
      providerID: "opencode-go",
      name: "Beam Contributor",
      cost: [{ ...zero }],
      limit: { context: 1_048_576, output: 131_072 },
      capabilities: { tools: true, input: ["text"], output: ["text"] },
      status: "active",
      enabled: true,
    },
    {
      id: "kimi-k3.2-flash",
      providerID: "opencode-go",
      name: "Kimi K3.2 Flash",
      cost: [{ input: 0.3, output: 1.2, cache: { read: 0, write: 0 } }],
      limit: { context: 1_048_576, output: 32_000 },
      capabilities: { tools: true, input: ["text", "image"], output: ["text"] },
      status: "active",
      enabled: true,
    },
    {
      id: "qwen/qwen3-1.7b",
      providerID: "lmstudio",
      name: "Qwen3 1.7B",
      cost: [],
      limit: { context: 8192, output: 32_000 },
      capabilities: { tools: true, input: ["text"], output: ["text"] },
      status: "active",
      enabled: true,
    },
    {
      id: "expensive",
      providerID: "mockpaid",
      name: "Genius Ultra Pro Max",
      cost: [{ input: 10, output: 30, cache: { read: 0, write: 0 } }],
      limit: { context: 1_000_000, output: 32_000 },
      capabilities: { tools: true, input: ["text", "image"], output: ["text"] },
      status: "active",
      enabled: true,
    },
  ];
  return { models, providers };
}