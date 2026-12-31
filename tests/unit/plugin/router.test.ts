import { beforeEach, describe, expect, it } from "vitest";
import { resolveConfig, type RouterConfig } from "../../../src/plugin/config.js";
import { SmartRouter, type RouterHost, type SessionSnapshot } from "../../../src/plugin/router.js";
import type { Candidate, RawModel, RawProvider, RouterState } from "../../../src/core/types.js";
import { miniInventory } from "../../helpers/mini.js";

const NOW = 1_800_000_000_000;

class FakeHost implements RouterHost {
  models: RawModel[];
  providers: RawProvider[];
  storage = new Map<string, unknown>();
  switches: Array<{ sessionID: string; providerID: string; id: string }> = [];
  logs: string[] = [];
  localCalls: string[] = [];
  localResult: boolean | ((candidate: Candidate) => Promise<boolean>) = true;
  sessions = new Map<string, SessionSnapshot>();
  nowMs = NOW;
  switchError?: Error;
  storageWrites = 0;
  listError?: Error;
  decisions: any[] = [];
  calls: any[] = [];

  constructor(inventory: { models: RawModel[]; providers: RawProvider[] } = miniInventory()) {
    this.models = [...inventory.models];
    this.providers = [...inventory.providers];
  }

  async listModels(): Promise<readonly RawModel[]> {
    if (this.listError) throw this.listError;
    return this.models;
  }

  async listProviders(): Promise<readonly RawProvider[]> {
    return this.providers;
  }

  async switchModel(sessionID: string, model: { providerID: string; id: string }): Promise<void> {
    if (this.switchError) throw this.switchError;
    this.switches.push({ sessionID, ...model });
    const session = this.sessions.get(sessionID);
    if (session) session.model = { providerID: model.providerID, id: model.id };
  }

  async getSession(sessionID: string): Promise<SessionSnapshot | undefined> {
    return this.sessions.get(sessionID);
  }

  async ensureLocal(candidate: Candidate): Promise<boolean> {
    this.localCalls.push(candidate.key);
    return typeof this.localResult === "function" ? this.localResult(candidate) : this.localResult;
  }

  async storageGet(key: string): Promise<unknown> {
    return this.storage.get(key);
  }

  async storageSet(key: string, value: unknown): Promise<void> {
    this.storageWrites += 1;
    this.storage.set(key, value);
  }

  now(): number {
    return this.nowMs;
  }

  log(line: string): void {
    this.logs.push(line);
  }

  async reportDecision(decision: unknown): Promise<void> {
    this.decisions.push(decision);
  }

  async reportCall(call: unknown): Promise<void> {
    this.calls.push(call);
  }

  lastLog(): string {
    return this.logs[this.logs.length - 1] ?? "";
  }

  hasLog(pattern: RegExp): boolean {
    return this.logs.some((line) => pattern.test(line));
  }

  addSession(sessionID: string, model: { providerID: string; id: string } | undefined, extra: Partial<SessionSnapshot> = {}): void {
    this.sessions.set(sessionID, { ...extra, ...(model ? { model } : {}) });
  }
}

const STORAGE_KEY = "smart-router:test";

function config(overrides: Record<string, unknown> = {}): RouterConfig {
  return resolveConfig({ storageKey: STORAGE_KEY, refreshMs: 0, excludeProviders: ["lmstudio"], localModel: "qwen/qwen3-1.7b", ...overrides }, {});
}

function setup(overrides: Record<string, unknown> = {}) {
  const host = new FakeHost();
  const cfg = config(overrides);
  const router = new SmartRouter(cfg, host);
  return { host, router, cfg };
}

/**
 * Two free coding models whose ranking flips as the session grows: "coder" wins
 * for light sessions (deepseek, 180K context) while "thinker" wins once the
 * session crosses ~120K input tokens (glm, 600K context gains a long-context
 * bonus and "coder" takes a -4 penalty). Used to prove session stickiness.
 */
function flipInventory(): { models: RawModel[]; providers: RawProvider[] } {
  const zero = { input: 0, output: 0, cache: { read: 0, write: 0 } };
  return {
    providers: [{ id: "mockfree", name: "Mock Free", activation: "enabled", settings: {} }],
    models: [
      {
        id: "coder",
        providerID: "mockfree",
        name: "DeepSeek Coder",
        cost: [{ ...zero }],
        limit: { context: 180_000, output: 32_000 },
        capabilities: { tools: true, input: ["text"], output: ["text"] },
        status: "active",
        enabled: true,
      },
      {
        id: "thinker",
        providerID: "mockfree",
        name: "GLM Pro",
        cost: [{ ...zero }],
        limit: { context: 600_000, output: 32_000 },
        capabilities: { tools: true, input: ["text"], output: ["text"] },
        status: "active",
        enabled: true,
      },
    ],
  };
}

async function sendPrompt(
  router: SmartRouter,
  _host: FakeHost,
  sessionID: string,
  messageID: string,
  text: string,
  extra: { files?: unknown[] } = {},
) {
  await router.onPrompt({ sessionID, messageID, prompt: { text, ...(extra.files ? { files: extra.files } : {}) } });
}

type RetryDecision = { retry: false } | { retry: true; delay: number };

/** Build a SessionRetry event like OpenCode does; the hook mutates `event.decision` in place. */
function retryEvent(fields: {
  sessionID: string;
  agent?: string;
  model: { providerID: string; id: string };
  error: Record<string, unknown>;
  attempt?: number;
  delay?: number;
}) {
  return {
    sessionID: fields.sessionID,
    ...(fields.agent ? { agent: fields.agent } : {}),
    model: fields.model,
    error: fields.error,
    ...(fields.attempt ? { attempt: fields.attempt } : {}),
    decision: { retry: true, delay: fields.delay ?? 4000 } as RetryDecision,
  };
}

function cooldownState(entries: Record<string, { until: number; hits?: number }>): RouterState {
  const state: RouterState = { version: 1, cooldowns: {} };
  for (const [key, entry] of Object.entries(entries)) {
    state.cooldowns[key] = {
      key,
      kind: "rate_limit",
      modelKey: "",
      startedAt: NOW - 1000,
      until: entry.until,
      hits: entry.hits ?? 1,
      reason: "seeded",
      lastHitAt: NOW - 1000,
    };
  }
  return state;
}

