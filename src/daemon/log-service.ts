import path from "node:path";
import {
  appendLogRecord,
  createLogger,
  listLogFiles,
  normalizeLogRecord,
  parseLogLevel,
  pruneLogFiles,
  readLogRecords,
  type LogFileInfo,
  type LogLevel,
  type LogQuery,
  type LogRecord,
  type Logger,
} from "../core/logger.js";

export interface LogServiceOptions {
  home: string;
  version?: string;
  level?: LogLevel;
  retentionDays?: number;
  now?: () => number;
}

export interface LogExportBundle {
  generatedAt: number;
  version: string;
  home: string;
  platform: string;
  query: LogQuery;
  counts: { total: number; byLevel: Record<string, number>; byScope: Record<string, number> };
  items: LogRecord[];
}

export interface LogServiceStats {
  dir: string;
  level: LogLevel;
  retentionDays: number;
  files: LogFileInfo[];
  totalBytes: number;
}

const PREFIX = "quarterdeck";

export class LogService {
  readonly home: string;
  readonly dir: string;
  readonly version: string;
  readonly level: LogLevel;
  readonly retentionDays: number;
  private readonly now: () => number;
  private readonly logger: Logger;

  constructor(options: LogServiceOptions) {
    this.home = options.home;
    this.dir = path.join(options.home, "logs");
    this.version = options.version ?? "0.0.0";
    this.level = parseLogLevel(options.level, "info");
    this.retentionDays = Number.isFinite(options.retentionDays) && (options.retentionDays ?? 0) > 0
      ? Math.floor(options.retentionDays as number)
      : 30;
    this.now = options.now ?? (() => Date.now());
    this.logger = createLogger({
      dir: this.dir,
      prefix: PREFIX,
      scope: "app",
      level: this.level,
      retentionDays: this.retentionDays,
      version: this.version,
      source: "daemon",
      now: this.now,
    });
  }

  child(scope: string): Logger {
    return this.logger.child(scope);
  }

  log(
    level: LogLevel,
    scope: string,
    event: string,
    msg: string,
    data?: Record<string, unknown>,
    err?: unknown,
  ): void {
    this.child(scope).log(level, event, msg, data, err);
  }

  /** Append externally-originated records (e.g. forwarded from the OpenCode plugin). */
  append(records: Array<Partial<LogRecord>>): number {
    let count = 0;
    for (const record of records) {
      if (!record || typeof record !== "object") continue;
      try {
        const normalized = normalizeLogRecord(record, {
          now: this.now(),
          version: typeof record.version === "string" ? record.version : this.version,
          pid: typeof record.pid === "number" ? record.pid : process.pid,
        });
        const written = appendLogRecord(normalized, { dir: this.dir, prefix: PREFIX });
        if (written) count += 1;
      } catch {
        // best effort
      }
    }
    return count;
  }

  query(query: LogQuery = {}): LogRecord[] {
    return readLogRecords(this.dir, query);
  }

  exportBundle(query: LogQuery = {}): LogExportBundle {
    const items = this.query(query);
    const byLevel: Record<string, number> = {};
    const byScope: Record<string, number> = {};
    for (const item of items) {
      byLevel[item.level] = (byLevel[item.level] ?? 0) + 1;
      byScope[item.scope] = (byScope[item.scope] ?? 0) + 1;
    }
    return {
      generatedAt: this.now(),
      version: this.version,
      home: this.home,
      platform: process.platform,
      query,
      counts: { total: items.length, byLevel, byScope },
      items,
    };
  }

  stats(): LogServiceStats {
    const files = listLogFiles(this.dir, PREFIX);
    const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
    return {
      dir: this.dir,
      level: this.level,
      retentionDays: this.retentionDays,
      files,
      totalBytes,
    };
  }

  prune(): string[] {
    return pruneLogFiles(this.dir, this.retentionDays, PREFIX, this.now());
  }
}

export function createLogService(options: LogServiceOptions): LogService {
  return new LogService(options);
}
