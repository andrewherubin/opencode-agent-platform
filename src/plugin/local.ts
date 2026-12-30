import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export interface LmsResult {
  code: number;
  stdout: string;
  stderr: string;
}

export type LmsRunner = (bin: string, args: string[], timeoutMs: number) => Promise<LmsResult>;

export interface LocalManagerOptions {
  baseURL: string;
  model: string;
  lmsBin?: string;
  contextLength: number;
  gpu: string;
  ttlSeconds: number;
  probeTimeoutMs: number;
  startTimeoutMs: number;
  loadTimeoutMs: number;
  exclusive?: boolean;
  runner?: LmsRunner;
  findBinary?: () => string | undefined;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  log?: (message: string) => void;
}

export interface LoadedLmsModel {
  type?: string;
  modelKey?: string;
  identifier?: string;
  path?: string;
  status?: string;
  ttlMs?: number;
  contextLength?: number;
  maxContextLength?: number;
}

export interface DiscoveredLocalModel {
  id: string;
  contextLength?: number;
  maxContextLength?: number;
  loaded: boolean;
}

function sleepDefault(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function defaultRunner(bin: string, args: string[], timeoutMs: number): Promise<LmsResult> {
  return new Promise((resolve) => {
    execFile(
      bin,
      args,
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 8 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const err = error as (Error & { code?: number | string; killed?: boolean }) | null;
        let code = 0;
        if (err) {
          code = typeof err.code === "number" ? err.code : 1;
          if (code === 0) code = 1;
        }
        const stderrText = String(stderr ?? "");
        const suffix = err && typeof err.code === "string" ? ` ${err.message}` : "";
        resolve({ code, stdout: String(stdout ?? ""), stderr: `${stderrText}${suffix}` });
      },
    );
  });
}

export function isLoopbackURL(url: URL): boolean {
  const host = url.hostname.toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "0.0.0.0" || host === "::1" || host === "[::1]";
}

function sameId(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

function findOnPath(names: readonly string[]): string | undefined {
  const pathDirs = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    for (const name of names) {
      const full = path.join(dir, name);
      if (existsSync(full)) return full;
    }
  }
  return undefined;
}

export function findLmsBinary(preferred?: string): string | undefined {
  const exeNames = process.platform === "win32" ? ["lms.exe", "lms.cmd", "lms.bat"] : ["lms"];
  const preferredValue = preferred?.trim();
  if (preferredValue) {
    if (path.isAbsolute(preferredValue) || preferredValue.includes("/") || preferredValue.includes("\\")) {
      return existsSync(preferredValue) ? preferredValue : undefined;
    }
    const names = process.platform === "win32" ? [preferredValue, `${preferredValue}.exe`, `${preferredValue}.cmd`, `${preferredValue}.bat`] : [preferredValue];
    return findOnPath(names) ?? preferredValue;
  }
  const home = os.homedir();
  const wellKnown: string[] = [];
  for (const name of exeNames) {
    wellKnown.push(path.join(home, ".lmstudio", "bin", name));
    wellKnown.push(path.join(home, ".cache", "lm-studio", "bin", name));
  }
  for (const candidate of wellKnown) {
    if (existsSync(candidate)) return candidate;
  }
  return findOnPath(exeNames);
}

export class LocalManager {
  private baseURL: string;
  private readonly opts: LocalManagerOptions;
  private inflight?: Promise<boolean>;
  private missingBinaryLogged = false;
  private readonly runner: LmsRunner;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private readonly log: (message: string) => void;

  constructor(opts: LocalManagerOptions) {
    this.opts = opts;
    this.baseURL = opts.baseURL.replace(/\/+$/, "");
    this.runner = opts.runner ?? defaultRunner;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.sleep = opts.sleep ?? sleepDefault;
    this.now = opts.now ?? (() => Date.now());
    this.log = opts.log ?? (() => undefined);
  }

  setBaseURL(url: string | undefined): void {
    if (url && url.trim()) this.baseURL = url.trim().replace(/\/+$/, "");
  }

  getBaseURL(): string {
    return this.baseURL;
  }