describe("SmartRouter prompt routing", () => {
  let ctx: ReturnType<typeof setup>;

  beforeEach(() => {
    ctx = setup();
  });

  it("switches a coding prompt to the best free model", async () => {
    const { host, router } = ctx;
    host.addSession("s1", { providerID: "mockfree", id: "gamma" }, { agent: "build" });
    await sendPrompt(router, host, "s1", "m1", "Fix the TypeScript build error in src/app.ts");
    expect(host.switches).toEqual([{ sessionID: "s1", providerID: "mockfree", id: "alpha" }]);
    expect(host.hasLog(/route action=switch kind=coding model=mockfree\/alpha tier=free:custom from=mockfree\/gamma/)).toBe(true);
  });

  it("keeps the session's model when it is already the best choice", async () => {
    const { host, router } = ctx;
    host.addSession("s1", { providerID: "mockfree", id: "alpha" }, { agent: "build" });
    await sendPrompt(router, host, "s1", "m1", "Fix the TypeScript build error in src/app.ts");
    expect(host.switches).toHaveLength(0);
    expect(host.hasLog(/route action=keep kind=coding model=mockfree\/alpha/)).toBe(true);
  });

  it("routes quick, explore, reasoning and vision prompts to different models", async () => {
    const { host, router } = ctx;
    host.addSession("s1", { providerID: "mockfree", id: "alpha" }, { agent: "build" });

    await sendPrompt(router, host, "s1", "m-quick", "hi");
    expect(host.switches.at(-1)).toMatchObject({ providerID: "mockfree", id: "beta" });
    expect(host.hasLog(/route action=switch kind=quick model=mockfree\/beta/)).toBe(true);

    await sendPrompt(router, host, "s1", "m-explore", "Explore the repository and list the modules");
    expect(host.switches.at(-1)).toMatchObject({ providerID: "mockfree", id: "acme/omega" });
    expect(host.hasLog(/route action=switch kind=explore model=mockfree\/acme\/omega/)).toBe(true);

    await sendPrompt(router, host, "s1", "m-reason", "Prove that the square root of 2 is irrational step by step");
    expect(host.switches.at(-1)).toMatchObject({ providerID: "mockfree", id: "alpha" });
    expect(host.hasLog(/kind=reasoning model=mockfree\/alpha/)).toBe(true);

    await sendPrompt(router, host, "s1", "m-vision", "What is shown in this screenshot?", {
      files: [{ uri: "data:image/png;base64,AAAA", name: "shot.png" }],
    });
    expect(host.switches.at(-1)).toMatchObject({ providerID: "mockfree", id: "alpha" });
    expect(host.hasLog(/kind=vision model=mockfree\/alpha/)).toBe(true);
  });

  it("learns from the session snapshot's model and tokens", async () => {
    const { host, router } = ctx;
    host.addSession("s1", { providerID: "mockfree", id: "gamma" }, { agent: "build", tokensInput: 250_000 });
    await sendPrompt(router, host, "s1", "m1", "hi");
    expect(host.switches.at(-1)).toMatchObject({ id: "beta" });
    expect(host.hasLog(/route action=switch kind=quick model=mockfree\/beta/)).toBe(true);
  });

  it("logs no-model and leaves the session alone when nothing is eligible", async () => {
    const c = setup({ includeProviders: ["missing-provider"] });
    c.host.addSession("s1", { providerID: "mockfree", id: "alpha" }, { agent: "build" });
    await sendPrompt(c.router, c.host, "s1", "m1", "hi");
    expect(c.host.switches).toHaveLength(0);
    expect(c.host.hasLog(/no-model kind=quick/)).toBe(true);
  });

  it("does not touch the session when switchModel fails", async () => {
    const { host, router } = ctx;
    host.addSession("s1", { providerID: "mockfree", id: "gamma" }, { agent: "build" });
    host.switchError = new Error("session gone");
    await sendPrompt(router, host, "s1", "m1", "Fix the TypeScript build error in src/app.ts");
    expect(host.switches).toHaveLength(0);
    expect(host.hasLog(/route action=switch-failed kind=coding model=mockfree\/alpha.*session gone/)).toBe(true);
  });

  it("never switches or edits anything in dry-run mode", async () => {
    const c = setup({ dryRun: true });
    c.host.addSession("s1", { providerID: "mockfree", id: "gamma" }, { agent: "build" });
    await sendPrompt(c.router, c.host, "s1", "m1", "Fix the TypeScript build error in src/app.ts");
    expect(c.host.switches).toHaveLength(0);
    expect(c.host.hasLog(/route action=plan kind=coding model=mockfree\/alpha/)).toBe(true);

    const input = { agent: "explore", description: "d", prompt: "Explore the repository structure" };
    await c.router.onSubagentTool({ tool: "subagent", input });
    expect(input).not.toHaveProperty("model");
    expect(c.host.hasLog(/subagent action=plan agent=explore/)).toBe(true);
  });
});

describe("SmartRouter session stickiness", () => {
  it("keeps the model already used for a task kind when the session context grows", async () => {
    const host = new FakeHost(flipInventory());
    const router = new SmartRouter(config(), host);
    host.addSession("s1", { providerID: "mockfree", id: "thinker" }, { agent: "build", tokensInput: 0 });
    await sendPrompt(router, host, "s1", "m1", "Fix the TypeScript build error in src/app.ts");
    // Light session: the coder model wins, so the router switches to it.
    expect(host.switches).toEqual([{ sessionID: "s1", providerID: "mockfree", id: "coder" }]);

    // Growing the session would otherwise flip the ranking to the long-context
    // "thinker" model. Stickiness keeps the already-locked coder model instead,
    // preserving prompt-cache locality across turns of the same kind.
    const snapshot = host.sessions.get("s1");
    if (snapshot) snapshot.tokensInput = 150_000;
    await sendPrompt(router, host, "s1", "m2", "Fix the TypeScript build error in src/app.ts");
    expect(host.switches).toHaveLength(1);
    expect(host.hasLog(/route action=keep kind=coding model=mockfree\/coder/)).toBe(true);
  });

  it("still switches for a different task kind even after sticking", async () => {
    const host = new FakeHost(flipInventory());
    const router = new SmartRouter(config(), host);
    host.addSession("s1", { providerID: "mockfree", id: "coder" }, { agent: "build" });
    await sendPrompt(router, host, "s1", "m1", "Fix the TypeScript build error in src/app.ts");
    expect(host.switches).toHaveLength(0); // already on the coding model

    // A different task kind re-ranks independently of the coding lock.
    await sendPrompt(router, host, "s1", "m2", "Summarize this paragraph in a friendly tone");
    expect(host.switches).toHaveLength(1);
    expect(host.hasLog(/route action=switch kind=writing/)).toBe(true);
  });
});

