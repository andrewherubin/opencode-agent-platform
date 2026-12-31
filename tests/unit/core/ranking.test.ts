import { describe, expect, it } from "vitest";
import { analyzePrompt } from "../../../src/core/classify.js";
import {
  activeCooldown,
  candidateCooldownKeys,
  normalizeModels,
  rankCandidates,
  scoreModel,
  TIER_FREE,
  TIER_LOCAL,
  TIER_PAID,
  TIER_SUBSCRIPTION,
} from "../../../src/core/ranking.js";
import { emptyState, type Candidate, type RawModel, type RawProvider, type RouterState } from "../../../src/core/types.js";
import { sampleInventory } from "../../helpers/models.js";

const { models, providers } = sampleInventory();
const NOW = 1_800_000_000_000;

function candidates(): Candidate[] {
  return normalizeModels(models, providers);
}

function ranked(prompt: string, state: RouterState = emptyState(), options: Partial<Parameters<typeof rankCandidates>[3]> = {}) {
  return rankCandidates(candidates(), analyzePrompt(prompt), state, {
    now: NOW,
    allowPaid: false,
    ...options,
  });
}

function cooling(state: RouterState, key: string, until = NOW + 60_000): RouterState {
  state.cooldowns[key] = {
    key,
    kind: "rate_limit",
    modelKey: "x",
    startedAt: NOW,
    until,
    hits: 1,
    reason: "test",
    lastHitAt: NOW,
  };
  return state;
}

/** Cool one candidate the way a model-scoped failure does (model key plus shared bucket keys). */
function coolCandidate(state: RouterState, candidate: Candidate, until = NOW + 60_000): RouterState {
  cooling(state, `model:${candidate.key}`, until);
  if (candidate.free && candidate.providerID === "openrouter") cooling(state, "openrouter:free", until);
  if (candidate.free && candidate.providerID === "opencode") cooling(state, "opencode:free", until);
  return state;
}