  async probe(): Promise<string[] | undefined> {
    try {
      const response = await this.fetchImpl(`${this.baseURL}/models`, {
        method: "GET",
        signal: AbortSignal.timeout(this.opts.probeTimeoutMs),
      });
      if (!response.ok) return undefined;
      const body = (await response.json()) as { data?: unknown };
      const data = Array.isArray(body?.data) ? body.data : [];
      const ids: string[] = [];
      for (const entry of data) {
        if (typeof entry === "string") ids.push(entry);
        else if (entry && typeof entry === "object" && typeof (entry as { id?: unknown }).id === "string") {
          ids.push((entry as { id: string }).id);
        }
      }
      return ids;
    } catch {
      return undefined;
    }
  }

  private resolveBinary(): string | undefined {
    if (this.opts.findBinary) return this.opts.findBinary();
    return findLmsBinary(this.opts.lmsBin);
  }

  private async run(binary: string, args: string[], timeoutMs: number): Promise<LmsResult> {
    this.log(`lms ${args.join(" ")}`);
    try {
      return await this.runner(binary, args, timeoutMs);
    } catch (error) {
      return { code: 1, stdout: "", stderr: String(error) };
    }
  }

  async loadedLlms(binary?: string): Promise<LoadedLmsModel[] | undefined> {
    const bin = binary ?? this.resolveBinary();
    if (!bin) return undefined;
    const result = await this.run(bin, ["ps", "--json"], 10_000);
    if (result.code !== 0) return undefined;
    try {
      const parsed = JSON.parse(result.stdout.trim() || "[]") as unknown;
      if (!Array.isArray(parsed)) return undefined;
      return parsed
        .filter((entry): entry is LoadedLmsModel => Boolean(entry) && typeof entry === "object")
        .filter((entry) => (entry.type ?? "llm").toLowerCase() === "llm");
    } catch {
      return undefined;
    }
  }

  async discoverModel(preferred = this.opts.model): Promise<DiscoveredLocalModel | undefined> {
    const wanted = preferred.trim();
    const binary = this.resolveBinary();
    const loaded = binary ? await this.loadedLlms(binary) : undefined;

    if (wanted) {
      const match = loaded?.find((entry) => this.matches(entry, wanted));
      if (match) {
        const id = match.identifier || match.modelKey || match.path || wanted;
        return {
          id,
          contextLength: typeof match.contextLength === "number" ? match.contextLength : undefined,
          maxContextLength: typeof match.maxContextLength === "number" ? match.maxContextLength : undefined,
          loaded: true,
        };
      }
      // Not loaded, but still honor the explicit preference if it exists on the server.
      const ids = await this.probe();
      if (ids?.some((id) => sameId(id, wanted))) {
        return { id: wanted, loaded: false };
      }
      return { id: wanted, loaded: false };
    }

    if (loaded && loaded.length > 0) {
      // Prefer an already-loaded, non-embedding LLM.
      const entry = loaded[0]!;
      const id = entry.identifier || entry.modelKey || entry.path;
      if (id) {
        return {
          id,
          contextLength: typeof entry.contextLength === "number" ? entry.contextLength : undefined,
          maxContextLength: typeof entry.maxContextLength === "number" ? entry.maxContextLength : undefined,
          loaded: true,
        };
      }
    }

    const ids = await this.probe();
    if (!ids || ids.length === 0) return undefined;
    // Skip obvious embedding models when auto-picking.
    const pick = ids.find((id) => !/embed/i.test(id)) ?? ids[0];
    return pick ? { id: pick, loaded: false } : undefined;
  }

  async isReady(model = this.opts.model): Promise<boolean> {
    if (!model) return false;
    const ids = await this.probe();
    if (!ids?.some((id) => sameId(id, model))) return false;
    let url: URL;
    try {
      url = new URL(this.baseURL);
    } catch {
      return true;
    }
    const binary = isLoopbackURL(url) ? this.resolveBinary() : undefined;
    if (!binary) return true;
    return (await this.isResident(binary, model)) ?? true;
  }

  ensure(model = this.opts.model): Promise<boolean> {
    if (this.inflight) return this.inflight;
    this.inflight = this.doEnsure(model.trim()).finally(() => {
      this.inflight = undefined;
    });
    return this.inflight;
  }

  private async isResident(binary: string, model: string): Promise<boolean | undefined> {
    const ps = await this.loadedLlms(binary);
    if (!ps) return undefined;
    return ps.some((entry) => this.matches(entry, model));
  }