describe("SmartRouter stickiness rebalance to recovered free models", () => {
  it("returns to a free model after cooldowns expire instead of staying locked on a subscription model", async () => {
    const host = new FakeHost();
    // Cool every free candidate so the first context routes to the subscription model.
    host.storage.set(
      STORAGE_KEY,
      cooldownState({
        "model:mockfree/alpha": { until: NOW + 60_000 },
        "model:mockfree/beta": { until: NOW + 60_000 },
        "model:mockfree/gamma": { until: NOW + 60_000 },
        "model:mockfree/acme/omega": { until: NOW + 60_000 },
        "openrouter:free": { until: NOW + 60_000 },
        "model:opencode-go/beam-contributor": { until: NOW + 60_000 },
      }),
    );
    const router = new SmartRouter(config(), host);
    await router.init();

    const first = {
      sessionID: "s1",
      messages: [{ role: "user", content: "Fix the TypeScript build error in src/app.ts" }],
      tools: {},
    };
    const chosen1 = await router.onContext(first as any);
    expect(chosen1.tierLabel).toContain("subscription");

    // Free models recover; stickiness must not keep the session locked on the
    // metered subscription model now that a free candidate outranks it.
    host.nowMs = NOW + 65_000;
    const second = {
      sessionID: "s1",
      messages: [{ role: "user", content: "Fix the TypeScript build error in src/app.ts" }],
      tools: {},
    };
    const chosen2 = await router.onContext(second as any);
    expect(chosen2.key).toBe("mockfree/alpha");
    expect(chosen2.tierLabel).toMatch(/^free/);
  });
});

