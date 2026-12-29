import http from "node:http";
import { mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { openDatabase } from "./db.js";
import type { HealthResponse } from "../shared/protocol.js";

function platformHome(): string {
  if (process.env.AGENT_PLATFORM_HOME) return process.env.AGENT_PLATFORM_HOME;
  if (process.platform === "win32") {
    return path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local"), "opencode-agent-platform");
  }
  return path.join(os.homedir(), ".local", "share", "opencode-agent-platform");
}

const home = platformHome();
mkdirSync(home, { recursive: true });
const dbPath = process.env.AGENT_PLATFORM_DB ?? path.join(home, "platform.db");
const db = openDatabase(dbPath);

const port = Number(process.env.AGENT_PLATFORM_PORT ?? 4097);
const startedAt = Date.now();

const server = http.createServer((req, res) => {
  if (req.url === "/api/health" && req.method === "GET") {
    const body: HealthResponse = {
      status: "ok",
      version: "0.1.0",
      pid: process.pid,
      startedAt,
      home,
    };
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
    return;
  }
  res.writeHead(404, { "content-type": "application/json" });
  res.end(JSON.stringify({ code: "not_found", message: "Not found" }));
});

server.listen(port, "127.0.0.1", () => {
  console.log(`agent-platformd listening on 127.0.0.1:${port} db=${dbPath}`);
});

const shutdown = (): void => {
  try {
    db.close();
  } catch {
    // ignore
  }
  server.close(() => process.exit(0));
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
