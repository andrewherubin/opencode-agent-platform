import { describe, expect, it, afterEach } from "vitest";
import { LogForwarder } from "../../../src/plugin/log-forwarder.js";
import type { LogRecord } from "../../../src/core/logger.js";

function record(i: number): LogRecord {
  return { ts: 1000 + i, level: "info", scope: "plugin", event: "test", msg: `line ${i}` };
}

let active: LogForwarder | undefined;
afterEach(() => {
  active?.stop();
  active = undefined;
});

describe("plugin LogForwarder", () => {
  it("batches records and posts them to /api/logs", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl = (async (url: any, init: any) => {
      calls.push({ url: String(url), init });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;

    const forwarder = new LogForwarder({ baseURL: "http://127.0.0.1:4999/", token: "secret-token", batchSize: 2, flushMs: 60_000, fetchImpl });
    active = forwarder;
    forwarder.push(record(0));
    expect(calls).toHaveLength(0);
    forwarder.push(record(1));
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("http://127.0.0.1:4999/api/logs");
    expect((calls[0].init.headers as Record<string, string>).authorization).toBe("Bearer secret-token");
    const body = JSON.parse(String(calls[0].init.body)) as { records: LogRecord[] };
    expect(body.records.map((r) => r.msg)).toEqual(["line 0", "line 1"]);
  });

  it("never throws when the network fails and retries within bounds", async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      throw new Error("offline");
    }) as typeof fetch;
    const forwarder = new LogForwarder({ baseURL: "http://127.0.0.1:4999", batchSize: 1, flushMs: 10, maxRetries: 1, fetchImpl });
    active = forwarder;
    expect(() => forwarder.push(record(0))).not.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 80));
    forwarder.stop();
    expect(calls).toBeGreaterThanOrEqual(1);
    expect(calls).toBeLessThan(10);
  });

  it("bounds the buffer and stops cleanly", async () => {
    const fetchImpl = (async () => new Response("", { status: 500 })) as typeof fetch;
    const forwarder = new LogForwarder({ baseURL: "http://127.0.0.1:4999", batchSize: 5, maxBuffer: 6, flushMs: 60_000, maxRetries: 0, fetchImpl });
    active = forwarder;
    for (let i = 0; i < 20; i += 1) forwarder.push(record(i));
    expect(() => forwarder.stop()).not.toThrow();
    // Buffer is internal; push after stop is ignored (no throw).
    expect(() => forwarder.push(record(99))).not.toThrow();
  });
});