describe("SmartRouter retry fallback and durable cooldowns", () => {
  it("records a 429, switches models, persists state and speeds up the retry", async () => {
    const { host, router } = setup();
    host.addSession("s1", { providerID: "mockfree", id: "alpha" }, { agent: "build" });
    await sendPrompt(router, host, "s1", "m1", "Fix the TypeScript build error in src/app.ts");
    expect(host.switches).toHaveLength(0);

    const event = retryEvent({
      sessionID: "s1",
      agent: "build",
      model: { providerID: "mockfree", id: "alpha" },
      error: { status: 429, type: "rate_limit_error", message: "Rate limit exceeded: free-models-per-min" },
      attempt: 2,
    });
    await router.onRetry(event);

    expect(event.decision).toEqual({ retry: true, delay: 40 });
    expect(host.switches).toEqual([{ sessionID: "s1", providerID: "mockfree", id: "gamma" }]);
    expect(host.hasLog(/fallback action=switch failed=mockfree\/alpha kind=rate_limit scope=model .*cooldown=1m5s keys=model:mockfree\/alpha next=mockfree\/gamma tier=free:custom attempt=1 hits=1/)).toBe(true);
    expect(host.storageWrites).toBe(1);

    const state = router.snapshotState();
    const entry = state.cooldowns["model:mockfree/alpha"];
    expect(entry).toBeDefined();
    expect(entry?.hits).toBe(1);
    expect(entry?.until).toBe(NOW + 65_000);
    expect(entry?.kind).toBe("rate_limit");
    // Persisted payload is JSON-clean.
    const stored = host.storage.get(STORAGE_KEY) as RouterState;
    expect(stored.cooldowns["model:mockfree/alpha"]?.until).toBe(NOW + 65_000);
  });

  it("chains through the fallback order, including a shared OpenRouter free cooldown", async () => {
    const { host, router } = setup();
    host.addSession("s1", { providerID: "mockfree", id: "alpha" }, { agent: "build" });
    await sendPrompt(router, host, "s1", "m1", "Fix the TypeScript build error in src/app.ts");

    const fail = async (providerID: string, id: string, error: Record<string, unknown>) => {
      const event = retryEvent({ sessionID: "s1", agent: "build", model: { providerID, id }, error, attempt: 2, delay: 1000 });
      await router.onRetry(event);
      return event.decision;
    };

    await fail("mockfree", "alpha", { status: 429, message: "Rate limit exceeded: free-models-per-min" });
    expect(host.switches.at(-1)).toMatchObject({ providerID: "mockfree", id: "gamma" });

    // The next failure is the OpenRouter free model; its per-day limit cools the shared bucket.
    await fail("mockfree", "gamma", { status: 500, message: "Internal server error" });
    expect(host.switches.at(-1)).toMatchObject({ providerID: "openrouter", id: "z-ai/glm-5.3:free" });
    expect(router.snapshotState().cooldowns["model:mockfree/gamma"]?.kind).toBe("outage");

    await fail("openrouter", "z-ai/glm-5.3:free", {
      status: 429,
      message: "Rate limit exceeded: free-models-per-day",
    });
    const state = router.snapshotState();
    expect(state.cooldowns["openrouter:free"]).toBeDefined();
    expect(state.cooldowns["model:openrouter/z-ai/glm-5.3:free"]).toBeUndefined();
    // Once the OpenRouter free bucket cools, the capable subscription model outranks the
    // remaining weak free models for this coding task.
    expect(host.switches.at(-1)).toMatchObject({ providerID: "opencode-go", id: "kimi-k3.2-flash" });

    // opencode-go failures cool the whole provider (which also removes its free contributor
    // model), so the plain free models come next.
    await fail("opencode-go", "kimi-k3.2-flash", { status: 429, message: "Slow down" });
    expect(host.switches.at(-1)).toMatchObject({ providerID: "mockfree", id: "acme/omega" });

    await fail("mockfree", "acme/omega", { status: 429, message: "Slow down" });
    // beta (mock free) is still ahead of the now-cooled opencode-go contributor model.
    expect(host.switches.at(-1)).toMatchObject({ providerID: "mockfree", id: "beta" });
  });

  it("stops retrying instead of looping within an exhausted shared free bucket", async () => {
    // Two free `opencode` models share the account-wide `opencode:free` bucket, and the
    // subscription provider is already cooling. When the free-tier quota is hit, falling back
    // to the other free model would fail again, so the router must halt instead of looping
    // until the task executor's timeout.
    const zero = { input: 0, output: 0, cache: { read: 0, write: 0 } };
    const host = new FakeHost({
      providers: [
        { id: "opencode", name: "OpenCode", activation: "enabled", settings: {} },
        { id: "opencode-go", name: "OpenCode Go", activation: "enabled", settings: {} },
      ],
      models: [
        {
          id: "flash-a-free",
          providerID: "opencode",
          name: "Flash A Free",
          cost: [{ ...zero }],
          limit: { context: 200_000, output: 32_000 },
          capabilities: { tools: true, input: ["text"], output: ["text"] },
          status: "active",
          enabled: true,
        },
        {
          id: "flash-b-free",
          providerID: "opencode",
          name: "Flash B Free",
          cost: [{ ...zero }],
          limit: { context: 200_000, output: 32_000 },
          capabilities: { tools: true, input: ["text"], output: ["text"] },
          status: "active",
          enabled: true,
        },
        {
          id: "pro",
          providerID: "opencode-go",
          name: "Pro Subscription",
          cost: [{ input: 0.3, output: 1.2, cache: { read: 0, write: 0 } }],
          limit: { context: 1_048_576, output: 32_000 },
          capabilities: { tools: true, input: ["text"], output: ["text"] },
          status: "active",
          enabled: true,
        },
      ] as RawModel[],
    });
    host.storage.set(STORAGE_KEY, cooldownState({ "provider:opencode-go": { until: NOW + 8 * 3_600_000 } }));

    const router = new SmartRouter(config(), host);
    await router.init();
    host.addSession("s1", { providerID: "opencode", id: "flash-a-free" }, { agent: "build" });
    await sendPrompt(router, host, "s1", "m1", "Fix the TypeScript build error in src/app.ts");
    expect(host.switches).toHaveLength(0); // already on a free opencode model

    const event = retryEvent({
      sessionID: "s1",
      agent: "build",
      model: { providerID: "opencode", id: "flash-a-free" },
      error: {
        status: 429,
        type: "provider.free-limit",
        message: "Free usage limit reached. Connect a provider or subscribe to OpenCode Go to keep going, or switch models.",
        retryAfterMs: 4_254_000,
      },
      attempt: 2,
    });
    await router.onRetry(event);

    expect(router.snapshotState().cooldowns["opencode:free"]).toBeDefined();
    expect(event.decision).toEqual({ retry: false });
    expect(host.switches).toHaveLength(0);
    expect(host.hasLog(/fallback action=halt .*reason=free-tier-exhausted/)).toBe(true);
  });

  it("falls back to a subscription model only after every free model is unavailable", async () => {
    const { host, router } = setup();

    const state = cooldownState({
      "model:mockfree/alpha": { until: NOW + 120_000 },
      "model:mockfree/beta": { until: NOW + 120_000 },
      "model:mockfree/gamma": { until: NOW + 120_000 },
      "model:mockfree/acme/omega": { until: NOW + 120_000 },
      "openrouter:free": { until: NOW + 120_000 },
      "model:opencode-go/beam-contributor": { until: NOW + 120_000 },
    });
    host.storage.set(STORAGE_KEY, state);
    host.addSession("s1", { providerID: "mockfree", id: "alpha" }, { agent: "build" });
    await router.init();
    await sendPrompt(router, host, "s1", "m1", "Fix the TypeScript build error in src/app.ts");
    expect(host.switches.at(-1)).toMatchObject({ providerID: "opencode-go", id: "kimi-k3.2-flash" });
    expect(host.hasLog(/model=opencode-go\/kimi-k3\.2-flash tier=subscription:opencode-go/)).toBe(true);
  });

  it("routes a fresh request to a paid model when free and subscription tiers are exhausted", async () => {
    // Regression for "free usage limit reached": with the shared free bucket and the subscriber
    // allowance both cooling, a new prompt (not a retry) must switch to a paid model rather than
    // reject or hang.
    const { host, router } = setup();
    const state = cooldownState({
      "model:mockfree/alpha": { until: NOW + 3600_000 },
      "model:mockfree/beta": { until: NOW + 3600_000 },
      "model:mockfree/gamma": { until: NOW + 3600_000 },
      "model:mockfree/acme/omega": { until: NOW + 3600_000 },
      "provider:mockfree": { until: NOW + 3600_000 },
      "openrouter:free": { until: NOW + 3600_000 },
      "model:openrouter/z-ai/glm-5.3:free": { until: NOW + 3600_000 },
      "provider:opencode-go": { until: NOW + 3600_000 },
    });
    host.storage.set(STORAGE_KEY, state);
    await router.init();
    await sendPrompt(router, host, "s1", "m1", "Fix the TypeScript build error in src/app.ts");
    expect(host.switches.at(-1)).toMatchObject({ providerID: "openrouter", id: "anthropic/claude-sonnet-4.5" });
    expect(host.hasLog(/tier=paid/)).toBe(true);
  });

  it("keeps cooldowns across router instances and prefers healthy models on the next process", async () => {
    const first = setup();
    first.host.addSession("s1", { providerID: "mockfree", id: "alpha" }, { agent: "build" });
    await sendPrompt(first.router, first.host, "s1", "m1", "Fix the TypeScript build error in src/app.ts");
    await first.router.onRetry({
      sessionID: "s1",
      model: { providerID: "mockfree", id: "alpha" },
      error: { status: 429, message: "Rate limit exceeded: free-models-per-min" },
      decision: { retry: true, delay: 2000 },
    });

    const host2 = new FakeHost();
    host2.storage = first.host.storage;
    host2.addSession("s2", { providerID: "mockfree", id: "alpha" }, { agent: "build" });
    const router2 = new SmartRouter(config(), host2);
    await router2.init();
    await sendPrompt(router2, host2, "s2", "m1", "Fix the TypeScript build error in src/app.ts");
    expect(host2.switches).toEqual([{ sessionID: "s2", providerID: "mockfree", id: "gamma" }]);
    expect(host2.hasLog(/route action=switch kind=coding model=mockfree\/gamma tier=free:custom from=mockfree\/alpha/)).toBe(true);
  });

  it("returns to the original model once its cooldown expires", async () => {
    const { host, router } = setup();
    host.addSession("s1", { providerID: "mockfree", id: "alpha" }, { agent: "build" });
    await sendPrompt(router, host, "s1", "m1", "Fix the TypeScript build error in src/app.ts");
    await router.onRetry({
      sessionID: "s1",
      model: { providerID: "mockfree", id: "alpha" },
      error: { status: 429, message: "Rate limit exceeded: free-models-per-min" },
      decision: { retry: true, delay: 2000 },
    });
    expect(host.switches).toEqual([{ sessionID: "s1", providerID: "mockfree", id: "gamma" }]);

    host.nowMs = NOW + 65_001;
    await sendPrompt(router, host, "s1", "m2", "Fix another TypeScript build error in src/app.ts");
    expect(host.switches).toEqual([
      { sessionID: "s1", providerID: "mockfree", id: "gamma" },
      { sessionID: "s1", providerID: "mockfree", id: "alpha" },
    ]);
  });

  it("handles a second failure on the same prompt without repeating the first model", async () => {
    const { host, router } = setup();
    host.addSession("s1", { providerID: "mockfree", id: "alpha" }, { agent: "build" });
    await sendPrompt(router, host, "s1", "m1", "Fix the TypeScript build error in src/app.ts");
    const first = retryEvent({
      sessionID: "s1",
      model: { providerID: "mockfree", id: "alpha" },
      error: { status: 429, message: "Rate limit exceeded: free-models-per-min" },
      delay: 1000,
    });
    await router.onRetry(first);
    const second = retryEvent({
      sessionID: "s1",
      model: { providerID: "mockfree", id: "gamma" },
      error: { status: 429, message: "Rate limit exceeded: free-models-per-min" },
      delay: 8000,
    });
    await router.onRetry(second);
    expect(second.decision).toEqual({ retry: true, delay: 40 });
    expect(host.switches.map((entry) => entry.id)).toEqual(["gamma", "z-ai/glm-5.3:free"]);
    expect(host.hasLog(/failed=mockfree\/gamma .*next=openrouter\/z-ai\/glm-5\.3:free/)).toBe(true);
  });

  it("leaves non-limit errors untouched and records nothing", async () => {
    const { host, router } = setup();
    host.addSession("s1", { providerID: "mockfree", id: "alpha" }, { agent: "build" });
    await sendPrompt(router, host, "s1", "m1", "Fix the TypeScript build error in src/app.ts");
    const event = retryEvent({
      sessionID: "s1",
      model: { providerID: "mockfree", id: "alpha" },
      error: { status: 400, type: "invalid_request_error", message: "This model's maximum context length is 8192 tokens" },
    });
    await router.onRetry(event);
    expect(event.decision).toEqual({ retry: true, delay: 4000 });
    expect(host.switches).toHaveLength(0);
    expect(host.storageWrites).toBe(0);
    expect(host.hasLog(/retry-ignored model=mockfree\/alpha/)).toBe(true);
  });

  it("falls back for a session that had no prompt hook state (title/compaction retries)", async () => {
    const { host, router } = setup();
    host.addSession("s9", { providerID: "mockfree", id: "alpha" }, { agent: "build" });
    const event = retryEvent({
      sessionID: "s9",
      agent: "build",
      model: { providerID: "mockfree", id: "alpha" },
      error: { status: 429, message: "Rate limit exceeded: free-models-per-min" },
    });
    await router.onRetry(event);
    expect(event.decision).toEqual({ retry: true, delay: 40 });
    expect(host.switches.at(-1)).toMatchObject({ sessionID: "s9", providerID: "mockfree", id: "gamma" });
  });

  it("does not crash when switchModel throws during a retry", async () => {
    const { host, router } = setup();
    host.addSession("s1", { providerID: "mockfree", id: "alpha" }, { agent: "build" });
    await sendPrompt(router, host, "s1", "m1", "Fix the TypeScript build error in src/app.ts");
    host.switchError = new Error("boom");
    const event = retryEvent({
      sessionID: "s1",
      model: { providerID: "mockfree", id: "alpha" },
      error: { status: 429, message: "Rate limit exceeded: free-models-per-min" },
    });
    await router.onRetry(event);
    expect(event.decision).toEqual({ retry: true, delay: 4000 });
    expect(host.hasLog(/fallback action=switch-failed .*error="Error: boom"/)).toBe(true);
  });
});

