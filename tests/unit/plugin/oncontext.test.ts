import { describe, expect, it } from "vitest";
import { resolveConfig } from "../../../src/plugin/config.js";
import { SmartRouter, type RouterHost } from "../../../src/plugin/router.js";
import { miniInventory } from "../../helpers/mini.js";

describe("onContext", () => {
  it("overrides event.model", async () => {
    const inv = miniInventory();
    const host: RouterHost = {
      models: inv.models,
      providers: inv.providers,
      switches: [],
      storage: new Map(),
      async listModels() { return this.models; },
      async listProviders() { return this.providers; },
      async switchModel() {},
      async getSession() { return undefined; },
      async ensureLocal() { return true; },
      async storageGet(key: string) { return this.storage.get(key); },
      async storageSet(key: string, value: unknown) { this.storage.set(key, value); },
      now() { return 1_800_000_000_000; },
      log() {},
    } as any;
    const cfg = resolveConfig({ storageKey: "k", refreshMs: 0, excludeProviders: ["lmstudio"] }, {});
    const router = new SmartRouter(cfg, host);
    await router.init();
    const event: any = {
      sessionID: "s1",
      system: "You are helpful",
      messages: [{ role: "user", content: "Fix the TypeScript build error in src/app.ts" }],
      tools: {},
    };
    const chosen = await router.onContext(event);
    expect(event.model).toBeDefined();
    expect(chosen).toBeDefined();
  });

  it("throws NO_ELIGIBLE_MODEL when none eligible", async () => {
    const inv = miniInventory();
    const host: RouterHost = {
      models: inv.models,
      providers: inv.providers,
      storage: new Map(),
      async listModels() { return this.models; },
      async listProviders() { return this.providers; },
      async switchModel() {},
      async ensureLocal() { return true; },
      async storageGet(key: string) { return this.storage.get(key); },
      async storageSet(key: string, value: unknown) { this.storage.set(key, value); },
      now() { return 1_800_000_000_000; },
    } as any;
    const cfg = resolveConfig({ storageKey: "k", refreshMs: 0, includeProviders: ["nope"] }, {});
    const router = new SmartRouter(cfg, host);
    await router.init();
    const event: any = { messages: [{ role: "user", content: "hi" }] };
    let thrown: any;
    try { await router.onContext(event); } catch (e) { thrown = e; }
    expect(thrown?.code).toBe("NO_ELIGIBLE_MODEL");
  });
});