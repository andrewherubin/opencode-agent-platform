import { describe, expect, it, beforeEach, afterEach } from "vitest";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { openDatabase } from "../../../src/daemon/db.js";
import type { DatabaseSync } from "node:sqlite";
import {
  upsertCooldown,
  listCooldowns,
  clearCooldown,
  isActive,
  reportIssue,
  listIssues,
  clearIssue,
  resolveIssue,
  acquireLease,
  renewLease,
  releaseLease,
  expireStaleLeases,
  getModelHealthSnapshot,
} from "../../../src/daemon/router-service.js";
import type { IssueReportRequest, LeaseAcquireRequest } from "../../../src/shared/protocol.js";

describe("router-service", () => {
  let dbPath: string;
  let db: DatabaseSync;

  beforeEach(() => {
    dbPath = path.join(os.tmpdir(), `router-test-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
    db = openDatabase(dbPath);
  });

  afterEach(() => {
    try {
      db.close();
    } catch {
      // ignore
    }
    for (const suffix of ["", "-wal", "-shm"]) {
      try {
        fs.unlinkSync(dbPath + suffix);
      } catch {
        // ignore
      }
    }
  });

  describe("cooldowns", () => {
    it("upserts, lists, checks active, and clears", () => {
      const now = 1_000;
      const entry = upsertCooldown(db, { key: "k1", scope: "m", reason: "r", until: now + 1000, hits: 2 }, now);
      expect(entry.key).toBe("k1");
      expect(entry.hits).toBe(2);
      expect(isActive(db, "k1", now)).toBe(true);
      expect(listCooldowns(db, now)).toHaveLength(1);
      expect(listCooldowns(db)).toHaveLength(1);
      expect(clearCooldown(db, "k1")).toBe(true);
      expect(clearCooldown(db, "k1")).toBe(false);
      expect(isActive(db, "k1", now)).toBe(false);
    });

    it("merges upserts by extending until and adding hits", () => {
      const now = 1_000;
      upsertCooldown(db, { key: "k2", scope: "m", reason: "r1", until: now + 500, hits: 1 }, now);
      const second = upsertCooldown(db, { key: "k2", scope: "m", reason: "r2", until: now + 100, hits: 1 }, now + 10);
      expect(second.until).toBe(now + 500);
      expect(second.hits).toBe(2);
      expect(second.reason).toBe("r2");
    });

    it("listCooldowns with now filters expired", () => {
      const now = 1_000;
      upsertCooldown(db, { key: "active", scope: "m", reason: "r", until: now + 1000 }, now);
      upsertCooldown(db, { key: "expired", scope: "m", reason: "r", until: now - 1 }, now);
      const active = listCooldowns(db, now);
      expect(active.map((c) => c.key)).toEqual(["active"]);
    });
  });

  describe("issues", () => {
    const makeReq = (overrides: Partial<IssueReportRequest> = {}): IssueReportRequest => ({
      key: "issue-1",
      kind: "rate_limit",
      scope: "model",
      reason: "too many",
      until: 5_000,
      ...overrides,
    });

    it("reports and lists issues", () => {
      const now = 1_000;
      const issue = reportIssue(db, makeReq(), now);
      expect(issue.key).toBe("issue-1");
      expect(issue.hits).toBe(1);
      expect(issue.status).toBe("open");
      expect(listIssues(db)).toHaveLength(1);
      expect(listIssues(db, "open")).toHaveLength(1);
    });

    it("dedups within 10s without inflating hits but extends until", () => {
      const now = 1_000;
      reportIssue(db, makeReq({ until: 2_000 }), now);
      const second = reportIssue(db, makeReq({ until: 5_000, reason: "retry" }), now + 1_000);
      expect(second.hits).toBe(1);
      expect(second.until).toBe(5_000);
      expect(second.reason).toBe("retry");
    });

    it("inflates hits after dedup window", () => {
      const now = 1_000;
      reportIssue(db, makeReq(), now);
      const second = reportIssue(db, makeReq(), now + 11_000);
      expect(second.hits).toBe(2);
    });

    it("clears and resolves issues", () => {
      const now = 1_000;
      reportIssue(db, makeReq(), now);
      expect(clearIssue(db, "issue-1")).toBe(true);
      expect(listIssues(db)).toHaveLength(0);

      reportIssue(db, makeReq(), now);
      const resolved = resolveIssue(db, "issue-1", now);
      expect(resolved?.status).toBe("resolved");
      expect(listIssues(db, "open")).toHaveLength(0);
      expect(listIssues(db, "resolved")).toHaveLength(1);
    });
  });

  describe("leases", () => {
    const makeAcquire = (overrides: Partial<LeaseAcquireRequest> = {}): LeaseAcquireRequest => ({
      slot: "slot-1",
      sessionID: "sess-1",
      requestID: "req-1",
      ttlMs: 1_000,
      ...overrides,
    });

    it("acquires, renews, and releases", () => {
      const now = 1_000;
      const acq = acquireLease(db, makeAcquire(), now);
      expect(acq.granted).toBe(true);
      expect(acq.expiresAt).toBe(now + 1_000);

      const renew = renewLease(db, { slot: "slot-1", requestID: "req-1", ttlMs: 2_000 }, now + 100);
      expect(renew.granted).toBe(true);
      expect(renew.expiresAt).toBe(now + 100 + 2_000);

      const release = releaseLease(db, { slot: "slot-1", requestID: "req-1" }, now + 200);
      expect(release.released).toBe(true);
    });

    it("contention: second holder is rejected", () => {
      const now = 1_000;
      acquireLease(db, makeAcquire(), now);
      const second = acquireLease(db, makeAcquire({ sessionID: "sess-2", requestID: "req-2" }), now + 10);
      expect(second.granted).toBe(false);
      expect(second.reason).toBe("slot_held");
    });

    it("idempotent acquire with same requestID renews", () => {
      const now = 1_000;
      acquireLease(db, makeAcquire(), now);
      const second = acquireLease(db, makeAcquire(), now + 10);
      expect(second.granted).toBe(true);
    });

    it("expiry removes stale leases", () => {
      const now = 1_000;
      acquireLease(db, makeAcquire(), now);
      const removed = expireStaleLeases(db, now + 2_000);
      expect(removed).toBe(1);
      const renew = renewLease(db, { slot: "slot-1", requestID: "req-1" }, now + 2_000);
      expect(renew.granted).toBe(false);
      expect(renew.reason).toBe("lease_not_found");
    });

    it("renew by other holder rejected", () => {
      const now = 1_000;
      acquireLease(db, makeAcquire(), now);
      const renew = renewLease(db, { slot: "slot-1", requestID: "req-other" }, now + 10);
      expect(renew.granted).toBe(false);
      expect(renew.reason).toBe("lease_held_by_other");
    });

    it("release by other holder does nothing", () => {
      const now = 1_000;
      acquireLease(db, makeAcquire(), now);
      const release = releaseLease(db, { slot: "slot-1", requestID: "req-other" }, now + 10);
      expect(release.released).toBe(false);
    });
  });

  describe("health snapshot", () => {
    it("returns open cooldowns and issues", () => {
      const now = 1_000;
      upsertCooldown(db, { key: "c", scope: "m", reason: "r", until: now + 100 }, now);
      reportIssue(db, { key: "i", kind: "k", scope: "s", reason: "r", until: now + 100 }, now);
      const snap = getModelHealthSnapshot(db, now);
      expect(snap.cooldowns).toHaveLength(1);
      expect(snap.issues).toHaveLength(1);
    });
  });
});
