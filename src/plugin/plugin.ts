import { Plugin } from "@opencode/plugin";
import { randomUUID } from "node:crypto";

import { resolveConfig } from "./config.js";
import { getDaemonClient } from "./daemon-client.js";
import { LocalManager } from "./local.js";
import { SmartRouter, type RouterHost } from "./router.js";
import { applyAgentProfiles } from "./agents.js";
import { registerPlatformTools } from "./tools.js";
import { pollUsageLimits } from "./usage-limits.js";
import { callIdFromEvent } from "./telemetry.js";
import { deriveTitleFromMessages } from "./titles.js";
import { LogForwarder } from "./log-forwarder.js";
import { createLogger, type LogLevel, type Logger } from "../core/logger.js";
import type { Candidate, Issue } from "../core/types.js";

type AnyRecord = Record<string, unknown>;

function asRecord(value: unknown): AnyRecord | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return value as AnyRecord;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function nowMs(): number {
  return Date.now();
}

function guard<T>(fn: () => T | Promise<T>, log: (line: string) => void, label: string): Promise<void> {
  return Promise.resolve()
    .then(fn)
    .then(() => undefined)
    .catch((error) => {
      log(`warn agent-platform ${label} failed error=${String(error)}`);
    });
}

function makeLineLogger(logger: Logger): (line: string) => void {
  return (line: string) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    const match = /^(debug|info|warn|error)\s+(.*)$/i.exec(trimmed);
    const level = (match ? match[1].toLowerCase() : "info") as LogLevel;
    logger.log(level, "plugin.log", trimmed);
  };
}

function createStorageFallback(ctx: any) {
  const mem = new Map<string, unknown>();
  const storage = ctx?.storage;
  return {
    async get(key: string): Promise<unknown> {
      if (storage && typeof storage.get === "function") {
        try {
          return await storage.get(key);
        } catch {
          // fall back
        }
      }
      return mem.get(key);
    },
    async set(key: string, value: unknown): Promise<void> {
      if (storage && typeof storage.set === "function") {
        try {
          await storage.set(key, value);
          return;
        } catch {
          // fall back
        }
      }
      mem.set(key, value);
    },
  };
}

function toIssueReport(issue: Issue, ts: number): AnyRecord {
  const anyIssue = issue as AnyRecord;
  return {
    key: asString(anyIssue.key) ?? `issue:${asString(anyIssue.kind) ?? "other"}:${ts}`,
    kind: asString(anyIssue.kind) ?? "other",
    scope: asString(anyIssue.scope) ?? "model",
    providerID: asString(anyIssue.providerID),
    modelID: asString(anyIssue.modelID),
    taskClass: asString(anyIssue.taskClass),
    reason: asString(anyIssue.message) ?? asString(anyIssue.reason) ?? "issue reported",
    until: asNumber(anyIssue.until) ?? ts + 60_000,
  };
}

