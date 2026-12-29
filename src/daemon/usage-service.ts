import type { DatabaseSync } from "node:sqlite";
import type { CallReport, DecisionReport } from "../shared/protocol.js";

export function insertDecision(db: DatabaseSync, d: DecisionReport): void {
  // Validate FK references; drop any that no longer exist so telemetry never
  // fails on stale IDs.
  let sessionID = d.sessionID ?? null;
  if (sessionID) {
    const row = db.prepare("SELECT 1 FROM sessions WHERE id = ?").get(sessionID);
    if (!row) sessionID = null;
  }
  let taskID = d.taskID ?? null;
  if (taskID) {
    const row = db.prepare("SELECT 1 FROM tasks WHERE id = ?").get(taskID);
    if (!row) taskID = null;
  }

  db.prepare(
    `INSERT OR REPLACE INTO decisions
     (id, session_id, task_id, request_kind, origin, chosen_provider, chosen_model, chosen_tier,
      reason, estimated_input_tokens, output_reserve, context_window, utilization, rejected, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    d.id,
    sessionID,
    taskID,
    d.requestKind,
    d.origin,
    d.chosenProvider,
    d.chosenModel,
    d.chosenTier,
    d.reason,
    d.estimatedInputTokens,
    d.outputReserve,
    d.contextWindow,
    d.utilization,
    JSON.stringify(d.rejected ?? []),
    d.createdAt,
  );
}

export function insertCall(db: DatabaseSync, c: CallReport): void {
  // Validate FK references; drop any that no longer exist so telemetry never
  // fails (and never breaks subagent workflows) on stale IDs.
  let decisionID = c.decisionID ?? null;
  if (decisionID) {
    const row = db.prepare("SELECT 1 FROM decisions WHERE id = ?").get(decisionID);
    if (!row) decisionID = null;
  }
  let sessionID = c.sessionID ?? null;
  if (sessionID) {
    const row = db.prepare("SELECT 1 FROM sessions WHERE id = ?").get(sessionID);
    if (!row) sessionID = null;
  }
  let taskID = c.taskID ?? null;
  if (taskID) {
    const row = db.prepare("SELECT 1 FROM tasks WHERE id = ?").get(taskID);
    if (!row) taskID = null;
  }

  db.prepare(
    `INSERT OR REPLACE INTO model_calls
     (id, decision_id, session_id, task_id, agent, request_kind, origin, provider_id, model_id, tier,
      input_tokens, output_tokens, reasoning_tokens, cache_read_tokens, cache_write_tokens,
      reported_cost, estimated_cost, latency_ms, finish_reason, status, error_kind, started_at, completed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    c.id,
    decisionID,
    sessionID,
    taskID,
    c.agent ?? null,
    c.requestKind,
    c.origin,
    c.providerID,
    c.modelID,
    c.tier,
    c.inputTokens,
    c.outputTokens,
    c.reasoningTokens,
    c.cacheReadTokens,
    c.cacheWriteTokens,
    c.reportedCost ?? null,
    c.estimatedCost,
    c.latencyMs ?? null,
    c.finishReason ?? null,
    c.status,
    c.errorKind ?? null,
    c.startedAt,
    c.completedAt ?? null,
  );

  const day = new Date(c.startedAt).toISOString().slice(0, 10);
  db.prepare(
    `INSERT INTO usage_daily
     (day, project_id, task_id, agent, provider_id, model_id, tier,
      input_tokens, output_tokens, reasoning_tokens, cache_read_tokens, cache_write_tokens,
      reported_cost, estimated_cost, calls, failures)
     VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
     ON CONFLICT(day, project_id, task_id, agent, provider_id, model_id, tier) DO UPDATE SET
       input_tokens = input_tokens + excluded.input_tokens,
       output_tokens = output_tokens + excluded.output_tokens,
       reasoning_tokens = reasoning_tokens + excluded.reasoning_tokens,
       cache_read_tokens = cache_read_tokens + excluded.cache_read_tokens,
       cache_write_tokens = cache_write_tokens + excluded.cache_write_tokens,
       reported_cost = reported_cost + excluded.reported_cost,
       estimated_cost = estimated_cost + excluded.estimated_cost,
       calls = calls + 1,
       failures = failures + excluded.failures`,
  ).run(
    day,
    taskID,
    c.agent ?? null,
    c.providerID,
    c.modelID,
    c.tier,
    c.inputTokens,
    c.outputTokens,
    c.reasoningTokens,
    c.cacheReadTokens,
    c.cacheWriteTokens,
    c.reportedCost ?? 0,
    c.estimatedCost,
    c.status === "ok" ? 0 : 1,
  );
}

export interface UsageSummary {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reportedCost: number;
  estimatedCost: number;
  failures: number;
}

export function summarizeCalls(db: DatabaseSync, sinceMs?: number): UsageSummary {
  const where = sinceMs ? "WHERE started_at >= ?" : "";
  const params = sinceMs ? [sinceMs] : [];
  const row = db
    .prepare(
      `SELECT COUNT(*) AS calls,
              COALESCE(SUM(input_tokens),0) AS inputTokens,
              COALESCE(SUM(output_tokens),0) AS outputTokens,
              COALESCE(SUM(reasoning_tokens),0) AS reasoningTokens,
              COALESCE(SUM(cache_read_tokens),0) AS cacheReadTokens,
              COALESCE(SUM(cache_write_tokens),0) AS cacheWriteTokens,
              COALESCE(SUM(reported_cost),0) AS reportedCost,
              COALESCE(SUM(estimated_cost),0) AS estimatedCost,
              COALESCE(SUM(CASE WHEN status <> 'ok' THEN 1 ELSE 0 END),0) AS failures
       FROM model_calls ${where}`,
    )
    .get(...params) as unknown as UsageSummary & { calls: number };
  return row;
}