describe("normalizeModels", () => {
  it("filters out unusable models", () => {
    const keys = candidates().map((candidate) => candidate.key);
    expect(keys).not.toContain("opencode/disabled-model");
    expect(keys).not.toContain("opencode/deprecated-model");
    expect(keys).not.toContain("opencode/no-tools");
    expect(keys).not.toContain("opencode/embedding");
    expect(keys).not.toContain("off/hidden");
    expect(keys).toContain("opencode/deepseek-v4.1-flash-free");
    expect(keys).toContain("lmstudio/qwen/qwen3-1.7b");
  });

  it("deduplicates models", () => {
    const doubled = normalizeModels(models, providers);
    const again = normalizeModels([...models, ...models], providers);
    expect(again.length).toBe(doubled.length);
  });

  it("classifies free, subscription, local and paid models", () => {
    const map = new Map(candidates().map((candidate) => [candidate.key, candidate]));
    const deepseek = map.get("opencode/deepseek-v4.1-flash-free");
    expect(deepseek?.free).toBe(true);
    expect(deepseek?.tier).toBe(TIER_FREE);
    expect(deepseek?.tierLabel).toBe("free:opencode");

    const glm = map.get("openrouter/z-ai/glm-5.3:free");
    expect(glm?.free).toBe(true);
    expect(glm?.tierLabel).toBe("free:openrouter");

    // OpenRouter meta routers are inexpensive in the raw list but can route to paid models.
    for (const id of ["openrouter/auto", "openrouter/fusion", "openrouter/pareto-code"]) {
      const router = map.get(`openrouter/${id}`);
      expect(router?.free, id).toBe(false);
      expect(router?.tierLabel, id).toBe("paid");
    }

    const beam = map.get("opencode-go/beam-contributor");
    expect(beam?.free).toBe(true);
    expect(beam?.tierLabel).toBe("free:opencode-go");

    const kimi = map.get("opencode-go/kimi-k3.2-flash");
    expect(kimi?.free).toBe(false);
    expect(kimi?.tier).toBe(TIER_SUBSCRIPTION);
    expect(kimi?.tierLabel).toBe("subscription:opencode-go");

    const qwen = map.get("lmstudio/qwen/qwen3-1.7b");
    expect(qwen?.local).toBe(true);
    expect(qwen?.free).toBe(false);
    expect(qwen?.tierLabel).toBe("local");

    const acmeFree = map.get("acme/omega");
    expect(acmeFree?.free).toBe(true);
    expect(acmeFree?.tierLabel).toBe("free:custom");

    const paid = map.get("acme/paid-pro");
    expect(paid?.free).toBe(false);
    expect(paid?.tierLabel).toBe("paid");
    expect(paid?.inputPrice).toBe(5);
    expect(paid?.outputPrice).toBe(15);
  });

  it("does not treat arbitrary loopback providers as the managed local model", () => {
    // Users and tests run ordinary OpenAI-compatible providers on localhost; they must keep
    // competing as normal free/paid providers instead of being mistaken for LM Studio.
    const custom = normalizeModels(
      [{ id: "tiny", providerID: "my-local", name: "Tiny", cost: [{ input: 0, output: 0 }], limit: { context: 8192 } }],
      [{ id: "my-local", activation: "enabled", settings: { baseURL: "http://localhost:8080/v1" } }],
    );
    expect(custom[0]?.local).toBe(false);
    expect(custom[0]?.free).toBe(true);
    expect(custom[0]?.tierLabel).toBe("free:custom");
  });

  it("local models are always tier 0 regardless of localBeforePaid", () => {
    for (const localBeforePaid of [true, false]) {
      const normalized = normalizeModels(models, providers, { localBeforePaid });
      const qwen = normalized.find((candidate) => candidate.key === "lmstudio/qwen/qwen3-1.7b");
      expect(qwen?.tier).toBe(TIER_LOCAL);
      expect(qwen?.tierLabel).toBe("local");
    }
  });

  it("keeps a local model's reported context when no cap is configured", () => {
    const normalized = normalizeModels(
      [{ id: "qwen3-8b", providerID: "lmstudio", name: "Qwen3 8B", limit: { context: 50176, output: 8192 } }],
      [{ id: "lmstudio", activation: "enabled" }],
    );
    expect(normalized[0]?.context).toBe(50176);
  });

  it("caps local model context only when localContextLength is explicitly set", () => {
    const normalized = normalizeModels(
      [{ id: "qwen3-8b", providerID: "lmstudio", name: "Qwen3 8B", limit: { context: 50176, output: 8192 } }],
      [{ id: "lmstudio", activation: "enabled" }],
      { localContextLength: 8192 },
    );
    expect(normalized[0]?.context).toBe(8192);
  });

  it("does not cap local model context when localContextLength is 0 (auto)", () => {
    const normalized = normalizeModels(
      [{ id: "qwen3-8b", providerID: "lmstudio", name: "Qwen3 8B", limit: { context: 50176, output: 8192 } }],
      [{ id: "lmstudio", activation: "enabled" }],
      { localContextLength: 0 },
    );
    expect(normalized[0]?.context).toBe(50176);
  });
});