function buildHost(args: {
  local: LocalManager;
  daemon: ReturnType<typeof getDaemonClient>;
  storage: { get(key: string): Promise<unknown>; set(key: string, value: unknown): Promise<void> };
  ctx: any;
  log: (line: string) => void;
  discoveredModel?: { id: string; contextLength?: number; maxContextLength?: number; loaded: boolean };
}): RouterHost {
  const { local, daemon, storage, ctx, log, discoveredModel } = args;

  const host: RouterHost = {
    async listModels(): Promise<readonly any[]> {
      let models: any[] = [];
      try {
        if (ctx?.model?.list) {
          const listed = await ctx.model.list();
          if (Array.isArray(listed)) models = listed as any[];
          else {
            // Some SDK shapes return {items: []} or {models: []}
            const rec = asRecord(listed);
            const items = rec?.items ?? rec?.models ?? rec?.data;
            if (Array.isArray(items)) models = items as any[];
          }
        }
      } catch (error) {
        log(`warn agent-platform listModels failed error=${String(error)}`);
      }

      // Ensure the discovered LM Studio model is present even if OpenCode's
      // inventory hasn't picked it up (e.g. server started after OpenCode).
      if (discoveredModel?.id) {
        const id = discoveredModel.id;
        const exists = models.some((m) => {
          const r = asRecord(m);
          const mid = asString(r?.id) ?? asString(r?.modelID);
          const pid = asString(r?.providerID);
          return pid === "lmstudio" && typeof mid === "string" && mid.toLowerCase() === id.toLowerCase();
        });
        if (!exists) {
          models = [
            ...models,
            {
              id,
              providerID: "lmstudio",
              name: id,
              cost: [],
              limit: {
                context: discoveredModel.contextLength ?? discoveredModel.maxContextLength ?? 0,
                output: 8192,
              },
              capabilities: { tools: true, input: ["text"], output: ["text"] },
              status: "active",
              enabled: true,
            },
          ];
        }
      }
      return models;
    },

    async listProviders(): Promise<readonly any[]> {
      try {
        if (ctx?.provider?.list) {
          const listed = await ctx.provider.list();
          if (Array.isArray(listed)) return listed as any[];
          const rec = asRecord(listed);
          const items = rec?.items ?? rec?.providers ?? rec?.data;
          if (Array.isArray(items)) return items as any[];
        }
      } catch {
        // ignore
      }
      return [];
    },

    async switchModel(sessionID: string, model: { providerID: string; id: string }): Promise<void> {
      // OpenCode V2 plugin API takes a single object input.
      const modelRef = { id: model.id, providerID: model.providerID };
      if (ctx?.session?.switchModel) {
        await ctx.session.switchModel({ sessionID, model: modelRef } as any);
        return;
      }
      // fallback for older hosts
      if (ctx?.session?.update) {
        await ctx.session.update({ sessionID, model: modelRef } as any);
        return;
      }
      throw new Error("session.switchModel unavailable");
    },

    async getSession(sessionID: string): Promise<any> {
      try {
        if (ctx?.session?.get) {
          // OpenCode V2 plugin API takes a single object input.
          const s = await ctx.session.get({ sessionID } as any);
          const rec = asRecord(s);
          if (!rec) return undefined;
          // Normalize to router's SessionSnapshot shape.
          const model = asRecord(rec.model);
          const providerID = asString(model?.providerID) ?? asString(rec.providerID);
          const id = asString(model?.id) ?? asString(model?.modelID) ?? asString(rec.modelID);
          const tokensIn = asNumber(rec.tokensInput) ?? asNumber(asRecord(rec.tokens)?.input);
          const metadata = asRecord(rec.metadata);
          const agentValue = rec.agent;
          return {
            agent: asString(agentValue) ?? asString(asRecord(agentValue)?.id) ?? asString(asRecord(agentValue)?.name),
            parentID: asString(rec.parentID) ?? asString(rec.parentId),
            model: providerID && id ? { providerID, id } : undefined,
            tokensInput: tokensIn,
            pinnedModel: asString(metadata?.pinnedModel) ?? asString(rec.pinnedModel),
          };
        }
      } catch {
        // ignore
      }
      return undefined;
    },

    async ensureLocal(candidate: Candidate): Promise<boolean> {
      if (candidate.baseURL) local.setBaseURL(candidate.baseURL);
      return local.ensure(candidate.id);
    },

    async storageGet(key: string): Promise<unknown> {
      return storage.get(key);
    },

    async storageSet(key: string, value: unknown): Promise<void> {
      await storage.set(key, value);
    },

    now: () => nowMs(),
    log,

    async reportCooldown(keys: string[], assessment: unknown, _ts: number): Promise<void> {
      const a = (assessment ?? {}) as Record<string, unknown>;
      await daemon.post("/api/cooldowns/report", {
        keys,
        kind: a.kind,
        reason: a.reason,
        until: a.until,
        scope: a.scope,
        hits: 1,
      });
    },

    async reportIssue(issue: Issue, ts: number): Promise<void> {
      await daemon.post("/api/issues/report", toIssueReport(issue, ts));
    },

    async acquireLease(slot: string, sessionID: string, requestID: string, ttlMs: number) {
      const res = await daemon.post<any>("/api/local/lease", { slot, sessionID, requestID, ttlMs });
      if (!res || typeof res !== "object") return { granted: false, reason: "daemon_unavailable" };
      return {
        granted: Boolean((res as any).granted),
        holder: asString((res as any).holder),
        expiresAt: asNumber((res as any).expiresAt),
        reason: asString((res as any).reason),
      };
    },

    async renewLease(slot: string, requestID: string, ttlMs: number): Promise<void> {
      await daemon.post("/api/local/lease/renew", { slot, requestID, ttlMs });
    },

    async releaseLease(slot: string, requestID: string): Promise<void> {
      await daemon.post("/api/local/lease/release", { slot, requestID });
    },

    async reportDecision(decision: unknown): Promise<void> {
      await daemon.post("/api/decisions", decision);
    },

    async reportCall(call: unknown): Promise<void> {
      await daemon.post("/api/calls", call);
    },
  };

  return host;
}

