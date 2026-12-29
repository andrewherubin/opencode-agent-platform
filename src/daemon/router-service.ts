import type { DatabaseSync } from "node:sqlite";
import type { IssueReportRequest, LeaseAcquireRequest, LeaseRenewRequest, LeaseReleaseRequest } from "../shared/protocol.js";

export interface CooldownInput {
  key: string;
  scope: string;
  reason: string;
  until: number;
  hits?: number;
}

export interface CooldownRow {
  key: string;
  scope: string;
  reason: string;
  hits: number;
  started_at: number;
  until: number;
  last_hit_at: number;
  updated_at: number;
}

export interface IssueRow {
  key: string;
  scope: string;
  kind: string;
  provider_id: string | null;
  model_id: string | null;
  task_class: string | null;
  reason: string;
  hits: number;
  first_seen_at: number;
  last_seen_at: number;
  until: number;
  status: string;
  resolution: string | null;
  updated_at: number;
}

export interface LeaseRow {
  slot: string;
  holder_session_id: string | null;
  holder_request_id: string | null;
  agent: string | null;
  acquired_at: number;
  renewed_at: number;
  expires_at: number;
}

export interface LeaseAcquireResult {
  granted: boolean;
  holder?: string;
  expiresAt?: number;
  reason?: string;
}

export interface LeaseRenewResult {
  granted: boolean;
  holder?: string;
  expiresAt?: number;
  reason?: string;
}

export interface LeaseReleaseResult {
  released: boolean;
}

const ISSUE_DEDUP_WINDOW_MS = 10_000;
const DEFAULT_LEASE_TTL_MS = 30_000;

function nowMs(): number {
  return Date.now();
}

export function upsertCooldown(db: DatabaseSync, input: CooldownInput, now = nowMs()): CooldownRow {
  const hits = input.hits ?? 1;
  db.prepare(
    `INSERT INTO cooldowns (key, scope, reason, hits, started_at, until, last_hit_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET
       scope = excluded.scope,
       reason = excluded.reason,
       until = MAX(cooldowns.until, excluded.until),
       hits = cooldowns.hits + excluded.hits,
       last_hit_at = excluded.last_hit_at,
       updated_at = excluded.updated_at`,
  ).run(input.key, input.scope, input.reason, hits, now, input.until, now, now);
  const row = db.prepare(`SELECT * FROM cooldowns WHERE key = ?`).get(input.key) as unknown as CooldownRow;
  return row;
}

export function listCooldowns(db: DatabaseSync, now?: number): CooldownRow[] {
  if (typeof now === "number") {
    return db
      .prepare(`SELECT * FROM cooldowns WHERE until > ? ORDER BY until DESC, key ASC`)
      .all(now) as unknown as CooldownRow[];
  }
  return db.prepare(`SELECT * FROM cooldowns ORDER BY until DESC, key ASC`).all() as unknown as CooldownRow[];
}

export function clearCooldown(db: DatabaseSync, key: string): boolean {
  const result = db.prepare(`DELETE FROM cooldowns WHERE key = ?`).run(key);
  return Number(result.changes) > 0;
}

export function isActive(db: DatabaseSync, key: string, now = nowMs()): boolean {
  const row = db.prepare(`SELECT 1 AS ok FROM cooldowns WHERE key = ? AND until > ? LIMIT 1`).get(key, now) as
    | { ok: number }
    | undefined;
  return !!row;
}

export function reportIssue(db: DatabaseSync, req: IssueReportRequest, now = nowMs()): IssueRow {
  const existing = db.prepare(`SELECT * FROM issues WHERE key = ?`).get(req.key) as unknown as IssueRow | undefined;
  if (!existing) {
    db.prepare(
      `INSERT INTO issues
       (key, scope, kind, provider_id, model_id, task_class, reason, hits, first_seen_at, last_seen_at, until, status, resolution, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, 'open', NULL, ?)`,
    ).run(
      req.key,
      req.scope,
      req.kind,
      req.providerID ?? null,
      req.modelID ?? null,
      req.taskClass ?? null,
      req.reason,
      now,
      now,
      req.until,
      now,
    );
  } else {
    const withinDedup = now - existing.last_seen_at < ISSUE_DEDUP_WINDOW_MS;
    const hits = withinDedup ? existing.hits : existing.hits + 1;
    const until = Math.max(existing.until, req.until);
    db.prepare(
      `UPDATE issues
       SET scope = ?, kind = ?, provider_id = ?, model_id = ?, task_class = ?,
           reason = ?, hits = ?, last_seen_at = ?, until = ?, status = 'open', resolution = NULL, updated_at = ?
       WHERE key = ?`,
    ).run(
      req.scope,
      req.kind,
      req.providerID ?? null,
      req.modelID ?? null,
      req.taskClass ?? null,
      req.reason,
      hits,
      now,
      until,
      now,
      req.key,
    );
  }
  return db.prepare(`SELECT * FROM issues WHERE key = ?`).get(req.key) as unknown as IssueRow;
}

export function listIssues(db: DatabaseSync, status?: string): IssueRow[] {
  if (status) {
    return db
      .prepare(`SELECT * FROM issues WHERE status = ? ORDER BY updated_at DESC, key ASC`)
      .all(status) as unknown as IssueRow[];
  }
  return db.prepare(`SELECT * FROM issues ORDER BY updated_at DESC, key ASC`).all() as unknown as IssueRow[];
}

