import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import { handleRequest } from "../../../src/daemon/api.js";
import { openDatabase } from "../../../src/daemon/db.js";

async function call(
  db: ReturnType<typeof openDatabase>,
  method: string,
  url: string,
  body?: unknown,
): Promise<{ status: number; body: any }> {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]) as any;
  req.method = method;
  req.url = url;
  req.headers = { host: "127.0.0.1" };
  let status = 0;
  let payload = "";
  const res: any = {
    writeHead(code: number) {
      status = code;
    },
    end(chunk?: unknown) {
      if (chunk !== undefined) payload += Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
    },
  };
  await handleRequest(req, res, db, { startedAt: 0, home: "", version: "test" });
  return { status, body: payload ? JSON.parse(payload) : null };
}

describe("cooldowns report API", () => {
  it("accepts flattened shape { keys, kind, reason, until }", async () => {
    const db = openDatabase(":memory:");
    const now = Date.now();
    const res = await call(db, "POST", "/api/cooldowns/report", {
      keys: ["m1", "m2"],
      kind: "rate_limit",
      reason: "rate limited",
      until: now + 1000,
      scope: "model",
      hits: 1,
    });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.keys).toEqual(["m1", "m2"]);
  });

  it("accepts legacy single-key shape { key, scope, reason, until, hits }", async () => {
    const db = openDatabase(":memory:");
    const now = Date.now();
    const res = await call(db, "POST", "/api/cooldowns/report", {
      key: "m3",
      scope: "model",
      reason: "outage",
      until: now + 500,
      hits: 2,
    });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.keys).toEqual(["m3"]);
  });

  it("accepts back-compat { keys, assessment } shape", async () => {
    const db = openDatabase(":memory:");
    const now = Date.now();
    const res = await call(db, "POST", "/api/cooldowns/report", {
      keys: [],
      assessment: {
        keys: ["m4"],
        kind: "quota",
        reason: "quota exceeded",
        until: now + 2000,
        scope: "provider",
        hits: 3,
      },
    });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.keys).toEqual(["m4"]);
  });

  it("rejects missing keys", async () => {
    const db = openDatabase(":memory:");
    const res = await call(db, "POST", "/api/cooldowns/report", {
      reason: "r",
      until: Date.now() + 1000,
    });
    expect(res.status).toBe(400);
  });

  it("accepts calls with null sessionID (FK-safe)", async () => {
    const db = openDatabase(":memory:");
    const res = await call(db, "POST", "/api/calls", {
      id: "c1",
      sessionID: null,
      taskID: null,
      agent: "orchestrator",
      requestKind: "chat",
      origin: "plugin.event",
      providerID: "opencode-go",
      modelID: "beam-contributor",
      tier: "paid",
      inputTokens: 10,
      outputTokens: 5,
      reasoningTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      estimatedCost: 0.001,
      status: "ok",
      startedAt: Date.now(),
      completedAt: Date.now(),
    });
    expect(res.status).toBe(200);
  });
});