describe("SmartRouter HTTP observation", () => {
  it("cools a model from a 429 response and merges the following retry report", async () => {
    const { host, router } = setup();
    host.addSession("s1", { providerID: "mockfree", id: "alpha" }, { agent: "build" });

    await router.onHttpResponse({
      sessionID: "s1",
      kind: "primary",
      model: { providerID: "mockfree", id: "alpha" },
      response: { status: 429, headers: new Headers({ "retry-after": "30" }) },
    });
    let entry = router.snapshotState().cooldowns["model:mockfree/alpha"];
    expect(entry).toMatchObject({ hits: 1, until: NOW + 30_000, kind: "rate_limit" });
    expect(host.hasLog(/observe action=cooldown status=429 model=mockfree\/alpha kind=rate_limit scope=model cooldown=30s/)).toBe(true);

    host.nowMs = NOW + 150;
    const event = retryEvent({
      sessionID: "s1",
      model: { providerID: "mockfree", id: "alpha" },
      error: { status: 429, message: "Rate limit exceeded: free-models-per-min" },
    });
    await router.onRetry(event);
    expect(event.decision).toEqual({ retry: true, delay: 40 });
    entry = router.snapshotState().cooldowns["model:mockfree/alpha"];
    // Same failure seen twice: still one hit, but the longer per-minute window wins.
    expect(entry?.hits).toBe(1);
    expect(entry?.until).toBe(host.nowMs + 65_000);
    expect(entry?.reason).toContain("free-models-per-min");
  });

  it("counts a genuinely new failure later as another hit", async () => {
    const { host, router } = setup();
    host.addSession("s1", { providerID: "mockfree", id: "alpha" }, { agent: "build" });
    await router.onHttpResponse({
      sessionID: "s1",
      model: { providerID: "mockfree", id: "alpha" },
      response: { status: 500 },
    });
    expect(router.snapshotState().cooldowns["model:mockfree/alpha"]?.hits).toBe(1);
    host.nowMs = NOW + 20_000;
    await router.onHttpResponse({
      sessionID: "s1",
      model: { providerID: "mockfree", id: "alpha" },
      response: { status: 500 },
    });
    expect(router.snapshotState().cooldowns["model:mockfree/alpha"]?.hits).toBe(2);
  });

  it("cools providers for 401/402/403 and model keys for 404; ignores success statuses", async () => {
    const { host, router } = setup();
    await router.onHttpResponse({ model: { providerID: "openrouter", id: "anthropic/claude-sonnet-4.5" }, response: { status: 402 } });
    expect(router.snapshotState().cooldowns["provider:openrouter"]?.kind).toBe("payment");

    await router.onHttpResponse({ model: { providerID: "lmstudio", id: "qwen/qwen3-1.7b" }, response: { status: 500 } });
    expect(router.snapshotState().cooldowns["provider:lmstudio"]?.kind).toBe("outage");

    await router.onHttpResponse({ model: { providerID: "mockfree", id: "gamma" }, response: { status: 404 } });
    expect(router.snapshotState().cooldowns["model:mockfree/gamma"]?.kind).toBe("unavailable");

    const writesBefore = host.storageWrites;
    await router.onHttpResponse({ model: { providerID: "mockfree", id: "alpha" }, response: { status: 200 } });
    await router.onHttpResponse({ model: { providerID: "mockfree", id: "alpha" }, response: { status: 400 } });
    expect(host.storageWrites).toBe(writesBefore);
  });

  it("can be disabled", async () => {
    const { host, router } = setup({ observeHttp: false });
    await router.onHttpResponse({ model: { providerID: "mockfree", id: "alpha" }, response: { status: 429 } });
    expect(host.storageWrites).toBe(0);
    expect(router.snapshotState().cooldowns).toEqual({});
  });
});

