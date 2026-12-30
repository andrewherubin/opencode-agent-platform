/** Structural types shared by the router core. Kept independent from OpenCode's runtime types. */

export type TaskKind = "coding" | "reasoning" | "writing" | "quick" | "general" | "vision" | "explore";
export type RouteKind = TaskKind;

export type IssueKind =
  | "context_overflow"
  | "local_start"
  | "local_busy"
  | "timeout"
  | "other"
  | "rate_limit"
  | "quota"
  | "payment"
  | "auth"
  | "outage"
  | "unavailable"
  | "no_feasible_candidate"
  | "modality_missing"
  | "budget_exceeded";

export interface Issue {
  kind: IssueKind;
  message: string;
  at?: number;
  key?: string;
  [key: string]: unknown;
}

export type TaskStatus = "pending" | "running" | "completed" | "failed" | "cancelled";

export interface Task {
  id: string;
  status: TaskStatus;
  kind?: TaskKind;
  createdAt?: number;
  updatedAt?: number;
  [key: string]: unknown;
}

export interface LocalLease {
  id?: string;
  until?: number;
  [key: string]: unknown;
}

export interface RoutingDecision {
  chosenKey: string;
  tier: number;
  reason: string;
  rejected: Array<{ key: string; reason: string }>;
  estimatedInputTokens: number;
  outputReserve?: number;
  contextWindow?: number;
  utilization?: number;
  localLease?: LocalLease | null;
}

export type Decision = RoutingDecision;

export interface RawCost {
  input?: number;
  output?: number;
  cache?: { read?: number; write?: number };
  tier?: { type?: string; size?: number };
}

export interface RawModel {
  id?: string;
  modelID?: string;
  providerID: string;
  type?: string;
  family?: string;
  name?: string;
  cost?: RawCost[] | RawCost | null;
  capabilities?: {
    tools?: boolean;
    input?: string[];
    output?: string[];
    temperature?: boolean;
  };
  limit?: { context?: number; input?: number; output?: number };
  status?: string;
  enabled?: boolean;
  settings?: Record<string, unknown>;
  package?: string;
  variants?: unknown[];
}

export interface RawProvider {
  id: string;
  name?: string;
  activation?: string;
  package?: string;
  settings?: { baseURL?: string; [key: string]: unknown };
}

export interface Candidate {
  /** Stable key: `providerID/modelID`. */
  key: string;
  providerID: string;
  id: string;
  name: string;
  family?: string;
  context: number;
  maxOutput: number;
  inputModalities: string[];
  tools: boolean;
  status?: string;
  enabled: boolean;
  costTiers: { input: number; output: number }[];
  inputPrice: number;
  outputPrice: number;
  /** Zero-price cloud model (not local, not an OpenRouter meta-router). */
  free: boolean;
  local: boolean;
  /** 0 local, 1 free, 2 subscription, 3 paid. */
  tier: number;
  tierLabel: string;
  providerName?: string;
  baseURL?: string;
  raw: RawModel;
}

export interface ModelRefLike {
  providerID: string;
  id?: string;
  modelID?: string;
}

export type FailureKind = "rate_limit" | "quota" | "payment" | "auth" | "outage" | "unavailable";

export interface RawFailure {
  status?: number;
  type?: string;
  message?: string;
  response?: { body?: string } | undefined;
  retryAfterMs?: number;
}

export interface FailureAssessment {
  switchable: boolean;
  kind: FailureKind;
  status?: number;
  /** Cooldown keys to write (model:..., provider:..., openrouter:free, ...). */
  keys: string[];
  scope: "model" | "provider" | "openrouter-free" | "opencode-free";
  /** Epoch ms when the cooldown ends. */
  until: number;
  cooldownMs: number;
  retryAfterMs?: number;
  reason: string;
  modelKey: string;
  hitAt: number;
}

export interface CooldownEntry {
  key: string;
  kind: FailureKind;
  modelKey: string;
  startedAt: number;
  until: number;
  hits: number;
  reason: string;
  lastHitAt: number;
}

export interface RouterState {
  version: 1;
  cooldowns: Record<string, CooldownEntry>;
  issues?: Issue[];
}

export const STATE_VERSION = 1 as const;

export function emptyState(): RouterState {
  return { version: STATE_VERSION, cooldowns: {}, issues: [] };
}

export function modelKey(providerID: string, id: string): string {
  return `${providerID}/${id}`;
}

export function cooldownModelKey(key: string): string {
  return `model:${key}`;
}

export function cooldownProviderKey(providerID: string): string {
  return `provider:${providerID}`;
}

const LOCAL_PROVIDER_IDS = new Set([
  "lmstudio",
  "lm-studio",
  "ollama",
  "llamacpp",
  "llama.cpp",
  "llama-cpp",
  "local",
  "jan",
  "koboldcpp",
  "text-generation-webui",
  "localai",
  "gpt4all",
]);

export function isLocalProvider(providerID: string): boolean {
  return LOCAL_PROVIDER_IDS.has(providerID.trim().toLowerCase());
}

/** Best-effort tier label when only a provider/model ref is available (no cost info). */
export function inferTierLabel(providerID: string, modelID: string): string {
  const pid = providerID.trim().toLowerCase();
  const id = modelID;
  if (isLocalProvider(pid)) return "local";
  const free =
    pid === "opencode" ||
    (pid === "opencode-go" && /contributor|free/i.test(id)) ||
    (pid === "openrouter" && (id.endsWith(":free") || id === "openrouter/free"));
  if (free) {
    if (pid === "opencode") return "free:opencode";
    if (pid === "opencode-go") return "free:opencode-go";
    if (pid === "openrouter") return "free:openrouter";
    return "free:custom";
  }
  if (pid === "opencode-go") return "subscription:opencode-go";
  return "paid";
}

export function candidateFromRef(ref: ModelRefLike): Candidate {
  const providerID = String(ref.providerID ?? "unknown");
  const id = String(ref.id ?? ref.modelID ?? "unknown");
  const key = modelKey(providerID, id);
  const free =
    providerID === "opencode" ||
    (providerID === "opencode-go" && /contributor|free/i.test(id)) ||
    (providerID === "openrouter" && (id.endsWith(":free") || id === "openrouter/free"));
  const local = isLocalProvider(providerID);
  const subscription = !free && !local && providerID === "opencode-go";
  const raw: RawModel = { providerID, id };
  return {
    key,
    providerID,
    id,
    name: id,
    context: 128_000,
    maxOutput: 16_000,
    inputModalities: ["text"],
    tools: true,
    enabled: true,
    costTiers: [],
    inputPrice: 0,
    outputPrice: 0,
    free,
    local,
    tier: local ? 0 : free ? 1 : subscription ? 2 : 3,
    tierLabel: local ? "local" : free ? "free" : subscription ? "subscription:opencode-go" : "paid",
    raw,
  };
}
