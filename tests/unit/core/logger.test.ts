import { describe, expect, it, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  appendLogRecord,
  createLogger,
  listLogFiles,
  normalizeLogRecord,
  parseLogLevel,
  pruneLogFiles,
  readLogRecords,
  redactString,
  serializeError,
} from "../../../src/core/logger.js";

describe("core logger", () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "qd-logger-"));
  });

  afterEach(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  it("writes JSONL records to daily files and reads them newest-first", () => {
    const t1 = Date.UTC(2026, 0, 2, 10, 0, 0);
    fs.mkdirSync(dir, { recursive: true });
    // Pre-write an older record to an older day.
    appendLogRecord(
      normalizeLogRecord({ ts: t1 - 24 * 60 * 60 * 1000, level: "info", scope: "daemon", msg: "yesterday" }, { pid: 1 }),
      { dir },
    );
    let clock = t1;
    const logger = createLogger({ dir, level: "debug", now: () => clock, pid: 42, source: "daemon", version: "9.9.9" });
    logger.info("daemon.started", "hello", { port: 4097 });
    clock += 5;
    logger.warn("retry", "slow request", { attempt: 2 });
    clock += 5;
    logger.child("executor").error("task.failed", "boom", { taskID: "t1" }, new Error("bad things"));

    const files = listLogFiles(dir);
    expect(files.map((f) => f.name)).toEqual(["quarterdeck-2026-01-01.jsonl", "quarterdeck-2026-01-02.jsonl"]);

    const all = readLogRecords(dir);
    expect(all).toHaveLength(4);
    expect(all[0].level).toBe("error");
    expect(all[0].scope).toBe("executor");
    expect(all[0].err?.message).toBe("bad things");
    expect(all[0].err?.stack).toContain("bad things");
    expect(all[0].pid).toBe(42);
    expect(all[0].source).toBe("daemon");
    expect(all[0].version).toBe("9.9.9");
    expect(all[3].msg).toBe("yesterday");

    // Level filter is minimum severity.
    const warnUp = readLogRecords(dir, { level: "warn" });
    expect(warnUp.map((r) => r.level)).toEqual(["error", "warn"]);

    // Scope filter matches dot-separated children.
    expect(readLogRecords(dir, { scope: "executor" })).toHaveLength(1);

    // Text query.
    expect(readLogRecords(dir, { q: "boom" })).toHaveLength(1);
    expect(readLogRecords(dir, { q: "4097" })[0].event).toBe("daemon.started");

    // since/until bounds.
    expect(readLogRecords(dir, { since: t1 })).toHaveLength(3);
    expect(readLogRecords(dir, { until: t1 })).toHaveLength(2);

    // limit caps newest records.
    const capped = readLogRecords(dir, { limit: 2 });
    expect(capped).toHaveLength(2);
    expect(capped[0].level).toBe("error");
  });

  it("respects minimum log level and drops debug by default", () => {
    const logger = createLogger({ dir, level: "info", now: () => 1_000 });
    logger.debug("hidden", "not written");
    logger.info("shown", "written");
    const items = readLogRecords(dir, { level: "debug" });
    expect(items).toHaveLength(1);
    expect(items[0].event).toBe("shown");
  });

  it("rotates parts when a daily file reaches maxFileBytes", () => {
    let clock = Date.UTC(2026, 2, 3, 8, 0, 0);
    const logger = createLogger({ dir, maxFileBytes: 1_024, now: () => clock });
    for (let i = 0; i < 20; i += 1) {
      logger.info("fill", `record number ${i} ${"x".repeat(80)}`);
      clock += 1;
    }
    const files = listLogFiles(dir);
    expect(files.length).toBeGreaterThan(1);
    expect(files.some((f) => f.name === "quarterdeck-2026-03-03.jsonl")).toBe(true);
    expect(files.some((f) => /^quarterdeck-2026-03-03\.\d+\.jsonl$/.test(f.name))).toBe(true);
    expect(readLogRecords(dir, { limit: 100 })).toHaveLength(20);
  });

  it("rotates single-file mode and preserves one backup", () => {
    const file = path.join(dir, "plugin.log");
    let clock = 10_000;
    const logger = createLogger({ file, maxFileBytes: 500, now: () => clock });
    for (let i = 0; i < 10; i += 1) {
      logger.info("fill", `entry ${i} ${"y".repeat(60)}`);
      clock += 1;
    }
    expect(fs.existsSync(file)).toBe(true);
    expect(fs.existsSync(`${file}.1`)).toBe(true);
  });

  it("redacts secrets in messages and data", () => {
    expect(redactString("Authorization: Bearer abc.def-123")).toContain("[redacted]");
    expect(redactString("api_key=supersecret")).toContain("api_key=[redacted]");
    expect(redactString("password: hunter2")).toContain("password: [redacted]");
    expect(redactString("using sk-abcdefghijklmnop")).toContain("[redacted]");
    expect(redactString("tokens=123")).toBe("tokens=123");

    const logger = createLogger({ dir, now: () => 1 });
    logger.info("auth", "Bearer secret-token-value", { apiKey: "abcdef", nested: { token: "xyz", ok: 1 } });
    const [rec] = readLogRecords(dir);
    expect(rec.msg).toBe("Bearer [redacted]");
    expect(JSON.stringify(rec.data)).not.toContain("abcdef");
    expect(JSON.stringify(rec.data)).not.toContain("xyz");
    expect((rec.data as any).nested.ok).toBe(1);
  });

  it("bounds large data payloads", () => {
    const logger = createLogger({ dir, now: () => 1 });
    logger.info("big", "z".repeat(20_000), { blob: "a".repeat(200_000), list: Array.from({ length: 500 }, (_, i) => i) });
    const [rec] = readLogRecords(dir);
    expect(rec.msg.length).toBeLessThan(10_000);
    const serialized = JSON.stringify(rec);
    expect(serialized.length).toBeLessThan(100_000);
  });

  it("prunes old files based on retentionDays", () => {
    const now = Date.UTC(2026, 5, 30, 0, 0, 0);
    const oldPath = path.join(dir, "quarterdeck-2026-05-01.jsonl");
    const newPath = path.join(dir, "quarterdeck-2026-06-29.jsonl");
    fs.writeFileSync(oldPath, "");
    fs.writeFileSync(newPath, "");
    const oldTime = new Date(now - 60 * 24 * 60 * 60 * 1000);
    fs.utimesSync(oldPath, oldTime, oldTime);
    const removed = pruneLogFiles(dir, 30, "quarterdeck", now);
    expect(removed).toEqual(["quarterdeck-2026-05-01.jsonl"]);
    expect(fs.existsSync(newPath)).toBe(true);
    expect(fs.existsSync(oldPath)).toBe(false);
  });

  it("serializes errors and parses levels safely", () => {
    const err = serializeError(new Error("kaboom"));
    expect(err?.message).toBe("kaboom");
    expect(err?.name).toBe("Error");
    expect(serializeError("plain")).toEqual({ message: "plain" });
    expect(serializeError(undefined)).toBeUndefined();
    expect(parseLogLevel("WARN")).toBe("warn");
    expect(parseLogLevel("nonsense", "debug")).toBe("debug");
    expect(parseLogLevel(undefined)).toBe("info");
  });

  it("ignores malformed lines when reading", () => {
    const file = path.join(dir, "quarterdeck-2026-01-01.jsonl");
    fs.writeFileSync(
      file,
      ['not json', JSON.stringify({ ts: 5, level: "info", scope: "x", msg: "ok" }), "{broken"].join("\n"),
    );
    const items = readLogRecords(dir);
    expect(items).toHaveLength(1);
    expect(items[0].msg).toBe("ok");
  });
});
