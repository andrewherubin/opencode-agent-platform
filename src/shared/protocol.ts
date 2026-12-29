// Shared protocol types between daemon, plugin and CLI.

export interface HealthResponse {
  status: "ok";
  version: string;
  pid: number;
  startedAt: number;
  home: string;
}

export interface ApiError {
  code: string;
  message: string;
  details?: unknown;
}

export type Tier = "local" | "free" | "subscription" | "paid";

export interface LeaseAcquireRequest {
  slot: string;
  sessionID: string;
  requestID: string;
  agent?: string;
  ttlMs?: number;
}

export interface LeaseAcquireResponse {
  granted: boolean;
  holder?: string;
  expiresAt?: number;
  reason?: string;
}

export interface LeaseRenewRequest {
  slot: string;
  requestID: string;
  ttlMs?: number;
}

export interface LeaseReleaseRequest {
  slot: string;
  requestID: string;
}

export interface CooldownReportRequest {
  keys: string[];
  kind: string;
  reason: string;
  until: number;
  modelKey?: string;
  providerID?: string;
  scope?: string;
  hits?: number;
}

export interface IssueReportRequest {
  key: string;
  kind: string;
  scope: string;
  providerID?: string;
  modelID?: string;
  taskClass?: string;
  reason: string;
  until: number;
}

export interface DecisionReport {
  id: string;
  sessionID?: string;
  taskID?: string;
  requestKind: string;
  origin: string;
  chosenProvider: string;
  chosenModel: string;
  chosenTier: Tier;
  reason: string;
  estimatedInputTokens: number;
  outputReserve: number;
  contextWindow: number;
  utilization: number;
  rejected: Array<{ model: string; reason: string }>;
  localLease?: string;
  createdAt: number;
}

export interface CallReport {
  id: string;
  decisionID?: string;
  sessionID?: string;
  taskID?: string;
  agent?: string;
  requestKind: string;
  origin: string;
  providerID: string;
  modelID: string;
  tier: Tier;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reportedCost?: number;
  estimatedCost: number;
  latencyMs?: number;
  finishReason?: string;
  status: string;
  errorKind?: string;
  startedAt: number;
  completedAt?: number;
}