export function clearIssue(db: DatabaseSync, key: string): boolean {
  const result = db.prepare(`DELETE FROM issues WHERE key = ?`).run(key);
  return Number(result.changes) > 0;
}

export function resolveIssue(db: DatabaseSync, key: string, now = nowMs()): IssueRow | undefined {
  const existing = db.prepare(`SELECT * FROM issues WHERE key = ?`).get(key) as unknown as IssueRow | undefined;
  if (!existing) return undefined;
  db.prepare(
    `UPDATE issues SET status = 'resolved', resolution = 'resolved', updated_at = ? WHERE key = ?`,
  ).run(now, key);
  return db.prepare(`SELECT * FROM issues WHERE key = ?`).get(key) as unknown as IssueRow;
}

function getLease(db: DatabaseSync, slot: string): LeaseRow | undefined {
  return db.prepare(`SELECT * FROM local_leases WHERE slot = ?`).get(slot) as unknown as LeaseRow | undefined;
}

export function expireStaleLeases(db: DatabaseSync, now = nowMs()): number {
  const result = db.prepare(`DELETE FROM local_leases WHERE expires_at <= ?`).run(now);
  return Number(result.changes);
}

export function acquireLease(db: DatabaseSync, req: LeaseAcquireRequest, now = nowMs()): LeaseAcquireResult {
  const ttlMs = req.ttlMs && req.ttlMs > 0 ? req.ttlMs : DEFAULT_LEASE_TTL_MS;
  db.exec("BEGIN IMMEDIATE;");
  try {
    db.prepare(`DELETE FROM local_leases WHERE slot = ? AND expires_at <= ?`).run(req.slot, now);
    const existing = getLease(db, req.slot);
    if (existing && existing.holder_request_id !== req.requestID && existing.expires_at > now) {
      db.exec("COMMIT;");
      return {
        granted: false,
        holder: existing.holder_session_id ?? existing.holder_request_id ?? undefined,
        expiresAt: existing.expires_at,
        reason: "slot_held",
      };
    }

    const expiresAt = now + ttlMs;
    if (existing && existing.holder_request_id === req.requestID) {
      db.prepare(
        `UPDATE local_leases
         SET holder_session_id = ?, holder_request_id = ?, agent = ?, renewed_at = ?, expires_at = ?
         WHERE slot = ?`,
      ).run(req.sessionID, req.requestID, req.agent ?? null, now, expiresAt, req.slot);
    } else {
      db.prepare(
        `INSERT INTO local_leases (slot, holder_session_id, holder_request_id, agent, acquired_at, renewed_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(req.slot, req.sessionID, req.requestID, req.agent ?? null, now, now, expiresAt);
    }
    db.exec("COMMIT;");
    return { granted: true, expiresAt };
  } catch (error) {
    try {
      db.exec("ROLLBACK;");
    } catch {
      // ignore rollback error
    }
    throw error;
  }
}

export function renewLease(db: DatabaseSync, req: LeaseRenewRequest, now = nowMs()): LeaseRenewResult {
  const ttlMs = req.ttlMs && req.ttlMs > 0 ? req.ttlMs : DEFAULT_LEASE_TTL_MS;
  db.exec("BEGIN IMMEDIATE;");
  try {
    db.prepare(`DELETE FROM local_leases WHERE slot = ? AND expires_at <= ?`).run(req.slot, now);
    const existing = getLease(db, req.slot);
    if (!existing) {
      db.exec("COMMIT;");
      return { granted: false, reason: "lease_not_found" };
    }
    if (existing.holder_request_id !== req.requestID) {
      db.exec("COMMIT;");
      return {
        granted: false,
        holder: existing.holder_session_id ?? existing.holder_request_id ?? undefined,
        expiresAt: existing.expires_at,
        reason: "lease_held_by_other",
      };
    }
    const expiresAt = now + ttlMs;
    db.prepare(`UPDATE local_leases SET renewed_at = ?, expires_at = ? WHERE slot = ?`).run(now, expiresAt, req.slot);
    db.exec("COMMIT;");
    return { granted: true, expiresAt };
  } catch (error) {
    try {
      db.exec("ROLLBACK;");
    } catch {
      // ignore
    }
    throw error;
  }
}

export function releaseLease(db: DatabaseSync, req: LeaseReleaseRequest, now = nowMs()): LeaseReleaseResult {
  db.exec("BEGIN IMMEDIATE;");
  try {
    db.prepare(`DELETE FROM local_leases WHERE slot = ? AND expires_at <= ?`).run(req.slot, now);
    const existing = getLease(db, req.slot);
    if (!existing) {
      db.exec("COMMIT;");
      return { released: false };
    }
    if (existing.holder_request_id !== req.requestID) {
      db.exec("COMMIT;");
      return { released: false };
    }
    db.prepare(`DELETE FROM local_leases WHERE slot = ? AND holder_request_id = ?`).run(req.slot, req.requestID);
    db.exec("COMMIT;");
    return { released: true };
  } catch (error) {
    try {
      db.exec("ROLLBACK;");
    } catch {
      // ignore
    }
    throw error;
  }
}

export function getModelHealthSnapshot(db: DatabaseSync, now = nowMs()): { cooldowns: CooldownRow[]; issues: IssueRow[] } {
  return {
    cooldowns: listCooldowns(db, now),
    issues: listIssues(db, "open").filter((issue) => issue.until > now),
  };
}
