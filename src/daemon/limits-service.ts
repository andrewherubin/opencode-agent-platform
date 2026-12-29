import type { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import type { NotificationPayload } from "./notifications.js";
import { sendDesktopNotification, sendWebhook } from "./notifications.js";
import { evaluateBudgets as evaluateBudgetAlerts } from "./budget-service.js";

export interface AlertInput {
  type: string;
  severity: "info" | "warning" | "critical";
  title: string;
  message: string;
  data?: unknown;
}

export function createAlert(db: DatabaseSync, input: AlertInput): string {
  const id = randomUUID();
  db.prepare(
    `INSERT INTO alerts (id, type, severity, title, message, data, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, input.type, input.severity, input.title, input.message, JSON.stringify(input.data ?? {}), Date.now());
  return id;
}

export function listAlerts(db: DatabaseSync, unreadOnly = false, limit = 100): unknown[] {
  const where = unreadOnly ? "WHERE read_at IS NULL AND dismissed_at IS NULL" : "WHERE dismissed_at IS NULL";
  return db.prepare(`SELECT * FROM alerts ${where} ORDER BY created_at DESC LIMIT ?`).all(limit);
}

export function markAlertRead(db: DatabaseSync, id: string): void {
  db.prepare("UPDATE alerts SET read_at = ? WHERE id = ?").run(Date.now(), id);
}

export function dismissAlert(db: DatabaseSync, id: string): void {
  db.prepare("UPDATE alerts SET dismissed_at = ? WHERE id = ?").run(Date.now(), id);
}

export function upsertUsageLimit(
  db: DatabaseSync,
  input: {
    source: string;
    providerID?: string;
    window: string;
    percent: number;
    limited?: boolean;
    resetsAt: number;
    raw?: unknown;
  },
): void {
  db.prepare(
    `INSERT INTO usage_limits (source, provider_id, window, percent, limited, resets_at, raw, fetched_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(source, provider_id, window) DO UPDATE SET
       percent = excluded.percent,
       limited = excluded.limited,
       resets_at = excluded.resets_at,
       raw = excluded.raw,
       fetched_at = excluded.fetched_at`,
  ).run(
    input.source,
    input.providerID ?? null,
    input.window,
    input.percent,
    input.limited ? 1 : 0,
    input.resetsAt,
    JSON.stringify(input.raw ?? {}),
    Date.now(),
  );
}

export function evaluateUsageLimits(db: DatabaseSync, warnAt = 0.8, criticalAt = 0.95): string[] {
  const rows = db
    .prepare("SELECT * FROM usage_limits")
    .all() as Array<{ source: string; provider_id: string | null; window: string; percent: number; limited: number; resets_at: number }>;
  const created: string[] = [];
  for (const row of rows) {
    if (row.limited) {
      const id = createAlert(db, {
        type: "limit_exceeded",
        severity: "critical",
        title: `${row.source} ${row.window} limit reached`,
        message: `Usage is at ${(row.percent * 100).toFixed(0)}% and requests are being refused until reset.`,
        data: row,
      });
      created.push(id);
      void sendDesktopNotification({ title: "Limit exceeded", message: `${row.source} ${row.window}` });
    } else if (row.percent >= criticalAt) {
      const id = createAlert(db, {
        type: "limit_approaching",
        severity: "critical",
        title: `${row.source} ${row.window} near limit`,
        message: `Usage is at ${(row.percent * 100).toFixed(0)}%.`,
        data: row,
      });
      created.push(id);
    } else if (row.percent >= warnAt) {
      const id = createAlert(db, {
        type: "limit_approaching",
        severity: "warning",
        title: `${row.source} ${row.window} approaching limit`,
        message: `Usage is at ${(row.percent * 100).toFixed(0)}%.`,
        data: row,
      });
      created.push(id);
    }
  }
  return created;
}

export function evaluateBudgets(db: DatabaseSync): string[] {
  // Spend aggregation and budget enforcement live in budget-service; delegate so callers get alert IDs.
  return evaluateBudgetAlerts(db).alertIds;
}

export async function notify(_db: DatabaseSync, payload: NotificationPayload, webhookUrl?: string): Promise<void> {
  await sendDesktopNotification(payload);
  if (webhookUrl) await sendWebhook(webhookUrl, payload);
}
