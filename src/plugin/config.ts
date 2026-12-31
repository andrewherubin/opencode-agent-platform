import os from "node:os";
import path from "node:path";

export interface RouterConfig {
  enabled: boolean;
  debug: boolean;
  dryRun: boolean;
  allowPaid: boolean;
  localBeforePaid: boolean;
  localFallback: boolean;
  localModel: string;
  lmsBin: string;
  lmsContextLength: number;
  lmsGpu: string;
  lmsTtlSeconds: number;
  localBaseURL: string;
  retryDelayMs: number;
  refreshMs: number;
  logFile: string;
  maxLogBytes: number;
  storageKey: string;
  observeHttp: boolean;
  probeTimeoutMs: number;
  startTimeoutMs: number;
  loadTimeoutMs: number;
  includeProviders: string[];
  excludeProviders: string[];
  outputReserve: number;
  /** Relative per-request context budget in tokens; larger accumulated history is
   *  pruned of old tool-result payloads before estimation. 0 disables pruning. */
  contextBudgetTokens: number;
  manualModel?: string;
}

// When localModel is not explicitly configured, the router auto-detects local models from inventory.
export const DEFAULT_LOCAL_MODEL = "";
export const DEFAULT_STORAGE_KEY = "smart-router:state:v1";
export const DEFAULT_LOCAL_URL = "http://127.0.0.1:1234/v1";

type RawOptions = Readonly<Record<string, unknown>>;

function firstDefined(...values: unknown[]): unknown {
  for (const value of values) {
    if (value !== undefined && value !== null) return value;
  }
  return undefined;
}

function boolValue(value: unknown, fallback: boolean): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (["1", "true", "yes", "on", "enabled"].includes(normalized)) return true;
    if (["0", "false", "no", "off", "disabled", ""].includes(normalized)) return false;
  }
  return fallback;
}

function numberValue(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function stringValue(value: unknown, fallback: string): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number") return String(value);
  return fallback;
}

function listValue(value: unknown): string[] {
  const raw = Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : [];
  return raw
    .filter((entry): entry is string => typeof entry === "string")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

export function defaultLogFile(env: NodeJS.ProcessEnv = process.env): string {
  const configDir = env.OPENCODE_CONFIG_DIR?.trim() || path.join(os.homedir(), ".config", "opencode");
  return path.join(configDir, "smart-router.log");
}

export function resolveConfig(
  options: RawOptions = {},
  env: NodeJS.ProcessEnv = process.env,
): RouterConfig {
  const opt = (key: string): unknown => options[key];
  const envRaw = (key: string): string | undefined => env[key];

  const logFileRaw = firstDefined(opt("logFile"), envRaw("SMART_ROUTER_LOG_FILE"));
  const logFile = logFileRaw === undefined ? defaultLogFile(env) : stringValue(logFileRaw, "");

  const localModelRaw = firstDefined(opt("localModel"), envRaw("SMART_ROUTER_LOCAL_MODEL"));
  const localModel = localModelRaw === undefined ? DEFAULT_LOCAL_MODEL : stringValue(localModelRaw, DEFAULT_LOCAL_MODEL);

  return {
    enabled: boolValue(firstDefined(opt("enabled"), envRaw("SMART_ROUTER_ENABLED"), envRaw("SMART_ROUTER_DISABLED") === "1" ? "0" : undefined), true),
    debug: boolValue(firstDefined(opt("debug"), envRaw("SMART_ROUTER_DEBUG")), false),
    dryRun: boolValue(firstDefined(opt("dryRun"), envRaw("SMART_ROUTER_DRY_RUN")), false),
    allowPaid: boolValue(firstDefined(opt("allowPaid"), envRaw("SMART_ROUTER_ALLOW_PAID")), true),
    localBeforePaid: boolValue(firstDefined(opt("localBeforePaid"), envRaw("SMART_ROUTER_LOCAL_BEFORE_PAID")), true),
    // Local LLM usage is opt-in. When disabled, only non-local providers are considered.
    localFallback: boolValue(firstDefined(opt("localFallback"), envRaw("SMART_ROUTER_LOCAL_FALLBACK")), false),
    localModel,
    lmsBin: stringValue(firstDefined(opt("lmsBin"), envRaw("SMART_ROUTER_LMS_BIN")), ""),
    lmsContextLength: Math.round(numberValue(firstDefined(opt("lmsContextLength"), envRaw("SMART_ROUTER_LMS_CONTEXT")), 0, 0, 131_072)),
    lmsGpu: stringValue(firstDefined(opt("lmsGpu"), envRaw("SMART_ROUTER_LMS_GPU")), "max"),
    lmsTtlSeconds: Math.round(numberValue(firstDefined(opt("lmsTtlSeconds"), envRaw("SMART_ROUTER_LMS_TTL")), 600, 0, 86_400)),
    localBaseURL: stringValue(firstDefined(opt("localBaseURL"), envRaw("SMART_ROUTER_LMS_URL")), DEFAULT_LOCAL_URL),
    retryDelayMs: Math.round(numberValue(firstDefined(opt("retryDelayMs"), envRaw("SMART_ROUTER_RETRY_DELAY_MS")), 40, 1, 10_000)),
    refreshMs: Math.round(numberValue(firstDefined(opt("refreshMs"), envRaw("SMART_ROUTER_REFRESH_MS")), 1500, 0, 600_000)),
    logFile,
    maxLogBytes: Math.round(numberValue(firstDefined(opt("maxLogBytes"), envRaw("SMART_ROUTER_MAX_LOG_BYTES")), 2_000_000, 1024, 100_000_000)),
    storageKey: stringValue(firstDefined(opt("storageKey"), envRaw("SMART_ROUTER_STORAGE_KEY")), DEFAULT_STORAGE_KEY),
    observeHttp: boolValue(firstDefined(opt("observeHttp"), envRaw("SMART_ROUTER_OBSERVE_HTTP")), true),
    probeTimeoutMs: Math.round(numberValue(firstDefined(opt("probeTimeoutMs"), envRaw("SMART_ROUTER_PROBE_TIMEOUT_MS")), 1500, 100, 30_000)),
    startTimeoutMs: Math.round(numberValue(firstDefined(opt("startTimeoutMs"), envRaw("SMART_ROUTER_START_TIMEOUT_MS")), 40_000, 1000, 300_000)),
    loadTimeoutMs: Math.round(numberValue(firstDefined(opt("loadTimeoutMs"), envRaw("SMART_ROUTER_LOAD_TIMEOUT_MS")), 150_000, 1000, 600_000)),
    includeProviders: listValue(firstDefined(opt("providers"), opt("includeProviders"), envRaw("SMART_ROUTER_PROVIDERS"))),
    excludeProviders: listValue(firstDefined(opt("excludeProviders"), envRaw("SMART_ROUTER_EXCLUDE_PROVIDERS"))),
    outputReserve: Math.round(numberValue(firstDefined(opt("outputReserve"), envRaw("SMART_ROUTER_OUTPUT_RESERVE")), 4096, 0, 1_000_000)),
    contextBudgetTokens: Math.round(
      numberValue(
        firstDefined(opt("contextBudgetTokens"), envRaw("SMART_ROUTER_CONTEXT_BUDGET")),
        100_000,
        0,
        2_000_000,
      ),
    ),
    manualModel: stringValue(firstDefined(opt("manualModel"), envRaw("SMART_ROUTER_MANUAL_MODEL")), "") || undefined,
  };
}