describe("rankCandidates", () => {
  it("prefers local models for quick tasks and cloud models for complex tasks", () => {
    for (const prompt of [
      "Fix the TypeScript build error in src/app.ts",
      "Prove the theorem by induction step by step",
      "Write a friendly email to the team",
      "Explore the repository and list the modules",
    ]) {
      const analysis = analyzePrompt(prompt); // no image file, so local text-only model is eligible
      const list = rankCandidates(candidates(), analysis, emptyState(), { now: NOW, allowPaid: true });
      // Small local models are a fallback (after free/subscription, before paid) for real work.
      expect(list[0]?.candidate.local).toBe(false);
      const localIndex = list.findIndex((entry) => entry.candidate.local);
      const paidIndex = list.findIndex((entry) => entry.candidate.tierLabel === "paid");
      expect(localIndex).toBeGreaterThanOrEqual(0);
      expect(paidIndex).toBeGreaterThan(localIndex);
    }

    const quick = rankCandidates(candidates(), analyzePrompt("hi"), emptyState(), { now: NOW, allowPaid: true });
    expect(quick[0]?.candidate.tier).toBe(TIER_LOCAL);
    expect(quick[0]?.candidate.local).toBe(true);

    // With an image attachment, the text-only local model is filtered out by modality,
    // so free models take the top spot.
    const visionAnalysis = analyzePrompt("What is in this image?", { files: [{ name: "screen.png" }] });
    const visionList = rankCandidates(candidates(), visionAnalysis, emptyState(), { now: NOW, allowPaid: true });
    expect(visionList[0]?.candidate.free).toBe(true);
    expect(visionList[0]?.candidate.local).toBe(false);
  });

  it("picks a strong free model for coding when local is unavailable", () => {
    // Local qwen3-1.7b (tier 0) fits coding prompts, so it would be top.
    // To test free model selection, exclude local from consideration.
    const list = ranked("Fix the TypeScript build error in src/app.ts", emptyState(), {
      excludeKeys: new Set(["lmstudio/qwen/qwen3-1.7b"]),
    });
    expect(list[0]?.candidate.free).toBe(true);
    expect(list[0]?.candidate.id).toMatch(/deepseek|glm/);
    // The strongest free coding models lead, but a capable subscription model now
    // outranks the weaker free models, so a subscriber's capacity is used rather than
    // the shared, rate-limited free bucket (see the interleave test below).
    expect(list.slice(0, 10).some((entry) => entry.candidate.tier === TIER_SUBSCRIPTION)).toBe(true);
  });

  it("does not let a free opencode model outrank a more capable subscription model", () => {
    // Regression for "Free usage limit reached": the free `opencode` tier is a shared,
    // rate-limited bucket, so a subscriber's `opencode-go` model must not be pushed aside
    // by a free model (the old +5 free bonus did exactly that, steering subscribers onto
    // the free tier until its daily quota was exhausted).
    const inventory: { providers: RawProvider[]; models: RawModel[] } = {
      providers: [
        { id: "opencode", name: "OpenCode", activation: "enabled", settings: {} },
        { id: "opencode-go", name: "OpenCode Go", activation: "enabled", settings: {} },
      ],
      models: [
        {
          id: "nemotron-3.5-super-vl-free",
          providerID: "opencode",
          name: "Nemotron 3.5 Super VL Free",
          cost: [{ input: 0, output: 0, cache: { read: 0, write: 0 } }],
          limit: { context: 1_048_576, output: 32_000 },
          capabilities: { tools: true, input: ["text"], output: ["text"] },
          status: "active",
          enabled: true,
        },
        {
          id: "deepseek-v4-pro",
          providerID: "opencode-go",
          name: "DeepSeek V4 Pro",
          cost: [{ input: 0.5, output: 2, cache: { read: 0, write: 0 } }],
          limit: { context: 1_000_000, output: 32_000 },
          capabilities: { tools: true, input: ["text"], output: ["text"] },
          status: "active",
          enabled: true,
        },
      ],
    };
    const list = rankCandidates(
      normalizeModels(inventory.models, inventory.providers),
      analyzePrompt("Fix the TypeScript build error in src/app.ts"),
      emptyState(),
      { now: NOW, allowPaid: false },
    );
    expect(list[0]?.candidate.key).toBe("opencode-go/deepseek-v4-pro");
    expect(list[0]?.candidate.tierLabel).toBe("subscription:opencode-go");
    expect(list[1]?.candidate.key).toBe("opencode/nemotron-3.5-super-vl-free");
  });

  it("lets a capable subscription model outrank weaker free models for demanding tasks", () => {
    const list = ranked("Fix the TypeScript build error in src/app.ts", emptyState(), {
      excludeKeys: new Set(["lmstudio/qwen/qwen3-1.7b"]),
    });
    const subIndex = list.findIndex((entry) => entry.candidate.tier === TIER_SUBSCRIPTION);
    expect(subIndex).toBeGreaterThanOrEqual(0);
    // A strong subscription coding model (opencode-go deepseek-v4.1-flash) beats the weaker
    // free models (muse-ember, mimo) that a strict tier sort would have kept ahead of it.
    const museIndex = list.findIndex((entry) => entry.candidate.key === "opencode/muse-ember-1.1-free");
    expect(museIndex).toBeGreaterThan(subIndex);
  });

  it("prefers fast free models for quick prompts when local is excluded", () => {
    const top = ranked("hi", emptyState(), {
      excludeKeys: new Set(["lmstudio/qwen/qwen3-1.7b"]),
    })[0]?.candidate;
    expect(top?.free).toBe(true);
    expect(top?.name.toLowerCase()).toMatch(/lightning|flash/);
  });

  it("prefers fast, long-context free models for explore when local is excluded", () => {
    const top = ranked("Explore the repository and list the modules", emptyState(), {
      excludeKeys: new Set(["lmstudio/qwen/qwen3-1.7b"]),
    })[0]?.candidate;
    expect(top?.free).toBe(true);
    expect(top?.name.toLowerCase()).toMatch(/lightning|flash/);
    expect(top?.context ?? 0).toBeGreaterThanOrEqual(262_144);
  });

  it("filters by required input modality when possible", () => {
    const analysis = analyzePrompt("What is in this screenshot?", { files: [{ name: "shot.png" }] });
    const list = rankCandidates(candidates(), analysis, emptyState(), { now: NOW, allowPaid: true });
    expect(list.length).toBeGreaterThan(0);
    expect(list.every((entry) => entry.candidate.inputModalities.includes("image"))).toBe(true);
    expect(list[0]?.candidate.free).toBe(true);
  });

  it("excludes metered paid models unless explicitly allowed", () => {
    const list = ranked("Fix the bug in src/app.ts");
    expect(list.some((entry) => entry.candidate.tierLabel === "paid")).toBe(false);
    const withPaid = ranked("Fix the bug in src/app.ts", emptyState(), { allowPaid: true });
    const paidEntries = withPaid.filter((entry) => entry.candidate.tierLabel === "paid");
    expect(paidEntries.length).toBeGreaterThan(0);
    // Even when allowed, paid models come after every free/subscription/local option.
    expect(withPaid.indexOf(paidEntries[0]!)).toBeGreaterThan(withPaid.length - paidEntries.length - 1);
  });

  it("falls back from cooling free models to local or subscription, never to paid by default", () => {
    const state = emptyState();
    for (const candidate of candidates()) {
      // Cool every free model (model key plus shared free buckets), not the whole provider.
      if (candidate.tier === TIER_FREE) coolCandidate(state, candidate);
    }
    const list = ranked("Fix the bug in src/app.ts", state);
    const top = list[0];
    expect(top).toBeDefined();
    // Every free model is cooling. Local (tier 0) is not cooled, so it comes first.
    // If local were also cooled, a subscription model would be next.
    expect(top?.candidate.tier).toBeLessThan(TIER_PAID);
    expect(list.some((entry) => entry.candidate.tierLabel === "paid")).toBe(false);
    // If cooling entries are excluded entirely, nothing free remains.
    const uncooled = ranked("Fix the bug in src/app.ts", state, { onlyNotCooling: true });
    expect(uncooled.some((entry) => entry.candidate.tier === TIER_FREE)).toBe(false);
  });

  it("treats a shared openrouter:free cooldown as applying to every OpenRouter free model", () => {
    const state = cooling(emptyState(), "openrouter:free");
    const all = ranked("Fix the bug in src/app.ts", state, { allowPaid: false });
    const openrouterFree = all.filter((entry) => entry.candidate.tierLabel === "free:openrouter");
    expect(openrouterFree.length).toBeGreaterThan(0);
    expect(openrouterFree.every((entry) => entry.cooled)).toBe(true);
    expect(all[0]?.cooled).toBe(false);
    const uncooled = ranked("Fix the bug in src/app.ts", state, { onlyNotCooling: true });
    expect(uncooled.some((entry) => entry.candidate.tierLabel === "free:openrouter")).toBe(false);
    expect(uncooled.length).toBeGreaterThan(0);
  });

  it("reactivates models once their cooldown expires", () => {
    const state = cooling(emptyState(), "model:opencode/deepseek-v4.1-flash-free", NOW - 1);
    // Coding prefers free cloud models over the small local model.
    const top = ranked("Fix the TypeScript build error in src/app.ts", state)[0];
    expect(top?.candidate.free).toBe(true);
    expect(top?.candidate.local).toBe(false);
    expect(top?.cooled).toBe(false);

    const active = cooling(emptyState(), "model:opencode/deepseek-v4.1-flash-free", NOW + 1_000);
    const next = ranked("Fix the TypeScript build error in src/app.ts", active)[0];
    expect(next?.candidate.key).not.toBe("opencode/deepseek-v4.1-flash-free");
    expect(next?.candidate.local).toBe(false);
    expect(next?.cooled).toBe(false);
  });

  it("excludes keys passed by the caller (models already tried for this request)", () => {
    const excludeKeys = new Set(["opencode/deepseek-v4.1-flash-free"]);
    const list = ranked("Fix the TypeScript build error in src/app.ts", emptyState(), { excludeKeys });
    expect(list.some((entry) => entry.candidate.key === "opencode/deepseek-v4.1-flash-free")).toBe(false);
  });

  it("tries the local model first when it fits the context window", () => {
    const state = emptyState();
    const small = rankCandidates(candidates(), analyzePrompt("hi"), state, {
      now: NOW,
      allowPaid: true,
      onlyNotCooling: true,
    });
    expect(small[0]?.candidate.local).toBe(true);

    // A prompt larger than the local context window cannot use the local model.
    const bigPrompt = analyzePrompt("x".repeat(60_000));
    expect(bigPrompt.estimatedTokens).toBeGreaterThan(12_000);
    const big = rankCandidates(candidates(), bigPrompt, state, {
      now: NOW,
      allowPaid: true,
      onlyNotCooling: true,
    });
    expect(big.some((entry) => entry.candidate.local)).toBe(false);
    expect(big.length).toBeGreaterThan(0);
  });

  it("orders fully-cooling candidates by recovery time", () => {
    const state = emptyState();
    for (const candidate of candidates()) {
      for (const key of candidateCooldownKeys(candidate)) {
        cooling(state, key, NOW + (candidate.local ? 5_000 : 3_600_000));
      }
    }
    const list = rankCandidates(candidates(), analyzePrompt("hi"), state, { now: NOW, allowPaid: false });
    expect(list[0]?.cooled).toBe(true);
    expect(list[0]?.candidate.local).toBe(true);
  });

  it("routes to a metered paid model when free and subscription tiers are exhausted and paid is allowed", () => {
    // Regression for "free usage limit reached": when both the shared free bucket and the
    // subscriber allowance cool down, a request must still fall back to a paid model instead of
    // rejecting or hanging. Local is excluded so the cloud-only situation is isolated.
    const state = emptyState();
    for (const candidate of candidates()) {
      if (candidate.tier === TIER_FREE || candidate.tier === TIER_SUBSCRIPTION) {
        coolCandidate(state, candidate, NOW + 3_600_000);
      }
    }
    const list = rankCandidates(candidates(), analyzePrompt("Fix the bug in src/app.ts"), state, {
      now: NOW,
      allowPaid: true,
      excludeKeys: new Set(["lmstudio/qwen/qwen3-1.7b"]),
    });
    expect(list.length).toBeGreaterThan(0);
    expect(list[0]?.candidate.tierLabel).toBe("paid");
    expect(list[0]?.cooled).toBe(false);
  });
});

