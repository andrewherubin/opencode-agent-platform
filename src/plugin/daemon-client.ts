/** HTTP client for the local agent-platform daemon. Auto-starts the daemon when needed. */

import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export interface DaemonClientOptions {
  baseURL?: string;
  token?: string;
  fetchImpl?: typeof fetch;
  log?: (line: string) => void;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeBaseURL(value: string): string {
  return value.replace(/\/+$/, "");
}

function readTokenFromFile(): string | undefined {
  const file = path.join(os.homedir(), ".quarterdeck", "auth.json");
  if (!existsSync(file)) return undefined;
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as { token?: unknown } | string;
    if (typeof raw === "string" && raw.trim()) return raw.trim();
    if (raw && typeof raw === "object" && typeof (raw as { token?: unknown }).token === "string") {
      const token = ((raw as { token?: string }).token ?? "").trim();
      if (token) return token;
    }
  } catch {
    // ignore malformed auth file
  }
  return undefined;
}

function resolveToken(explicit?: string): string | undefined {
  const env = process.env.AGENT_PLATFORM_TOKEN?.trim();
  if (explicit?.trim()) return explicit.trim();
  if (env) return env;
  return readTokenFromFile();
}

function resolveDaemonEntry(): string | undefined {
  try {
    const here = path.dirname(fileURLToPath(import.meta.url));
    // dist/plugin/daemon-client.js -> dist/daemon.js
    const candidates = [
      path.resolve(here, "..", "daemon.js"),
      path.resolve(here, "..", "..", "dist", "daemon.js"),
      path.resolve(process.cwd(), "dist", "daemon.js"),
    ];
    for (const candidate of candidates) {
      if (existsSync(candidate)) return candidate;
    }
  } catch {
    // ignore
  }
  return undefined;
}

export class DaemonClient {
  readonly baseURL: string;
  private readonly token?: string;
  private readonly fetchImpl: typeof fetch;
  private readonly log: (line: string) => void;
  private startPromise?: Promise<boolean>;

  constructor(opts: DaemonClientOptions = {}) {
    this.baseURL = normalizeBaseURL(opts.baseURL ?? process.env.AGENT_PLATFORM_URL ?? "http://127.0.0.1:4097");
    this.token = resolveToken(opts.token);
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.log = opts.log ?? ((line) => console.log(line));
  }

  private headers(extra?: Record<string, string>): Record<string, string> {
    const headers: Record<string, string> = { ...extra };
    if (this.token) headers.authorization = `Bearer ${this.token}`;
    return headers;
  }

  async health(): Promise<boolean> {
    try {
      const res = await this.fetchImpl(`${this.baseURL}/api/health`, {
        method: "GET",
        headers: this.headers(),
        signal: AbortSignal.timeout(1500),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  async get<T = unknown>(pathName: string): Promise<T | undefined> {
    try {
      const res = await this.fetchImpl(`${this.baseURL}${pathName}`, {
        method: "GET",
        headers: this.headers(),
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) return undefined;
      return (await res.json()) as T;
    } catch {
      return undefined;
    }
  }

  async post<T = unknown>(pathName: string, body: unknown): Promise<T | undefined> {
    try {
      const res = await this.fetchImpl(`${this.baseURL}${pathName}`, {
        method: "POST",
        headers: this.headers({ "content-type": "application/json" }),
        body: JSON.stringify(body ?? {}),
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) return undefined;
      const text = await res.text();
      if (!text) return undefined as T;
      try {
        return JSON.parse(text) as T;
      } catch {
        return undefined;
      }
    } catch {
      return undefined;
    }
  }

  async autoStartDaemon(): Promise<boolean> {
    if (process.env.AGENT_PLATFORM_DISABLED === "1" || process.env.AGENT_PLATFORM_DISABLED === "true") return false;
    if (await this.health()) return true;
    if (this.startPromise) return this.startPromise;
    this.startPromise = this.doAutoStart().finally(() => {
      this.startPromise = undefined;
    });
    return this.startPromise;
  }

  private async doAutoStart(): Promise<boolean> {
    const entry = resolveDaemonEntry();
    if (!entry) {
      this.log("warn agent-platform daemon not found; running without daemon");
      return false;
    }
    try {
      const child = spawn(process.execPath, [entry], {
        detached: true,
        stdio: "ignore",
        env: { ...process.env },
        windowsHide: true,
      });
      child.unref();
      this.log(`info agent-platform daemon spawn pid=${child.pid ?? "?"} entry=${entry}`);
    } catch (error) {
      this.log(`warn agent-platform daemon spawn failed error=${String(error)}`);
      return false;
    }

    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      if (await this.health()) {
        this.log("info agent-platform daemon ready");
        return true;
      }
      await sleep(200);
    }
    this.log("warn agent-platform daemon did not become healthy within 5s");
    return false;
  }
}

let singleton: DaemonClient | undefined;

export function getDaemonClient(opts?: DaemonClientOptions): DaemonClient {
  if (!singleton) singleton = new DaemonClient(opts);
  return singleton;
}

export function resetDaemonClientForTests(): void {
  singleton = undefined;
}
