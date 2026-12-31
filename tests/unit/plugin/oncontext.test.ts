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

describe("onContext context budget and auxiliary kinds", () => {
  function makeHost() {
    const inv = miniInventory();
    const host = {
      models: inv.models,
      providers: inv.providers,
      storage: new Map<string, unknown>(),
      logs: [] as string[],
      decisions: [] as any[],
      async listModels() { return this.models; },
      async listProviders() { return this.providers; },
      async switchModel() {},
      async getSession() { return undefined; },
      async ensureLocal() { return true; },
      async storageGet(key: string) { return this.storage.get(key); },
      async storageSet(key: string, value: unknown) { this.storage.set(key, value); },
      now() { return 1_800_000_000_000; },
      log(line: string) { this.logs.push(line); },
      async reportDecision(decision: any) { this.decisions.push(decision); },
    } as any as RouterHost & { logs: string[]; decisions: any[] };
    return host;
  }

  it("truncates a huge old tool-result message before estimation and replaces event.messages", async () => {
    const host = makeHost();
    const cfg = resolveConfig(
      { storageKey: "k", refreshMs: 0, excludeProviders: ["lmstudio"], contextBudgetTokens: 5000 },
      {},
    );
    const router = new SmartRouter(cfg, host);
    await router.init();

    const messages = [
      {
        role: "assistant",
        content: [{ type: "tool-result", id: "t1", name: "read", result: { type: "text", value: "x".repeat(200_000) } }],
      },
      { role: "user", content: "hi" },
      { role: "assistant", content: "yo" },
      { role: "user", content: "again" },
      { role: "assistant", content: "ok" },
      { role: "user", content: "once more" },
      { role: "assistant", content: "done" },
    ];
    const event: any = { sessionID: "s1", system: "sys", messages, tools: {} };
    const chosen = await router.onContext(event);

    expect(chosen).toBeDefined();
    expect(event.messages).not.toBe(messages);
    expect((event.messages[0].content as any)[0].result.value).toBe("[truncated ...]");
    // Recent messages still reference the original objects.
    expect(event.messages[6]).toBe(messages[6]);
    expect(host.logs.some((line) => /context action=prune before=\d+ after=\d+ parts=\d+ session=s1/.test(line))).toBe(true);
  });

  it("leaves small requests untouched", async () => {
    const host = makeHost();
    const cfg = resolveConfig({ storageKey: "k", refreshMs: 0, excludeProviders: ["lmstudio"] }, {});
    const router = new SmartRouter(cfg, host);
    await router.init();

    const messages = [{ role: "user", content: "Fix the TypeScript build error in src/app.ts" }];
    const event: any = { sessionID: "s1", messages, tools: {} };
    await router.onContext(event);

    expect(event.messages).toBe(messages);
    expect(host.logs.some((line) => /context action=prune/.test(line))).toBe(false);
  });

  it("routes a title-kind context as quick", async () => {
    const host = makeHost();
    const cfg = resolveConfig({ storageKey: "k", refreshMs: 0, excludeProviders: ["lmstudio"] }, {});
    const router = new SmartRouter(cfg, host);
    await router.init();

    const event: any = {
      sessionID: "s1",
      kind: "title",
      messages: [{ role: "user", content: "Create a short title for this conversation" }],
      tools: {},
    };
    const chosen = await router.onContext(event);

    expect(chosen).toBeDefined();
    expect(host.decisions[0].requestKind).toBe("quick");
    expect(host.decisions[0].chosenModel).toBe("beta");
  });

  it("routes a compaction-kind context as explore without errors", async () => {
    const host = makeHost();
    const cfg = resolveConfig({ storageKey: "k", refreshMs: 0, excludeProviders: ["lmstudio"] }, {});
    const router = new SmartRouter(cfg, host);
    await router.init();

    const event: any = {
      sessionID: "s1",
      kind: "compaction",
      messages: [{ role: "user", content: "Compress this conversation into a summary" }],
      tools: {},
    };
    const chosen = await router.onContext(event);

    expect(chosen).toBeDefined();
    expect(host.decisions[0].requestKind).toBe("explore");
    expect(host.decisions[0].chosenModel).toBe("acme/omega");
  });
});