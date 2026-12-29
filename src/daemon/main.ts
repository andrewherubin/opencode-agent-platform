import http from "node:http";
import { mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { openDatabase } from "./db.js";
import { handleRequest } from "./api.js";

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
const version = "0.1.0";

const server = http.createServer((req, res) => {
  handleRequest(req, res, db, { startedAt, home, version }).catch((error) => {
    if (!res.headersSent) {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ code: "internal_error", message: "Internal server error" }));
    } else {
      res.end();
    }
    console.error("Unhandled request error:", error);
  });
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
