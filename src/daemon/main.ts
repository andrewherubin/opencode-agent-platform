import http from "node:http";
import fs, { mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { openDatabase } from "./db.js";
import { handleRequest } from "./api.js";
import { serveStatic } from "./static.js";
import { Executor, recoverInterruptedTasks } from "./executor.js";

function platformHome(): string {
  if (process.env.AGENT_PLATFORM_HOME) return process.env.AGENT_PLATFORM_HOME;
  if (process.platform === "win32") {
    return path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local"), "quarterdeck");
  }
  return path.join(os.homedir(), ".local", "share", "quarterdeck");
}

function legacyHome(): string {
  // Only the OS-default legacy location; AGENT_PLATFORM_HOME always points at the new home.
  if (process.platform === "win32") {
    return path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local"), "opencode-agent-platform");
  }
  return path.join(os.homedir(), ".local", "share", "opencode-agent-platform");
}

function migrateLegacyHome(newHome: string): void {
  try {
    if (fs.existsSync(path.join(newHome, "platform.db"))) return;
    const oldHome = legacyHome();
    if (!fs.existsSync(oldHome)) return;
    fs.mkdirSync(newHome, { recursive: true });
    for (const entry of fs.readdirSync(oldHome)) {
      const from = path.join(oldHome, entry);
      const to = path.join(newHome, entry);
      try {
        if (fs.statSync(from).isFile()) fs.copyFileSync(from, to);
      } catch { /* ignore */ }
    }
    console.log(`migrated legacy data from ${oldHome} -> ${newHome}`);
  } catch {
    // migration is best-effort
  }
}

const home = platformHome();
migrateLegacyHome(home);
mkdirSync(home, { recursive: true });
const dbPath = process.env.AGENT_PLATFORM_DB ?? path.join(home, "platform.db");
const db = openDatabase(dbPath);
const recovered = recoverInterruptedTasks(db);
const executor = new Executor(db, { maxConcurrent: 2, pollMs: 500 });
const port = Number(process.env.AGENT_PLATFORM_PORT ?? 4097);
const startedAt = Date.now();
function readVersion(): string {
  try {
    const pkgPath = path.resolve(process.cwd(), "package.json");
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { version?: string };
    return pkg.version || "0.3.0";
  } catch {
    return "0.3.0";
  }
}
const version = readVersion();

const server = http.createServer((req, res) => {
  void (async () => {
    // Serve built UI static files (ui/dist) before API/404 handling.
    if (await serveStatic(req, res)) return;
    await handleRequest(req, res, db, { startedAt, home, version });
  })().catch((error) => {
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
  executor.start();
  console.log(`Quarterdeck daemon listening on 127.0.0.1:${port} db=${dbPath}${recovered ? ` recovered=${recovered}` : ""}`);
});

const shutdown = (): void => {
  try {
    executor.stop();
  } catch {
    // ignore
  }
  try {
    db.close();
  } catch {
    // ignore
  }
  server.close(() => process.exit(0));
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