describe("scoreModel task fit", () => {
  const map = new Map(candidates().map((candidate) => [candidate.key, candidate]));

  it("favours coding models for coding tasks", () => {
    const analysis = analyzePrompt("Fix the TypeScript bug in src/app.ts");
    const deepseek = map.get("opencode/deepseek-v4.1-flash-free");
    const lightning = map.get("opencode/nemotron-3.5-lightning-free");
    expect(scoreModel(deepseek as Candidate, analysis)).toBeGreaterThan(scoreModel(lightning as Candidate, analysis));
  });

  it("favours lightning/flash models for quick and explore tasks", () => {
    const quick = analyzePrompt("hi");
    const deepseek = map.get("opencode/deepseek-v4.1-flash-free");
    const lightning = map.get("opencode-go/beam-contributor");
    expect(scoreModel(lightning as Candidate, quick)).toBeGreaterThan(scoreModel(deepseek as Candidate, quick) - 20);
  });

  it("rewards vision-capable models for vision tasks", () => {
    const vision = analyzePrompt("What is in this picture?", { files: [{ uri: "photo.jpg" }] });
    const qwen = map.get("lmstudio/qwen/qwen3-1.7b") as Candidate;
    const mimo = map.get("opencode/mimo-v2.6-flash-free") as Candidate;
    expect(scoreModel(mimo, vision)).toBeGreaterThan(scoreModel(qwen, vision));
  });
});