async function registerHook(
  cleanups: Array<() => void | Promise<void>>,
  log: (line: string) => void,
  label: string,
  fn: () => Promise<any>,
): Promise<void> {
  try {
    const reg = await fn();
    if (reg && typeof reg.dispose === "function") {
      cleanups.push(() => reg.dispose());
    } else if (typeof reg === "function") {
      cleanups.push(reg);
    }
  } catch (error) {
    log(`warn agent-platform ${label} registration failed error=${String(error)}`);
  }
}

export default Plugin.define({
  id: "agent-platform",
  async setup(ctx) {
   // Allow tests/operators to fully disable daemon interaction so the plugin
   // never auto-starts or talks to a real daemon (avoids polluting user data).
   if (process.env.AGENT_PLATFORM_DISABLED === "1" || process.env.AGENT_PLATFORM_DISABLED === "true") {
     return;
   }
    let config = resolveConfig((ctx as any).options ?? {}, process.env);
    const forwarder = new LogForwarder({
      baseURL: process.env.AGENT_PLATFORM_URL,
      token: process.env.AGENT_PLATFORM_TOKEN,
    });
    const durableLogger = createLogger({
      scope: "plugin",
      file: config.logFile,
      maxFileBytes: config.maxLogBytes,
      level: config.debug ? "debug" : "info",
      source: "plugin",
      onRecord: (record, line) => {
        // Keep console logging; OpenCode captures plugin output.
        console.log(line);
        forwarder.push(record);
      },
    });
    const log = makeLineLogger(durableLogger);
    const daemon = getDaemonClient({ log });

    // Auto-start daemon first; router still works with fallback if unavailable.
    await daemon.autoStartDaemon().catch((error) => {
      log(`warn agent-platform daemon autostart error=${String(error)}`);
    });

    // Sync local model settings from the daemon so the plugin uses the same
    // configuration the user edited in the dashboard.
    try {
      const settingsRes = await daemon.get<any>("/api/settings");
      const daemonSettings = asRecord(settingsRes?.settings) ?? asRecord(settingsRes);
      // Local LLM is disabled by default and cannot be enabled from the UI.
      // Keep env-var override for advanced use only.
      config.localFallback = false;
      if (typeof daemonSettings?.allowPaid === "boolean") config.allowPaid = daemonSettings.allowPaid;
      const daemonOutputReserve = asNumber(daemonSettings?.outputReserve);
      if (daemonOutputReserve !== undefined) config.outputReserve = Math.round(daemonOutputReserve);
      const daemonManualModel = daemonSettings?.manualModel;
      if (typeof daemonManualModel === "string") {
        config.manualModel = daemonManualModel.trim() || undefined;
      }
    } catch {
      // Daemon unavailable; fall back to env-based config.
    }

    const userContextCap = config.lmsContextLength > 0 ? config.lmsContextLength : 0;
    const local = new LocalManager({
      baseURL: config.localBaseURL,
      model: config.localModel,
      lmsBin: config.lmsBin || undefined,
      contextLength: userContextCap, // 0 = let LM Studio decide
      gpu: config.lmsGpu,
      ttlSeconds: config.lmsTtlSeconds,
      probeTimeoutMs: config.probeTimeoutMs,
      startTimeoutMs: config.startTimeoutMs,
      loadTimeoutMs: config.loadTimeoutMs,
      log,
    });

    // Discover local model from LM Studio only when local LLM usage is enabled.
    const discovered = config.localFallback
      ? await local.discoverModel(config.localModel).catch(() => undefined)
      : undefined;
    if (config.localFallback && !config.localModel.trim() && discovered?.id) {
      config.localModel = discovered.id;
      log(`info agent-platform discovered local model=${discovered.id} ctx=${discovered.contextLength ?? "unknown"}`);
    }
    // For routing, use the real context length when no explicit cap was set.
    if (config.localFallback && userContextCap === 0 && discovered?.contextLength && discovered.contextLength > 0) {
      config.lmsContextLength = discovered.contextLength;
    }

    const storage = createStorageFallback(ctx);
    const host = buildHost({ local, daemon, storage, ctx, log, discoveredModel: discovered });
    const router = new SmartRouter(config, host);

    try {
      await router.init();
    } catch (error) {
      log(`warn agent-platform router init failed error=${String(error)}`);
    }

    // Start the local model early so OpenCode's inventory can pick it up.
    if (config.localFallback && config.localModel.trim()) {
      void local.ensure(config.localModel).catch((error) => {
        log(`warn agent-platform local ensure failed error=${String(error)}`);
      });
    }

    const cleanups: Array<() => void | Promise<void>> = [];
    cleanups.push(() => forwarder.stop());

    // Register agent profiles.
    await registerHook(cleanups, log, "agent.transform", async () => {
      if ((ctx as any).agent?.transform) {
        return await (ctx as any).agent.transform((editor: any) => {
          applyAgentProfiles(editor);
        });
      }
      return undefined;
    });
    const activeLeases = new Map<string, { slot: string; requestID: string }>();

    const trackLease = (sessionID: string, slot: string, requestID: string) => {
      activeLeases.set(sessionID, { slot, requestID });
    };
    const releaseTrackedLease = async (sessionID: string) => {
      const lease = activeLeases.get(sessionID);
      if (!lease) return;
      activeLeases.delete(sessionID);
      await daemon.post("/api/local/lease/release", lease).catch(() => undefined);
    };

    // Wrap lease methods to track active leases for cleanup on session idle/end.
    const origAcquire = host.acquireLease!.bind(host);
    host.acquireLease = async (slot, sessionID, requestID, ttlMs) => {
      const res = await origAcquire(slot, sessionID, requestID, ttlMs);
      if (res.granted) trackLease(sessionID, slot, requestID);
      return res;
    };
    const origRelease = host.releaseLease!.bind(host);
    host.releaseLease = async (slot, requestID) => {
      for (const [sid, lease] of activeLeases) {
        if (lease.slot === slot && lease.requestID === requestID) activeLeases.delete(sid);
      }
      await origRelease(slot, requestID);
    };

    // Session hooks
    await registerHook(cleanups, log, "session.context", async () =>
      (ctx as any).session?.hook?.("context", (event: any) => guard(() => router.onContext(event), log, "session.context")),
    );
    await registerHook(cleanups, log, "session.prompt", async () =>
      (ctx as any).session?.hook?.("prompt", (event: any) =>
        guard(async () => {
          await router.onPrompt(event);
          await ensureOpencodeTask(event);
        }, log, "session.prompt"),
      ),
    );
    await registerHook(cleanups, log, "session.retry", async () =>
      (ctx as any).session?.hook?.("retry", (event: any) => guard(() => router.onRetry(event), log, "session.retry")),
    );
    await registerHook(cleanups, log, "session.http.response", async () =>
      (ctx as any).session?.hook?.("http.response", (event: any) => guard(() => router.onHttpResponse(event), log, "session.http.response")),
    );
    // Derive session titles from the first user message so OpenCode skips the
    // title-generation model request.
    await registerHook(cleanups, log, "session.title", async () =>
      (ctx as any).session?.hook?.("title", (event: any) => {
        if (!config.enabled) return;
        try {
          if (event?.result !== undefined) return;
          const title = deriveTitleFromMessages(event?.messages);
          if (title) event.result = title;
        } catch {
          // never break session.title
        }
      }),
    );

    // Tool hook
    await registerHook(cleanups, log, "tool.execute.before", async () =>
      (ctx as any).tool?.hook?.("execute.before", (event: any) => guard(() => router.onSubagentTool(event), log, "tool.execute.before")),
    );

    const projectPath = asString((ctx as any).location?.directory) ?? process.cwd();
    log(`info quarterdeck plugin starting project=${projectPath} pid=${process.pid}`);

    // Track OpenCode-originated prompts as platform tasks (origin=opencode; never executed by daemon executor).
    const opencodeSessions = new Map<string, { taskID: string; messageID?: string; child: boolean }>();
    const sessionModels = new Map<string, { providerID: string; modelID: string }>();
    const DAEMON_TASK_ID = process.env.QUARTERDECK_TASK_ID;
    const subagentPrefix = /^You are a subagent spawned by another session\.\s*/i;
    const ensureOpencodeTask = async (event: any): Promise<void> => {
      try {
        // Prompts started by the daemon executor already have a task; do not create a duplicate.
        if (DAEMON_TASK_ID) return;
        const sid = asString(event?.sessionID);
        if (!sid) return;
        const messageID = asString(event?.messageID);
        const existing = opencodeSessions.get(sid);
        if (existing && (!messageID || existing.messageID === messageID)) return;
        // If plugin restarted, in-memory map is empty; check daemon for an existing task for this session.
        if (!existing) {
          try {
            const listed = await daemon.get<{ items?: Array<{ id: string; policy?: string; status?: string }> }>("/api/tasks");
            const match = (listed?.items ?? []).find((t) => {
              try { return (JSON.parse(t.policy || "{}") as { sessionID?: string }).sessionID === sid; } catch { return false; }
            });
            if (match?.id) {
              opencodeSessions.set(sid, { taskID: match.id, messageID, child: false });
              log(`info restored existing task ${match.id} for session ${sid}`);
              return;
            }
          } catch { /* ignore */ }
        }
        const snapshot = await host.getSession?.(sid);
        const rawText = typeof event?.prompt?.text === "string" ? event.prompt.text : "";
        if (!rawText.trim()) return;
        const isPrefixedChild = subagentPrefix.test(rawText);
        const text = rawText.replace(subagentPrefix, "").trim() || rawText.trim();
        // Only the subagent preamble authoritatively marks a child session.
        // session.parentID alone is unreliable and caused parent orchestrators
        // to be tracked as subagent tasks.
        const isChild = isPrefixedChild;
        const agent = snapshot?.agent ?? (isChild ? "general" : "orchestrator");
        const parentKey = snapshot?.parentID;
        let parent = isChild && parentKey ? opencodeSessions.get(parentKey) : undefined;
        if (!parent && isChild && parentKey) {
          // Parent may predate a plugin reload: look up its tracked task by session ID in the daemon.
          try {
            const listed = await daemon.get<{ items?: Array<{ id: string; policy?: string }> }>("/api/tasks");
            const match = (listed?.items ?? []).find((task) => {
              try {
                const policy = JSON.parse(task.policy || "{}") as { sessionID?: string };
                return policy.sessionID === parentKey;
              } catch {
                return false;
              }
            });
            if (match?.id) parent = { taskID: match.id, child: false };
          } catch {
            // ignore lookup failure
          }
        }
        const res = await daemon.post<any>("/api/tasks", {
          projectPath,
          goal: text.slice(0, 8000),
          title: text.slice(0, 80),
          agent,
          parentTaskID: parent?.taskID,
          policy: { origin: "opencode", sessionID: sid },
        });
        const taskID = asString(res?.task?.id);
        if (!taskID) return;
        opencodeSessions.set(sid, { taskID, messageID, child: isChild });
        await daemon.post(`/api/tasks/${taskID}/status`, { status: "running" });
      } catch {
        // never break prompting
      }
    };
    const finishOpencodeTask = async (sessionID: string, status: "completed" | "failed", result?: unknown): Promise<void> => {
      const entry = opencodeSessions.get(sessionID);
      if (!entry) return;
      opencodeSessions.delete(sessionID);
      try {
        await daemon.post(`/api/tasks/${entry.taskID}/status`, { status, ...(result !== undefined ? { result } : {}) });
      } catch {
        // ignore
      }
    };
    const completeOpencodeTask = (sessionID: string): Promise<void> => finishOpencodeTask(sessionID, "completed");


    // Background event consumer
    let stopped = false;
    cleanups.push(() => {
      stopped = true;
    });

    const eventLoop = (async () => {
      try {
        const sub = (ctx as any).event?.subscribe?.();
        if (!sub || typeof sub[Symbol.asyncIterator] !== "function") return;
        for await (const ev of sub as AsyncIterable<any>) {
          if (stopped) break;
          try {
            const type = asString(ev?.type) ?? asString(ev?.event?.type) ?? "";
            const data = asRecord(ev?.data) ?? asRecord(ev?.event) ?? asRecord(ev) ?? {};

            if (type === "session.usage.recorded") {
              const providerID = asString(data.providerID) ?? asString(asRecord(data.model)?.providerID) ?? "unknown";
              const modelID = asString(data.modelID) ?? asString(asRecord(data.model)?.id) ?? asString(asRecord(data.model)?.modelID) ?? "unknown";
              const usage = asRecord(data.usage) ?? data;
              const sidForTask = asString(data.sessionID);
              let taskID = asString(data.taskID);
              if (!taskID && sidForTask) {
                const entry = opencodeSessions.get(sidForTask);
                if (entry?.taskID) taskID = entry.taskID;
                else {
                  try {
                    const listed = await daemon.get<{ items?: Array<{ id: string; policy?: string }> }>("/api/tasks");
                    const match = (listed?.items ?? []).find((t) => {
                      try { return (JSON.parse(t.policy || "{}") as { sessionID?: string }).sessionID === sidForTask; } catch { return false; }
                    });
                    if (match?.id) taskID = match.id;
                  } catch { /* ignore */ }
                }
              }
              const call = {
                id: callIdFromEvent(ev, data, randomUUID),
                // OpenCode session IDs are not daemon session rows; omit to satisfy FK.
                sessionID: undefined,
                taskID,
                agent: asString(data.agent),
                requestKind: asString(data.requestKind) ?? "chat",
                origin: asString(data.origin) ?? "plugin",
                providerID,
                modelID,
                tier: (asString(data.tier) ?? (await router.resolveTierLabel(providerID, modelID))) as any,
                inputTokens: asNumber(usage.inputTokens) ?? asNumber(usage.input_tokens) ?? 0,
                outputTokens: asNumber(usage.outputTokens) ?? asNumber(usage.output_tokens) ?? 0,
                reasoningTokens: asNumber(usage.reasoningTokens) ?? asNumber(usage.reasoning_tokens) ?? 0,
                cacheReadTokens: asNumber(usage.cacheReadTokens) ?? asNumber(usage.cache_read_tokens) ?? 0,
                cacheWriteTokens: asNumber(usage.cacheWriteTokens) ?? asNumber(usage.cache_write_tokens) ?? 0,
                reportedCost: asNumber(data.reportedCost),
                estimatedCost: asNumber(data.estimatedCost) ?? asNumber(data.reportedCost) ?? 0,
                latencyMs: asNumber(data.latencyMs),
                finishReason: asString(data.finishReason),
                status: asString(data.status) ?? "ok",
                errorKind: asString(data.errorKind),
                startedAt: asNumber(data.startedAt) ?? nowMs(),
                completedAt: asNumber(data.completedAt) ?? nowMs(),
              };
              await daemon.post("/api/calls", call);
            } else if (type === "session.model.selected") {
              const sid = asString(data.sessionID) ?? asString(asRecord(data.session)?.id);
              const model = asRecord(data.model);
              const providerID = asString(model?.providerID);
              const modelID = asString(model?.id);
              if (sid && providerID && modelID) sessionModels.set(sid, { providerID, modelID });
            } else if (type === "session.step.ended") {
              const sid = asString(data.sessionID) ?? asString(asRecord(data.session)?.id);
              const tokens = asRecord(data.tokens) ?? {};
              const cache = asRecord(tokens.cache) ?? {};
              const finish = asString(data.finish) ?? "stop";
              let providerID: string | undefined;
              let modelID: string | undefined;
              const tracked = sid ? sessionModels.get(sid) : undefined;
              if (tracked) { providerID = tracked.providerID; modelID = tracked.modelID; }
              if ((!providerID || !modelID) && sid) {
                const snap = await host.getSession?.(sid);
                const m = asRecord(snap?.model);
                providerID = providerID ?? asString(m?.providerID);
                modelID = modelID ?? asString(m?.id) ?? asString(m?.modelID);
              }
              if (sid && providerID && modelID) {
                let taskID = opencodeSessions.get(sid)?.taskID;
                if (!taskID) {
                  try {
                    const listed = await daemon.get<{ items?: Array<{ id: string; policy?: string }> }>("/api/tasks");
                    const match = (listed?.items ?? []).find((t) => {
                      try { return (JSON.parse(t.policy || "{}") as { sessionID?: string }).sessionID === sid; } catch { return false; }
                    });
                    if (match?.id) {
                      taskID = match.id;
                      opencodeSessions.set(sid, { taskID: match.id, child: false });
                      log(`info restored task ${taskID} for session ${sid} after plugin restart`);
                    }
                  } catch { /* ignore */ }
                }
                const agent = (await host.getSession?.(sid))?.agent;
                const cost = asNumber(data.cost) ?? 0;
                const call = {
                  id: callIdFromEvent(ev, data, randomUUID),
                  // OpenCode session IDs are not daemon session rows; omit to satisfy the FK.
                  sessionID: undefined,
                  taskID,
                  agent: asString(agent),
                  requestKind: "chat",
                  origin: "plugin.event",
                  providerID,
                  modelID,
                  tier: (await router.resolveTierLabel(providerID, modelID)) as any,
                  inputTokens: asNumber(tokens.input) ?? 0,
                  outputTokens: asNumber(tokens.output) ?? 0,
                  reasoningTokens: asNumber(tokens.reasoning) ?? 0,
                  cacheReadTokens: asNumber(cache.read) ?? 0,
                  cacheWriteTokens: asNumber(cache.write) ?? 0,
                  reportedCost: cost,
                  estimatedCost: cost,
                  latencyMs: undefined,
                  finishReason: finish,
                  status: finish === "error" ? "error" : "ok",
                  errorKind: finish === "error" ? "error" : undefined,
                  startedAt: nowMs(),
                  completedAt: nowMs(),
                };
                await daemon.post("/api/calls", call);
              }
            } else if (type === "session.idle") {
              const sessionID = asString(data.sessionID) ?? asString(asRecord(data.session)?.id);
              if (sessionID) {
                await releaseTrackedLease(sessionID);
                await completeOpencodeTask(sessionID);
              }
            } else if (type === "session.execution.succeeded") {
              const sessionID = asString(data.sessionID) ?? asString(asRecord(data.session)?.id);
              if (sessionID) await completeOpencodeTask(sessionID);
            } else if (type === "session.execution.failed" || type === "session.execution.interrupted") {
              const sessionID = asString(data.sessionID) ?? asString(asRecord(data.session)?.id);
              if (sessionID) {
                await releaseTrackedLease(sessionID);
                const error = asRecord(data.error);
                const reason = asString(error?.message) ?? type;
                await finishOpencodeTask(sessionID, "failed", { reason });
              }
            } else if (type === "session.created") {
              // no-op; router observes on prompt/context
            } else if (type.startsWith("session.execution.")) {
              const sessionID = asString(data.sessionID) ?? asString(asRecord(data.session)?.id);
              if (sessionID && /(\.ended|\.completed|\.failed|\.cancelled|\.idle)$/.test(type)) {
                await releaseTrackedLease(sessionID);
              }
              if (type.includes("usage") || data.usage) {
                const providerID = asString(data.providerID) ?? asString(asRecord(data.model)?.providerID);
                const modelID = asString(data.modelID) ?? asString(asRecord(data.model)?.id);
                if (providerID && modelID) {
                  const usage = asRecord(data.usage) ?? {};
                  let execTaskID = asString(data.taskID);
                  if (!execTaskID && sessionID) {
                    const entry = opencodeSessions.get(sessionID);
                    if (entry?.taskID) execTaskID = entry.taskID;
                    else {
                      try {
                        const listed = await daemon.get<{ items?: Array<{ id: string; policy?: string }> }>("/api/tasks");
                        const match = (listed?.items ?? []).find((t) => {
                          try { return (JSON.parse(t.policy || "{}") as { sessionID?: string }).sessionID === sessionID; } catch { return false; }
                        });
                        if (match?.id) execTaskID = match.id;
                      } catch { /* ignore */ }
                    }
                  }
                  await daemon.post("/api/calls", {
                    id: callIdFromEvent(ev, data, randomUUID),
                    // OpenCode session IDs are not daemon session rows; omit to satisfy FK.
                    sessionID: undefined,
                    taskID: execTaskID,
                    requestKind: asString(data.requestKind) ?? "execution",
                    origin: asString(data.origin) ?? "plugin.event",
                    providerID,
                    modelID,
                    tier: (asString(data.tier) ?? (await router.resolveTierLabel(providerID, modelID))) as any,
                    inputTokens: asNumber(usage.inputTokens) ?? 0,
                    outputTokens: asNumber(usage.outputTokens) ?? 0,
                    reasoningTokens: asNumber(usage.reasoningTokens) ?? 0,
                    cacheReadTokens: asNumber(usage.cacheReadTokens) ?? 0,
                    cacheWriteTokens: asNumber(usage.cacheWriteTokens) ?? 0,
                    reportedCost: asNumber(data.reportedCost) ?? asNumber(data.cost),
                    estimatedCost: asNumber(data.estimatedCost) ?? 0,
                    status: asString(data.status) ?? "ok",
                    startedAt: asNumber(data.startedAt) ?? nowMs(),
                    completedAt: asNumber(data.completedAt) ?? nowMs(),
                  });
                }
              }
            }
          } catch (error) {
            log(`warn agent-platform event handler failed error=${String(error)}`);
          }
        }
      } catch (error) {
        if (!stopped) log(`warn agent-platform event loop ended error=${String(error)}`);
      }
    })();

    cleanups.push(async () => {
      stopped = true;
      try {
        await Promise.race([eventLoop, new Promise((resolve) => setTimeout(resolve, 250))]);
      } catch {
        // ignore
      }
    });

    try {
      registerPlatformTools(ctx, {
        projectPath,
        taskIDForSession: (sessionID: string) => opencodeSessions.get(sessionID)?.taskID,
      });
    } catch (error) {
      log(`warn agent-platform tool registration failed error=${String(error)}`);
    }

    // Periodic usage-limits reporting + daemon-side evaluation (best-effort).
    const limitsTimer = setInterval(() => {
      void guard(async () => {
        await pollUsageLimits(daemon, ctx);
        await daemon.post("/api/limits/evaluate", {});
        await daemon.post("/api/budgets/evaluate", {});
      }, log, "usage-limits.poll");
    }, 60_000);
    (limitsTimer as unknown as { unref?: () => void }).unref?.();
    cleanups.push(() => clearInterval(limitsTimer));
    // Kick once on startup (non-blocking).
    void guard(async () => {
      await pollUsageLimits(daemon, ctx);
      await daemon.post("/api/limits/evaluate", {});
      await daemon.post("/api/budgets/evaluate", {});
    }, log, "usage-limits.initial");

    // Register this plugin instance with the daemon (best-effort).
    try {
      await daemon.post("/api/plugin_instances/register", { projectPath, capabilities: { pid: process.pid } });
    } catch {
      // ignore
    }

    const localLabel = config.localFallback ? (config.localModel || "auto") : "off";
    log(`info quarterdeck plugin ready daemon=${daemon.baseURL} local=${localLabel}`);

    return async () => {
      for (const cleanup of cleanups.reverse()) {
        try {
          await cleanup();
        } catch (error) {
          log(`warn agent-platform cleanup failed error=${String(error)}`);
        }
      }
    };
  },
});