describe("SmartRouter subagent routing", () => {
  it("sets the subagent tool's model for explore agents and reuses it when the child prompt starts", async () => {
    const { host, router } = setup();
    host.addSession("parent", { providerID: "mockfree", id: "alpha" }, { agent: "build" });
    await sendPrompt(router, host, "parent", "m1", "Fix the TypeScript build error in src/app.ts");
    expect(host.switches).toHaveLength(0);

    const input: Record<string, unknown> = {
      agent: "explore",
      description: "look around",
      prompt: "Explore the repository structure and report findings",
      model: "mockfree/alpha",
    };
    await router.onSubagentTool({ tool: "subagent", sessionID: "parent", id: "call-1", input });
    expect(input.model).toBe("mockfree/acme/omega");
    expect(host.hasLog(/subagent action=set agent=explore kind=explore model=mockfree\/acme\/omega tier=free:custom/)).toBe(true);

    // The child session starts from the parent's model (worst case) with the subagent preamble.
    host.addSession("child", { providerID: "mockfree", id: "alpha" }, { agent: "explore", parentID: "parent" });
    await sendPrompt(
      router,
      host,
      "child",
      "c1",
      "You are a subagent spawned by another session.\nExplore the repository structure and report findings",
    );
    expect(host.switches.at(-1)).toMatchObject({ sessionID: "child", providerID: "mockfree", id: "acme/omega" });
    expect(host.hasLog(/route action=switch kind=explore child=true via=intent model=mockfree\/acme\/omega/)).toBe(true);

    // A matching child that already runs the chosen model is left alone.
    const switchesBefore = host.switches.length;
    await sendPrompt(
      router,
      host,
      "child",
      "c2",
      "You are a subagent spawned by another session.\nExplore the repository structure and report findings",
    );
    // c2 is a new prompt, so the intent is still valid and selects the same model -> no switch.
    expect(host.switches.length).toBe(switchesBefore);
  });

  it("routes a general subagent by the content of its task", async () => {
    const { router } = setup();
    const codingInput: Record<string, unknown> = { agent: "general", description: "fix", prompt: "Fix the bug in src/parser.ts" };
    await router.onSubagentTool({ tool: "subagent", input: codingInput });
    expect(codingInput.model).toBe("mockfree/alpha");

    const reasoningInput: Record<string, unknown> = {
      agent: "general",
      description: "think",
      prompt: "Prove the theorem and analyze the trade-offs step by step",
    };
    await router.onSubagentTool({ tool: "subagent", input: reasoningInput });
    expect(reasoningInput.model).toBe("mockfree/alpha");

    const quickInput: Record<string, unknown> = { agent: "general", description: "tiny", prompt: "say OK" };
    await router.onSubagentTool({ tool: "subagent", input: quickInput });
    expect(quickInput.model).toBe("mockfree/beta");
  });

  it("ignores other tools and malformed inputs", async () => {
    const { host, router } = setup();
    const bashInput = { command: "ls" };
    await router.onSubagentTool({ tool: "bash", input: bashInput });
    expect(bashInput).toEqual({ command: "ls" });
    await router.onSubagentTool({ tool: "subagent", input: null });
    await router.onSubagentTool({ tool: "subagent", input: "nope" });
    await router.onSubagentTool({ tool: "subagent", input: [] });
    expect(host.hasLog(/subagent action=/)).toBe(false);
  });

  it("does not reuse an intent whose model is cooling down", async () => {
    const { host, router } = setup();
    const input: Record<string, unknown> = { agent: "explore", description: "d", prompt: "Explore the repository structure" };
    await router.onSubagentTool({ tool: "subagent", input });
    expect(input.model).toBe("mockfree/acme/omega");

    // Another session hits the OpenRouter free bucket; the intent model is on mockfree so still valid.
    // Now cool the intent model itself via an HTTP observation.
    await router.onHttpResponse({ model: { providerID: "mockfree", id: "acme/omega" }, response: { status: 429 } });
    host.addSession("child", { providerID: "mockfree", id: "alpha" }, { agent: "explore", parentID: "parent" });
    await sendPrompt(
      router,
      host,
      "child",
      "c1",
      "You are a subagent spawned by another session.\nExplore the repository structure",
    );
    // Falls back to the next best explore model instead of the cooling intent model; a
    // capable subscription flash model now outranks the weaker free explore models.
    expect(host.switches.at(-1)).toMatchObject({ providerID: "opencode-go", id: "kimi-k3.2-flash" });
    expect(host.hasLog(/route action=switch kind=explore child=true model=opencode-go\/kimi-k3\.2-flash tier=subscription:opencode-go/)).toBe(true);
  });

  it("gives the child a different model than the parent when their tasks differ", async () => {
    const { host, router } = setup();
    host.addSession("parent", { providerID: "mockfree", id: "alpha" }, { agent: "build" });
    const input: Record<string, unknown> = { agent: "explore", description: "d", prompt: "Explore the repo and list files" };
    await router.onSubagentTool({ tool: "subagent", sessionID: "parent", input });
    expect(input.model).toBe("mockfree/acme/omega");
    await sendPrompt(router, host, "parent", "m1", "Fix the TypeScript build error in src/app.ts");
    // Parent keeps its coding model; the child was pointed at the explore model.
    expect(host.switches).toHaveLength(0);
    expect(input.model).not.toBe("mockfree/alpha");
  });
});