  private async doEnsure(model: string): Promise<boolean> {
    if (!model) return false;
    let url: URL;
    try {
      url = new URL(this.baseURL);
    } catch {
      this.log(`invalid local base URL: ${this.baseURL}`);
      return false;
    }
    const loopback = isLoopbackURL(url);

    let ids = await this.probe();
    const binary = loopback ? this.resolveBinary() : undefined;

    if (!binary) {
      if (loopback && !this.missingBinaryLogged) {
        this.missingBinaryLogged = true;
        this.log("LM Studio CLI (lms) not found; cannot auto-load the local fallback");
      }
      return Boolean(ids?.some((id) => sameId(id, model)));
    }

    if (ids === undefined) {
      const port = url.port || (url.protocol === "https:" ? "443" : "80");
      const started = await this.run(
        binary,
        ["server", "start", "--port", port, "--bind", "127.0.0.1"],
        this.opts.startTimeoutMs,
      );
      if (started.code !== 0) {
        this.log(`lms server start failed (${started.code}): ${(started.stderr || started.stdout).trim().slice(0, 200)}`);
      }
      ids = await this.waitForProbe(() => true, 15_000);
      if (ids === undefined) {
        this.log("LM Studio server did not come up; local fallback unavailable");
        return false;
      }
    }

    const ps = await this.loadedLlms(binary);
    if (ps) {
      const targetLoaded = ps.some((entry) => this.matches(entry, model));
      await this.unloadOtherLlms(model, ps, binary);
      if (targetLoaded && ids.some((id) => sameId(id, model))) return true;
    }

    const args = ["load", model];
    if (this.opts.contextLength > 0) args.push("--context-length", String(this.opts.contextLength));
    args.push("--gpu", this.opts.gpu, "-y");
    if (this.opts.ttlSeconds > 0) args.push("--ttl", String(this.opts.ttlSeconds));
    const loaded = await this.run(binary, args, this.opts.loadTimeoutMs);
    if (loaded.code !== 0) {
      this.log(`lms load failed (${loaded.code}): ${(loaded.stderr || loaded.stdout).trim().slice(0, 300)}`);
    }

    const after = await this.waitForProbe((candidate) => candidate.some((id) => sameId(id, model)), 15_000);
    const probed = Boolean(after?.some((id) => sameId(id, model)));
    const resident = (await this.isResident(binary, model)) ?? (loaded.code === 0 && probed);
    if (!resident || !probed) return false;

    if (this.opts.exclusive !== false) await this.evictOtherLlms(model, binary);
    const ctxLabel = this.opts.contextLength > 0 ? String(this.opts.contextLength) : "auto";
    this.log(`local model ready: ${model} (ctx=${ctxLabel}, ttl=${this.opts.ttlSeconds}s)`);
    return true;
  }

  private matches(entry: LoadedLmsModel, model: string): boolean {
    return [entry.modelKey, entry.identifier, entry.path].some((value) => typeof value === "string" && sameId(value, model));
  }

  private async unloadOtherLlms(model: string, ps: readonly LoadedLmsModel[], binary: string): Promise<void> {
    if (this.opts.exclusive === false) return;
    for (const entry of ps) {
      if (this.matches(entry, model)) continue;
      const identifier = entry.identifier || entry.modelKey || entry.path;
      if (!identifier) continue;
      const unloaded = await this.run(binary, ["unload", identifier], 15_000);
      if (unloaded.code === 0) this.log(`unloaded other local LLM ${identifier}`);
    }
  }

  private async evictOtherLlms(model: string, binary: string): Promise<void> {
    if (this.opts.exclusive === false) return;
    const ps = await this.loadedLlms(binary);
    if (!ps) return;
    await this.unloadOtherLlms(model, ps, binary);
  }

  private async waitForProbe(predicate: (ids: string[]) => boolean, timeoutMs: number): Promise<string[] | undefined> {
    const deadline = this.now() + timeoutMs;
    let last: string[] | undefined;
    while (this.now() < deadline) {
      const ids = await this.probe();
      if (ids !== undefined) {
        last = ids;
        if (predicate(ids)) return ids;
      }
      await this.sleep(300);
    }
    return last;
  }
}