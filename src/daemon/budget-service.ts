import type { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";

export type BudgetScope = "global" | "provider" | "model" | "agent" | "task" | "project" | string;
export type BudgetPeriod = "day" | "week" | "month" | "total" | string;
export type BudgetMetric = "cost" | "tokens" | string;
export type BudgetEnforce = "warn" | "block" | string;

export interface BudgetInput {
  scope: BudgetScope;
  scopeID?: string | null;
  period: BudgetPeriod;
  metric: BudgetMetric;
  limit: number;
  warnThreshold?: number;
  criticalThreshold?: number;
  enforce?: BudgetEnforce;
}

export interface BudgetRow {
  id: string;
  scope: string;
  scope_id: string | null;
  period: string;
  metric: string;
  limit_value: number;
  warn_threshold: number;
  critical_threshold: number;
  enforce: string;
  created_at: number;
  updated_at: number;
}

export interface BudgetStatus {
  budget: BudgetRow;
  spend: number;
  remaining: number;
  ratio: number;
  exceeded: boolean;
  warn: boolean;
  critical: boolean;
  periodStart: number | null;
}

export interface EvaluateBudgetsResult {
  alertIds: string[];
  blockedBudgetIds: string[];
  statuses: BudgetStatus[];
}

function nowMs(): number {
  return Date.now();
}

function asFiniteNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function normalizeScopeID(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function clamp01(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

function createBudgetAlert(
  db: DatabaseSync,
  input: { type: string; severity: "info" | "warning" | "critical"; title: string; message: string; data?: unknown },
): string {
  const id = randomUUID();
  db.prepare(
    `INSERT INTO alerts (id, type, severity, title, message, data, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, input.type, input.severity, input.title, input.message, JSON.stringify(input.data ?? {}), nowMs());
  return id;
}

export function createBudget(db: DatabaseSync, input: BudgetInput): BudgetRow {
  const now = nowMs();
  const id = randomUUID();
  const warnThreshold = clamp01(asFiniteNumber(input.warnThreshold, 0.8), 0.8);
  const criticalThreshold = clamp01(asFiniteNumber(input.criticalThreshold, 0.95), 0.95);
  db.prepare(
    `INSERT INTO budgets
     (id, scope, scope_id, period, metric, limit_value, warn_threshold, critical_threshold, enforce, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.scope,
    normalizeScopeID(input.scopeID),
    input.period,
    input.metric,
    asFiniteNumber(input.limit, 0),
    warnThreshold,
    criticalThreshold,
    input.enforce ?? "warn",
    now,
    now,
  );
  return getBudget(db, id)!;
}

export function listBudgets(db: DatabaseSync): BudgetRow[] {
  return db.prepare("SELECT * FROM budgets ORDER BY created_at DESC").all() as unknown as BudgetRow[];
}

export function getBudget(db: DatabaseSync, id: string): BudgetRow | undefined {
  return db.prepare("SELECT * FROM budgets WHERE id = ?").get(id) as unknown as BudgetRow | undefined;
}

export function deleteBudget(db: DatabaseSync, id: string): boolean {
  const result = db.prepare("DELETE FROM budgets WHERE id = ?").run(id);
  return Number(result.changes) > 0;
}

export function periodStartMs(period: string, now = nowMs()): number | null {
  const d = new Date(now);
  switch (period) {
    case "day": {
      d.setUTCHours(0, 0, 0, 0);
      return d.getTime();
    }
    case "week": {
      return now - 7 * 24 * 60 * 60 * 1000;
    }
    case "month": {
      d.setUTCDate(1);
      d.setUTCHours(0, 0, 0, 0);
      return d.getTime();
    }
    case "total":
      return null;
    default:
      return null;
  }
}

function scopeWhere(budget: BudgetRow): { where: string; params: Array<string | number> } {
  const clauses: string[] = [];
  const params: Array<string | number> = [];
  const scopeID = budget.scope_id;

  switch (budget.scope) {
    case "global":
      break;
    case "provider":
      if (scopeID) {
        clauses.push("mc.provider_id = ?");
        params.push(scopeID);
      }
      break;
    case "model":
      if (scopeID) {
        if (scopeID.includes("/")) {
          const [providerID, ...rest] = scopeID.split("/");
          const modelID = rest.join("/");
          clauses.push("mc.provider_id = ?");
          params.push(providerID);
          clauses.push("mc.model_id = ?");
          params.push(modelID);
        } else {
          clauses.push("mc.model_id = ?");
          params.push(scopeID);
        }
      }
      break;
    case "agent":
      if (scopeID) {
        clauses.push("mc.agent = ?");
        params.push(scopeID);
      }
      break;
    case "task":
      if (scopeID) {
        clauses.push("mc.task_id = ?");
        params.push(scopeID);
      }
      break;
    case "project":
      if (scopeID) {
        clauses.push("EXISTS (SELECT 1 FROM tasks t WHERE t.id = mc.task_id AND t.project_id = ?)");
        params.push(scopeID);
      }
      break;
    default:
      if (scopeID) {
        clauses.push("(mc.provider_id = ? OR mc.model_id = ? OR mc.agent = ? OR mc.task_id = ?)");
        params.push(scopeID, scopeID, scopeID, scopeID);
      }
      break;
  }

  return { where: clauses.length ? ` AND ${clauses.join(" AND ")}` : "", params };
}

export function computeSpend(db: DatabaseSync, budget: BudgetRow, now = nowMs()): { spend: number; periodStart: number | null } {
  const start = periodStartMs(budget.period, now);
  const metricExpr =
    budget.metric === "tokens"
      ? "COALESCE(SUM(mc.input_tokens + mc.output_tokens + mc.reasoning_tokens), 0)"
      : "COALESCE(SUM(CASE WHEN mc.reported_cost IS NOT NULL THEN mc.reported_cost ELSE mc.estimated_cost END), 0)";

  const { where: scopeWhereSql, params: scopeParams } = scopeWhere(budget);
  const whereParts: string[] = [];
  const params: Array<string | number> = [];

  if (start !== null) {
    whereParts.push("mc.started_at >= ?");
    params.push(start);
  }

  // Default paid-only for cash spend to avoid counting local/free usage as budget burn.
  if (budget.metric === "cost") {
    whereParts.push("mc.tier = ?");
    params.push("paid");
  }

  const whereSql = whereParts.length ? `WHERE ${whereParts.join(" AND ")}${scopeWhereSql}` : (scopeWhereSql ? `WHERE 1=1${scopeWhereSql}` : "");
  const row = db
    .prepare(`SELECT ${metricExpr} AS spend FROM model_calls mc ${whereSql}`)
    .get(...params, ...scopeParams) as { spend: number } | undefined;

  return { spend: Number(row?.spend ?? 0), periodStart: start };
}

export function recordSpend(db: DatabaseSync, budgetId: string, amount: number, note?: string): void {
  // Manual spend adjustment hook. Stored as an event for auditability; budget evaluation uses model_calls aggregation.
  db.prepare(
    `INSERT INTO events (id, type, aggregate_type, aggregate_id, data, created_at)
     VALUES (?, 'budget.spend_recorded', 'budget', ?, ?, ?)`,
  ).run(randomUUID(), budgetId, JSON.stringify({ amount, note: note ?? null }), nowMs());
}

function hasRecentBudgetAlert(db: DatabaseSync, budgetId: string, type: string, severity: string, since: number): boolean {
  const row = db
    .prepare(
      `SELECT id FROM alerts
       WHERE type = ? AND severity = ? AND dismissed_at IS NULL AND created_at >= ?
         AND json_extract(data, '$.budgetId') = ?
       ORDER BY created_at DESC LIMIT 1`,
    )
    .get(type, severity, since, budgetId) as { id: string } | undefined;
  return !!row;
}

function setBlockedBudgets(db: DatabaseSync, blockedBudgetIds: string[]): void {
  db.prepare(
    `INSERT INTO settings (key, value, updated_at)
     VALUES ('budget.blocked', ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(JSON.stringify(blockedBudgetIds), nowMs());
}

export function getBlockedBudgetIds(db: DatabaseSync): string[] {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'budget.blocked'").get() as { value: string } | undefined;
  if (!row?.value) return [];
  try {
    const parsed = JSON.parse(row.value);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

export function getBudgetStatus(db: DatabaseSync, budget: BudgetRow, now = nowMs()): BudgetStatus {
  const { spend, periodStart } = computeSpend(db, budget, now);
  const limit = Number(budget.limit_value ?? 0);
  const ratio = limit > 0 ? spend / limit : spend > 0 ? Infinity : 0;
  const warn = ratio >= Number(budget.warn_threshold ?? 0.8);
  const critical = ratio >= Number(budget.critical_threshold ?? 0.95);
  const exceeded = limit > 0 ? spend >= limit : spend > 0;
  return { budget, spend, remaining: limit - spend, ratio, exceeded, warn, critical, periodStart };
}

export function evaluateBudgets(db: DatabaseSync, now = nowMs()): EvaluateBudgetsResult {
  const budgets = listBudgets(db);
  const alertIds: string[] = [];
  const blockedBudgetIds: string[] = [];
  const statuses: BudgetStatus[] = [];

  for (const budget of budgets) {
    const status = getBudgetStatus(db, budget, now);
    statuses.push(status);

    const dedupeSince = status.periodStart ?? (now - 24 * 60 * 60 * 1000);
    const label = budget.scope_id ? `${budget.scope}:${budget.scope_id}` : budget.scope;
    const metricLabel = budget.metric === "tokens" ? "tokens" : "cost";
    const spendLabel = budget.metric === "tokens" ? `${Math.round(status.spend)}` : status.spend.toFixed(4);
    const limitLabel = budget.metric === "tokens" ? `${Math.round(Number(budget.limit_value))}` : Number(budget.limit_value).toFixed(4);

    if (status.exceeded) {
      if (!hasRecentBudgetAlert(db, budget.id, "budget_exceeded", "critical", dedupeSince)) {
        alertIds.push(
          createBudgetAlert(db, {
            type: "budget_exceeded",
            severity: "critical",
            title: `Budget exceeded (${label})`,
            message: `${metricLabel} spend ${spendLabel} reached limit ${limitLabel} for ${budget.period} budget.`,
            data: { budgetId: budget.id, scope: budget.scope, scopeID: budget.scope_id, period: budget.period, metric: budget.metric, spend: status.spend, limit: budget.limit_value, ratio: status.ratio, enforce: budget.enforce },
          }),
        );
      }
      if (budget.enforce === "block") blockedBudgetIds.push(budget.id);
    } else if (status.critical) {
      if (!hasRecentBudgetAlert(db, budget.id, "budget_critical", "critical", dedupeSince)) {
        alertIds.push(
          createBudgetAlert(db, {
            type: "budget_critical",
            severity: "critical",
            title: `Budget near limit (${label})`,
            message: `${metricLabel} spend ${spendLabel} is at ${(status.ratio * 100).toFixed(0)}% of ${limitLabel} (${budget.period}).`,
            data: { budgetId: budget.id, scope: budget.scope, scopeID: budget.scope_id, period: budget.period, metric: budget.metric, spend: status.spend, limit: budget.limit_value, ratio: status.ratio, enforce: budget.enforce },
          }),
        );
      }
    } else if (status.warn) {
      if (!hasRecentBudgetAlert(db, budget.id, "budget_warning", "warning", dedupeSince)) {
        alertIds.push(
          createBudgetAlert(db, {
            type: "budget_warning",
            severity: "warning",
            title: `Budget warning (${label})`,
            message: `${metricLabel} spend ${spendLabel} is at ${(status.ratio * 100).toFixed(0)}% of ${limitLabel} (${budget.period}).`,
            data: { budgetId: budget.id, scope: budget.scope, scopeID: budget.scope_id, period: budget.period, metric: budget.metric, spend: status.spend, limit: budget.limit_value, ratio: status.ratio, enforce: budget.enforce },
          }),
        );
      }
    }
  }

  setBlockedBudgets(db, blockedBudgetIds);
  return { alertIds, blockedBudgetIds, statuses };
}
