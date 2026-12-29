import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createLogService } from "../../../src/daemon/log-service.js";

describe("daemon log service", () => {
  let home: string;
  let clock: number;
  let logs: ReturnType<typeof createLogService>;

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "qd-logsvc-"));
    clock = Date.UTC(2026, 0, 10, 12, 0, 0);
    logs = createLogService({ home, version: "1.2.3", level: "debug", retentionDays: 7, now: () => clock });
  });

  afterEach(() => {
    try {
      fs.rmSync(home, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  it("logs, appends forwarded records, and queries with filters", () => {
    logs.log("info", "daemon", "started", "hello", { port: 4097 });
    clock += 10;
    logs.child("executor").error("task.failed", "boom", { taskID: "t1" }, new Error("nope"));
    clock += 10;
    logs.append([
      {
        ts: clock,
        level: "warn",
        scope: "plugin",
        event: "plugin.log",
        msg: "plugin warning",
        source: "plugin",
        pid: 777,
      },
    ]);

    const all = logs.query({});
    expect(all).toHaveLength(3);
    expect(all[0].scope).toBe("plugin");
    expect(all[0].source).toBe("plugin");
    expect(all[0].pid).toBe(777);
    expect(all[1].scope).toBe("executor");
    expect(all[1].err?.message).toBe("nope");
    expect(all[2].msg).toBe("hello");

    expect(logs.query({ scope: "executor" })).toHaveLength(1);
    expect(logs.query({ level: "warn" })).toHaveLength(2);
    expect(logs.query({ q: "boom" })).toHaveLength(1);
    expect(logs.query({ limit: 1 })).toHaveLength(1);
    expect(logs.query({ since: clock })).toHaveLength(1);

    expect(fs.existsSync(logs.dir)).toBe(true);
    expect(logs.stats().files.length).toBeGreaterThanOrEqual(1);
  });

  it("exports a bundle with counts", () => {
    logs.log("info", "daemon", "a", "one");
    clock += 5;
    logs.log("warn", "http", "b", "two");
    clock += 5;
    logs.log("error", "http", "c", "three");
    const bundle = logs.exportBundle({});
    expect(bundle.version).toBe("1.2.3");
    expect(bundle.home).toBe(home);
    expect(bundle.counts.total).toBe(3);
    expect(bundle.counts.byLevel).toEqual({ info: 1, warn: 1, error: 1 });
    expect(bundle.counts.byScope).toEqual({ daemon: 1, http: 2 });
    expect(bundle.items).toHaveLength(3);
  });

  it("reports stats and prunes old log files", () => {
    const realNow = Date.now();
    const svc = createLogService({ home, version: "1.0.0", retentionDays: 5, now: () => realNow });
    svc.log("info", "daemon", "x", "recent");
    const oldFile = path.join(svc.dir, "quarterdeck-2020-01-01.jsonl");
    fs.writeFileSync(oldFile, '{"ts":1,"level":"info","scope":"daemon","msg":"old"}\n');
    const old = new Date(realNow - 10 * 24 * 60 * 60 * 1000);
    fs.utimesSync(oldFile, old, old);

    const stats = svc.stats();
    expect(stats.retentionDays).toBe(5);
    expect(stats.files.some((f) => f.name === "quarterdeck-2020-01-01.jsonl")).toBe(true);
    expect(stats.totalBytes).toBeGreaterThan(0);

    const removed = svc.prune();
    expect(removed).toContain("quarterdeck-2020-01-01.jsonl");
    expect(fs.existsSync(oldFile)).toBe(false);
  });
});
