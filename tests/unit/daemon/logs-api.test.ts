import { afterEach, beforeEach, describe, expect, it } from "vitest";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openDatabase } from "../../../src/daemon/db.js";
import type { DatabaseSync } from "node:sqlite";
import { handleRequest } from "../../../src/daemon/api.js";
import { createLogService } from "../../../src/daemon/log-service.js";

describe("logs + bugfix HTTP API", () => {
  let tempRoot: string;
  let home: string;
  let repo: string;
  let db: DatabaseSync;
  let logs: ReturnType<typeof createLogService>;
  let server: http.Server;
  let baseURL: string;

  beforeEach(async () => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "qd-api-"));
    home = path.join(tempRoot, "home");
    repo = path.join(tempRoot, "repo");
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
    db = openDatabase(":memory:");
    logs = createLogService({ home, version: "7.7.7", level: "debug" });
    logs.log("info", "daemon", "started", "daemon up");
    logs.log("error", "executor", "task.failed", "task blew up", { taskID: "t9" }, new Error("kaput"));

    server = http.createServer((req, res) => {
      void handleRequest(req, res, db, { startedAt: Date.now(), home, version: "7.7.7", logs });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    baseURL = `http://127.0.0.1:${port}`;
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    try {
      db.close();
    } catch {
      // ignore
    }
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  it("serves, ingests, exports, and stats logs", async () => {
    const list = await fetch(`${baseURL}/api/logs?level=error`).then((r) => r.json() as Promise<any>);
    expect(list.items).toHaveLength(1);
    expect(list.items[0].msg).toBe("task blew up");
    expect(list.dir).toBe(logs.dir);

    const ingest = await fetch(`${baseURL}/api/logs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        records: [{ ts: Date.now(), level: "warn", scope: "plugin", event: "plugin.log", msg: "from plugin", source: "plugin" }],
      }),
    }).then((r) => r.json() as Promise<any>);
    expect(ingest).toEqual({ ok: true, count: 1 });

    const pluginLogs = await fetch(`${baseURL}/api/logs?scope=plugin`).then((r) => r.json() as Promise<any>);
    expect(pluginLogs.items.map((r: any) => r.msg)).toContain("from plugin");

    const bundle = await fetch(`${baseURL}/api/logs/export?level=debug&download=1`);
    expect(bundle.headers.get("content-disposition")).toContain("quarterdeck-logs-");
    const body = (await bundle.json()) as any;
    expect(body.counts.total).toBeGreaterThanOrEqual(3);
    expect(body.version).toBe("7.7.7");

    const stats = await fetch(`${baseURL}/api/logs/stats`).then((r) => r.json() as Promise<any>);
    expect(stats.stats.files.length).toBeGreaterThanOrEqual(1);
    expect(stats.stats.level).toBe("debug");
  });

  it("creates a bugfix task from logs and lists diagnostics", async () => {
    const res = await fetch(`${baseURL}/api/bugfix`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ description: "executor task failure", projectPath: repo, createPR: true }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as any;
    expect(body.diagnostic.kind).toBe("bugfix");
    expect(body.diagnostic.task_id).toBe(body.task.id);
    expect(body.task.goal).toContain("gh pr create");
    expect(fs.existsSync(body.diagnostic.bundle_path)).toBe(true);

    const diagnostics = await fetch(`${baseURL}/api/diagnostics`).then((r) => r.json() as Promise<any>);
    expect(diagnostics.items).toHaveLength(1);
    expect(diagnostics.items[0].id).toBe(body.diagnostic.id);
    expect(diagnostics.items[0].task_status).toBe("queued");

    const detail = await fetch(`${baseURL}/api/diagnostics/${body.diagnostic.id}`).then(
      (r) => r.json() as Promise<any>,
    );
    expect(detail.diagnostic.id).toBe(body.diagnostic.id);

    const missingRepo = await fetch(`${baseURL}/api/bugfix`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ description: "x", projectPath: path.join(tempRoot, "nope") }),
    });
    // Falls back to other candidates (env/cwd); if none resolve, expect 400 repo_not_found.
    if (missingRepo.status !== 400) {
      expect([201]).toContain(missingRepo.status);
    } else {
      const err = (await missingRepo.json()) as any;
      expect(["repo_not_found", "not_a_git_repo"]).toContain(err.code);
    }
  });
});