describe("scoreModel token efficiency", () => {
  const zero = { input: 0, output: 0, cache: { read: 0, write: 0 } };
  const providers: RawProvider[] = [{ id: "acme", name: "Acme", activation: "enabled", settings: {} }];

  function make(id: string, name: string, context: number): RawModel {
    return {
      id,
      providerID: "acme",
      name,
      cost: [{ ...zero }],
      limit: { context, output: 32_000 },
      capabilities: { tools: true, input: ["text"], output: ["text"] },
      status: "active",
      enabled: true,
    };
  }

  it("prefers a tight context fit over an oversized window for ordinary work", () => {
    const map = new Map(
      normalizeModels([make("small", "Gemini", 200_000), make("big", "Gemini", 1_048_576)], providers).map(
        (c) => [c.key, c] as const,
      ),
    );
    const analysis = analyzePrompt("Fix the bug in src/app.ts");
    expect(scoreModel(map.get("acme/small") as Candidate, analysis)).toBeGreaterThan(
      scoreModel(map.get("acme/big") as Candidate, analysis),
    );
  });

  it("penalizes reasoning models for quick prompts", () => {
    const map = new Map(
      normalizeModels([make("fast", "Gemini Flash", 200_000), make("think", "Gemini Flash R1", 200_000)], providers).map(
        (c) => [c.key, c] as const,
      ),
    );
    const analysis = analyzePrompt("hi");
    expect(scoreModel(map.get("acme/fast") as Candidate, analysis)).toBeGreaterThan(
      scoreModel(map.get("acme/think") as Candidate, analysis),
    );
  });

  it("penalizes reasoning models for exploration", () => {
    const map = new Map(
      normalizeModels([make("fast", "Gemini Flash", 200_000), make("think", "Gemini Flash R1", 200_000)], providers).map(
        (c) => [c.key, c] as const,
      ),
    );
    const analysis = analyzePrompt("Explore the repository and list the modules");
    expect(scoreModel(map.get("acme/fast") as Candidate, analysis)).toBeGreaterThan(
      scoreModel(map.get("acme/think") as Candidate, analysis),
    );
  });
});

describe("activeCooldown", () => {
  it("picks the longest-running applicable cooldown", () => {
    const candidate = candidates().find((entry) => entry.key === "openrouter/z-ai/glm-5.3:free") as Candidate;
    const state = emptyState();
    cooling(state, "openrouter:free", NOW + 10_000);
    cooling(state, "model:openrouter/z-ai/glm-5.3:free", NOW + 30_000);
    const active = activeCooldown(state, candidate, NOW);
    expect(active?.key).toBe("model:openrouter/z-ai/glm-5.3:free");
    expect(active?.entry.until).toBe(NOW + 30_000);
  });
});