describe("SmartRouter local fallback", () => {
  it("does not route coding tasks to local while free models are healthy", async () => {
    const { host, router } = setup({ allowPaid: true, excludeProviders: [], localFallback: true });
    host.addSession("s1", { providerID: "mockfree", id: "gamma" }, { agent: "build" });
    await sendPrompt(router, host, "s1", "m1", "Fix the TypeScript build error in src/app.ts");
    expect(host.localCalls).toHaveLength(0);
    expect(host.switches.at(-1)).toMatchObject({ providerID: "mockfree", id: "alpha" });

    await sendPrompt(router, host, "s1", "m2", "hi");
    expect(host.localCalls).toEqual(["lmstudio/qwen/qwen3-1.7b"]);
    expect(host.switches.at(-1)).toMatchObject({ providerID: "lmstudio", id: "qwen/qwen3-1.7b" });
  });

  const allFreeAndSubCooling = () =>
    cooldownState({
      "model:mockfree/alpha": { until: NOW + 600_000 },
      "model:mockfree/beta": { until: NOW + 600_000 },
      "model:mockfree/gamma": { until: NOW + 600_000 },
      "model:mockfree/acme/omega": { until: NOW + 600_000 },
      "openrouter:free": { until: NOW + 600_000 },
      "model:opencode-go/beam-contributor": { until: NOW + 600_000 },
      "provider:opencode-go": { until: NOW + 600_000 },
    });

  it("uses the local model after free and subscription options are cooling", async () => {
    const { host, router } = setup({ excludeProviders: [], localFallback: true });
    host.storage.set(STORAGE_KEY, allFreeAndSubCooling());
    host.addSession("s1", { providerID: "mockfree", id: "alpha" }, { agent: "build" });
    await router.init();
    await sendPrompt(router, host, "s1", "m1", "hi");
    expect(host.localCalls).toEqual(["lmstudio/qwen/qwen3-1.7b"]);
    expect(host.switches).toEqual([{ sessionID: "s1", providerID: "lmstudio", id: "qwen/qwen3-1.7b" }]);
    // The local model itself is healthy; it wins because it is the best non-cooling option left.
    expect(host.hasLog(/route action=switch kind=quick model=lmstudio\/qwen\/qwen3-1\.7b tier=local from=mockfree\/alpha/)).toBe(true);
  });

  it("falls back to paid only when allowed and the local model is unavailable", async () => {
    const { host, router } = setup({ allowPaid: true, excludeProviders: [], localFallback: true });
    host.storage.set(STORAGE_KEY, allFreeAndSubCooling());
    host.localResult = false;
    host.addSession("s1", { providerID: "mockfree", id: "alpha" }, { agent: "build" });
    await router.init();
    await sendPrompt(router, host, "s1", "m1", "hi");
    expect(host.localCalls).toEqual(["lmstudio/qwen/qwen3-1.7b"]);
    expect(host.hasLog(/warn local-unavailable model=lmstudio\/qwen\/qwen3-1\.7b/)).toBe(true);
    // Among the metered models, Claude Sonnet is both cheaper and stronger for this prompt.
    expect(host.switches.at(-1)).toMatchObject({ providerID: "openrouter", id: "anthropic/claude-sonnet-4.5" });
    expect(host.hasLog(/tier=paid/)).toBe(true);
  });

  it("never uses paid models when local fails and paid is not allowed", async () => {
    const { host, router } = setup({ allowPaid: false, excludeProviders: [], localFallback: true });
    host.storage.set(STORAGE_KEY, allFreeAndSubCooling());
    host.localResult = false;
    host.addSession("s1", { providerID: "mockfree", id: "alpha" }, { agent: "build" });
    await router.init();
    await sendPrompt(router, host, "s1", "m1", "hi");
    expect(host.localCalls).toEqual(["lmstudio/qwen/qwen3-1.7b"]);
    expect(host.hasLog(/warn local-unavailable model=lmstudio\/qwen\/qwen3-1\.7b/)).toBe(true);
    // Only cooling free models remain. The router uses the best cooling option (flagged
    // cooled=true) rather than a metered model; paid providers are never touched.
    expect(host.switches.at(-1)).toMatchObject({ providerID: "mockfree", id: "beta" });
    expect(host.switches.every((entry) => entry.providerID === "mockfree")).toBe(true);
    expect(host.hasLog(/route action=switch kind=quick model=mockfree\/beta tier=free:custom from=mockfree\/alpha cooled=true/)).toBe(true);
  });

  it("never sends a prompt larger than the local context window to the local model", async () => {
    const { host, router } = setup({ allowPaid: true, excludeProviders: [], localFallback: true });
    host.storage.set(STORAGE_KEY, allFreeAndSubCooling());
    host.addSession("s1", { providerID: "mockfree", id: "alpha" }, { agent: "build" });
    await router.init();
    const huge = `Fix the bug in src/app.ts ${"x".repeat(60_000)}`;
    await sendPrompt(router, host, "s1", "m1", huge);
    expect(host.localCalls).toHaveLength(0);
    expect(host.switches.at(-1)).toMatchObject({ providerID: "openrouter", id: "anthropic/claude-sonnet-4.5" });
    expect(host.hasLog(/tier=paid/)).toBe(true);
  });

  it("respects localFallback=false and the pinned localModel", async () => {
    const disabled = setup({ localFallback: false, allowPaid: true, excludeProviders: [] });
    disabled.host.storage.set(STORAGE_KEY, allFreeAndSubCooling());
    disabled.host.addSession("s1", { providerID: "mockfree", id: "alpha" }, { agent: "build" });
    await disabled.router.init();
    await sendPrompt(disabled.router, disabled.host, "s1", "m1", "hi");
    expect(disabled.host.localCalls).toHaveLength(0);
    expect(disabled.host.switches.at(-1)).toMatchObject({ providerID: "openrouter", id: "anthropic/claude-sonnet-4.5" });

    const pinned = setup({ localModel: "some/other-model", allowPaid: true, excludeProviders: [], localFallback: true });
    pinned.host.storage.set(STORAGE_KEY, allFreeAndSubCooling());
    pinned.host.addSession("s1", { providerID: "mockfree", id: "alpha" }, { agent: "build" });
    await pinned.router.init();
    await sendPrompt(pinned.router, pinned.host, "s1", "m1", "hi");
    expect(pinned.host.localCalls).toHaveLength(0);
    expect(pinned.host.switches.at(-1)).toMatchObject({ providerID: "openrouter", id: "anthropic/claude-sonnet-4.5" });
  });

  it("auto-detects a configured local model when localModel is not pinned", async () => {
    const auto = setup({ localModel: "", allowPaid: true, excludeProviders: [], localFallback: true });
    auto.host.storage.set(STORAGE_KEY, allFreeAndSubCooling());
    auto.host.addSession("s1", { providerID: "mockfree", id: "alpha" }, { agent: "build" });
    await auto.router.init();
    await sendPrompt(auto.router, auto.host, "s1", "m1", "hi");
    expect(auto.host.localCalls).toEqual(["lmstudio/qwen/qwen3-1.7b"]);
    expect(auto.host.switches.at(-1)).toMatchObject({ providerID: "lmstudio", id: "qwen/qwen3-1.7b" });
    expect(auto.host.hasLog(/action=switch .*model=lmstudio\/qwen\/qwen3-1\.7b tier=local/)).toBe(true);
  });

  it("disables local models by default when config omits localFallback", async () => {
    const cfg = resolveConfig({ storageKey: STORAGE_KEY, refreshMs: 0, excludeProviders: [], allowPaid: true }, {});
    expect(cfg.localModel).toBe("");
    expect(cfg.localFallback).toBe(false);
    const host = new FakeHost();
    const router = new SmartRouter(cfg, host);
    host.storage.set(STORAGE_KEY, allFreeAndSubCooling());
    host.addSession("s1", { providerID: "mockfree", id: "alpha" }, { agent: "build" });
    await router.init();
    await sendPrompt(router, host, "s1", "m1", "hi");
    expect(host.localCalls).toHaveLength(0);
    expect(host.switches.at(-1)?.providerID).not.toBe("lmstudio");
  });

  it("auto-detects local model when localFallback is enabled and localModel is empty", async () => {
    const cfg = resolveConfig(
      { storageKey: STORAGE_KEY, refreshMs: 0, excludeProviders: [], allowPaid: true, localFallback: true },
      {},
    );
    expect(cfg.localModel).toBe("");
    const host = new FakeHost();
    const router = new SmartRouter(cfg, host);
    host.storage.set(STORAGE_KEY, allFreeAndSubCooling());
    host.addSession("s1", { providerID: "mockfree", id: "alpha" }, { agent: "build" });
    await router.init();
    await sendPrompt(router, host, "s1", "m1", "hi");
    expect(host.switches.at(-1)).toMatchObject({ providerID: "lmstudio", id: "qwen/qwen3-1.7b" });
  });

  it("retries the next candidate when the local model cannot be started", async () => {
    const { host, router } = setup({ allowPaid: true, excludeProviders: [], localFallback: true });
    // The local model is the first pick, fails to start, and the router moves on to a paid model.
    const state = cooldownState({
      "model:mockfree/alpha": { until: NOW + 600_000 },
      "model:mockfree/beta": { until: NOW + 600_000 },
      "model:mockfree/gamma": { until: NOW + 600_000 },
      "model:mockfree/acme/omega": { until: NOW + 600_000 },
      "openrouter:free": { until: NOW + 600_000 },
      "model:opencode-go/beam-contributor": { until: NOW + 600_000 },
      "provider:opencode-go": { until: NOW + 600_000 },
    });
    host.storage.set(STORAGE_KEY, state);
    host.localResult = async () => false;
    host.addSession("s1", { providerID: "mockfree", id: "alpha" }, { agent: "build" });
    await router.init();
    await sendPrompt(router, host, "s1", "m1", "hi");
    expect(host.localCalls).toEqual(["lmstudio/qwen/qwen3-1.7b"]);
    expect(host.hasLog(/warn local-unavailable model=lmstudio\/qwen\/qwen3-1\.7b/)).toBe(true);
    expect(host.switches.at(-1)).toMatchObject({ providerID: "openrouter", id: "anthropic/claude-sonnet-4.5" });
  });
});

