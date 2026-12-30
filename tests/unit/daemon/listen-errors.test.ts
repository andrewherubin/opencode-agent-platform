import http from "node:http";
import { describe, expect, it } from "vitest";
import { classifyListenError, isQuarterdeckDaemon } from "../../../src/daemon/listen-errors.js";

async function listenOnEphemeralPort(
  handler: http.RequestListener,
): Promise<{ port: number; close: () => Promise<void> }> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  expect(port).toBeGreaterThan(0);
  return {
    port,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe("classifyListenError", () => {
  it("returns rethrow for non-EADDRINUSE errors", async () => {
    await expect(classifyListenError({ code: "EACCES" }, 4097, async () => true)).resolves.toBe("rethrow");
  });

  it("returns rethrow when error is null/undefined", async () => {
    await expect(classifyListenError(undefined, 4097)).resolves.toBe("rethrow");
    await expect(classifyListenError(null, 4097)).resolves.toBe("rethrow");
  });

  it("returns already_running when a quarterdeck daemon owns the port", async () => {
    await expect(classifyListenError({ code: "EADDRINUSE" }, 4097, async () => true)).resolves.toBe("already_running");
  });

  it("returns port_conflict when a non-quarterdeck process owns the port", async () => {
    await expect(classifyListenError({ code: "EADDRINUSE" }, 4097, async () => false)).resolves.toBe("port_conflict");
  });
});

describe("isQuarterdeckDaemon", () => {
  it("detects a healthy quarterdeck daemon on the port", async () => {
    const server = await listenOnEphemeralPort((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "ok", version: "9.9.9" }));
    });
    try {
      await expect(isQuarterdeckDaemon(server.port)).resolves.toBe(true);
    } finally {
      await server.close();
    }
  });

  it("rejects a responder that is not a quarterdeck health payload", async () => {
    const server = await listenOnEphemeralPort((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ hello: "world" }));
    });
    try {
      await expect(isQuarterdeckDaemon(server.port)).resolves.toBe(false);
    } finally {
      await server.close();
    }
  });

  it("returns false when nothing listens on the port", async () => {
    // Bind then immediately release an ephemeral port so we have a free port to probe.
    const server = await listenOnEphemeralPort((_req, res) => {
      res.writeHead(200);
      res.end();
    });
    const freePort = server.port;
    await server.close();
    await expect(isQuarterdeckDaemon(freePort, 500)).resolves.toBe(false);
  });
});
