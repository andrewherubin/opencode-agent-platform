import type { LogRecord } from "../core/logger.js";

export interface LogForwarderOptions {
  baseURL?: string;
  token?: string;
  flushMs?: number;
  batchSize?: number;
  maxBuffer?: number;
  maxRetries?: number;
  fetchImpl?: typeof fetch;
}

/**
 * Buffers plugin log records and forwards them to the daemon's /api/logs endpoint.
 * Best-effort only: never throws, never blocks plugin execution, bounded memory.
 */
export class LogForwarder {
  readonly baseURL: string;
  readonly flushMs: number;
  readonly batchSize: number;
  readonly maxBuffer: number;
  readonly maxRetries: number;
  private readonly token?: string;
  private readonly fetchImpl: typeof fetch;
  private buffer: LogRecord[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private flushing = false;
  private stopped = false;
  private failures = 0;

  constructor(options: LogForwarderOptions = {}) {
    const rawBase = options.baseURL ?? process.env.AGENT_PLATFORM_URL ?? "http://127.0.0.1:4097";
    this.baseURL = rawBase.replace(/\/+$/, "");
    this.token = options.token ?? process.env.AGENT_PLATFORM_TOKEN?.trim();
    if (this.token === "") this.token = undefined;
    this.flushMs = Math.max(10, options.flushMs ?? 1000);
    this.batchSize = Math.max(1, options.batchSize ?? 50);
    this.maxBuffer = Math.max(this.batchSize, options.maxBuffer ?? 1000);
    this.maxRetries = Math.max(0, options.maxRetries ?? 5);
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  push(record: LogRecord): void {
    try {
      if (this.stopped) return;
      if (this.buffer.length >= this.maxBuffer) {
        // Drop oldest records to keep memory bounded.
        this.buffer.splice(0, this.buffer.length - this.maxBuffer + 1);
      }
      this.buffer.push(record);
      if (this.buffer.length >= this.batchSize) {
        void this.flush();
      } else {
        this.schedule(this.flushMs);
      }
    } catch {
      // never throw
    }
  }

  private schedule(delayMs: number): void {
    if (this.timer || this.stopped) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, delayMs);
    (this.timer as unknown as { unref?: () => void }).unref?.();
  }

  async flush(): Promise<void> {
    if (this.flushing || this.stopped) return;
    if (this.buffer.length === 0) return;
    this.flushing = true;
    const batch = this.buffer.splice(0, this.buffer.length);
    let ok = false;
    try {
      const headers: Record<string, string> = { "content-type": "application/json" };
      if (this.token) headers.authorization = `Bearer ${this.token}`;
      const init: RequestInit = {
        method: "POST",
        headers,
        body: JSON.stringify({ records: batch }),
      };
      if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
        init.signal = AbortSignal.timeout(3000);
      }
      const res = await this.fetchImpl(`${this.baseURL}/api/logs`, init);
      ok = res.ok;
    } catch {
      ok = false;
    } finally {
      this.flushing = false;
    }

    if (ok) {
      this.failures = 0;
      if (this.buffer.length > 0 && !this.stopped) {
        if (this.buffer.length >= this.batchSize) void this.flush();
        else this.schedule(this.flushMs);
      }
      return;
    }

    this.failures += 1;
    if (this.failures <= this.maxRetries && !this.stopped && this.buffer.length + batch.length <= this.maxBuffer) {
      this.buffer = batch.concat(this.buffer);
      this.schedule(Math.min(this.flushMs * this.failures, 10_000));
    }
    // Otherwise drop the failed batch to protect memory.
  }

  stop(): void {
    try {
      this.stopped = true;
      if (this.timer) {
        clearTimeout(this.timer);
        this.timer = null;
      }
      if (this.buffer.length > 0) {
        // Best-effort final flush; do not await.
        this.stopped = false;
        this.failures = 0;
        void this.flush().finally(() => {
          this.stopped = true;
          if (this.timer) {
            clearTimeout(this.timer);
            this.timer = null;
          }
        });
      }
    } catch {
      // ignore
    }
  }
}