describe("SmartRouter resilience", () => {
  it("survives storage failures and keeps routing", async () => {
    const { host, router } = setup();
    host.addSession("s1", { providerID: "mockfree", id: "alpha" }, { agent: "build" });
    host.storageSet = async () => {
      throw new Error("disk full");
    };
    await sendPrompt(router, host, "s1", "m1", "Fix the TypeScript build error in src/app.ts");
    const event = retryEvent({
      sessionID: "s1",
      model: { providerID: "mockfree", id: "alpha" },
      error: { status: 429, message: "Rate limit exceeded: free-models-per-min" },
    });
    await router.onRetry(event);
    expect(event.decision).toEqual({ retry: true, delay: 40 });
    expect(host.switches.at(-1)).toMatchObject({ id: "gamma" });
    expect(host.hasLog(/warn state-save-failed error="Error: disk full"/)).toBe(true);
  });

  it("keeps the previous inventory when listing models fails", async () => {
    const { host, router } = setup();
    host.addSession("s1", { providerID: "mockfree", id: "gamma" }, { agent: "build" });
    await sendPrompt(router, host, "s1", "m1", "Fix the TypeScript build error in src/app.ts");
    expect(host.switches.at(-1)).toMatchObject({ id: "alpha" });

    host.listError = new Error("rpc down");
    host.addSession("s2", { providerID: "mockfree", id: "gamma" }, { agent: "build" });
    await sendPrompt(router, host, "s2", "m1", "Fix the TypeScript build error in src/app.ts");
    expect(host.switches.at(-1)).toMatchObject({ sessionID: "s2", id: "alpha" });
    expect(host.hasLog(/warn model-list-failed/)).toBe(true);
  });

  it("is a no-op when disabled", async () => {
    const { host, router } = setup({ enabled: false });
    host.addSession("s1", { providerID: "mockfree", id: "gamma" }, { agent: "build" });
    await sendPrompt(router, host, "s1", "m1", "Fix the TypeScript build error in src/app.ts");
    const input = { agent: "explore", prompt: "Explore the repo" };
    await router.onSubagentTool({ tool: "subagent", input });
    expect(host.switches).toHaveLength(0);
    expect(input).not.toHaveProperty("model");
    expect(host.logs).toHaveLength(0);
  });
});

describe("SmartRouter decision reporting", () => {
  it("reports a decision on prompt routing", async () => {
    const { host, router } = setup();
    host.addSession("s1", { providerID: "mockfree", id: "alpha" }, { agent: "build" });

    await sendPrompt(router, host, "s1", "m1", "Fix the TypeScript build error in src/app.ts");

    expect(host.decisions).toHaveLength(1);
    const d = host.decisions[0] as any;
    expect(d.id).toEqual(expect.any(String));
    expect(d.sessionID).toBe("s1");
    expect(d.requestKind).toBe("coding");
    expect(d.origin).toBe("plugin.prompt");
    expect(d.chosenProvider).toBe("mockfree");
    expect(d.chosenModel).toBe("alpha");
    expect(String(d.chosenTier)).toMatch(/^free/);
    expect(d.reason).toContain("keep");
    expect(d.estimatedInputTokens).toBeGreaterThan(0);
    expect(d.outputReserve).toEqual(expect.any(Number));
    expect(d.contextWindow).toBeGreaterThan(0);
    expect(d.utilization).toBeGreaterThan(0);
    expect(Array.isArray(d.rejected)).toBe(true);
    expect(d.createdAt).toBe(NOW);
  });

  it("reports a decision on session context routing", async () => {
    const { host, router } = setup();
    const event: any = {
      sessionID: "sctx",
      messages: [{ role: "user", content: "Fix the TypeScript build error in src/app.ts" }],
      tools: [],
      system: [],
    };

    const chosen = await router.onContext(event);

    expect(chosen.key).toBe("mockfree/alpha");
    expect(host.decisions).toHaveLength(1);
    const d = host.decisions[0] as any;
    expect(d.sessionID).toBe("sctx");
    expect(d.origin).toBe("plugin.context");
    expect(d.requestKind).toBe("coding");
    expect(d.chosenProvider).toBe("mockfree");
    expect(d.chosenModel).toBe("alpha");
    expect(d.reason).toContain("context");
  });

  it("reports a decision when fallback switches models", async () => {
    const { host, router } = setup();
    host.addSession("s1", { providerID: "mockfree", id: "alpha" }, { agent: "build" });
    await sendPrompt(router, host, "s1", "m1", "Fix the TypeScript build error in src/app.ts");
    host.decisions.length = 0;

    const event = retryEvent({
      sessionID: "s1",
      model: { providerID: "mockfree", id: "alpha" },
      error: { status: 429, message: "Rate limit exceeded: free-models-per-min" },
    });
    await router.onRetry(event);

    expect(event.decision).toEqual({ retry: true, delay: 40 });
    expect(host.decisions).toHaveLength(1);
    const d = host.decisions[0] as any;
    expect(d.origin).toBe("plugin.retry");
    expect(d.chosenModel).toBe("gamma");
    expect(d.reason).toContain("fallback:switch");
  });

  it("does not break routing when decision reporting fails", async () => {
    const { host, router } = setup();
    (host as any).reportDecision = async () => {
      throw new Error("daemon down");
    };
    host.addSession("s1", { providerID: "mockfree", id: "alpha" }, { agent: "build" });

    await sendPrompt(router, host, "s1", "m1", "Fix the TypeScript build error in src/app.ts");

    expect(host.switches).toHaveLength(0); // keep on alpha
    expect(host.hasLog(/warn decision-report-failed/)).toBe(true);
  });
});

