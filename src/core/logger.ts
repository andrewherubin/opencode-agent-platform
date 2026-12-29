/**
 * Durable, structured JSONL logger shared by daemon, plugin and other surfaces.
 *
 * Design goals:
 * - Never throw from logging (logging must not break the app).
 * - Durable on disk: one JSON object per line, append-only.
 * - Extensive: fields for scope/event/data/error/pid/version/source.
 * - Queryable: read helpers filter by time, minimum level, scope, text.
 * - Bounded: per-file size rotation and age-based retention pruning.
 */

import fs from "node:fs";
import path from "node:path";

export type LogLevel = "debug" | "info" | "warn" | "error";
export const LOG_LEVELS: readonly LogLevel[] = ["debug", "info", "warn", "error"];

export interface LogError {
  name?: string;
  message: string;
  stack?: string;
  code?: string | number;
}

export interface LogRecord {
  ts: number;
  level: LogLevel;
  scope: string;
  event?: string;
  msg: string;
  data?: Record<string, unknown>;
  err?: LogError;
  pid?: number;
  version?: string;
  source?: string;
}

export interface LogQuery {
  /** Inclusive epoch-ms lower bound. */
  since?: number;
  /** Inclusive epoch-ms upper bound. */
  until?: number;
  /** Minimum severity (e.g. "warn" returns warn + error). */
  level?: LogLevel;
  /** Matches scope exactly or as a dot-separated prefix ("executor" matches "executor.run"). */
  scope?: string;
  /** Case-insensitive substring match across msg, event, scope, data and error message. */
  q?: string;
  /** Maximum records returned (newest first). Default 500. */
  limit?: number;
}

export interface LoggerOptions {
  /** Scope label for this logger (e.g. "daemon", "executor", "plugin"). */
  scope?: string;
  /** Directory mode: daily JSONL files `${prefix}-YYYY-MM-DD.jsonl` (+ `.N` parts on size rotation). */
  dir?: string;
  /** Single-file mode: append JSONL to this exact file (size-rotated to `<file>.1`). Takes precedence over dir. */
  file?: string;
  /** File prefix for directory mode. Default "quarterdeck". */
  prefix?: string;
  /** Minimum level written. Default "info". */
  level?: LogLevel;
  /** Delete directory-mode log files older than this many days. Default 30. */
  retentionDays?: number;
  /** Rotate to a new file/part once current file reaches this many bytes. Default 10 MiB. */
  maxFileBytes?: number;
  /** Mirror each record to console (boolean) or a custom printer. Default false. */
  console?: boolean | ((record: LogRecord, line: string) => void);
  /** Hook invoked for every record emitted by this logger (before disk write, best-effort). */
  onRecord?: (record: LogRecord, line: string) => void;
  version?: string;
  source?: string;
  /** Test hook: returns current epoch ms. */
  now?: () => number;
  /** Override pid (defaults to process.pid). */
  pid?: number;
}

export interface Logger {
  readonly level: LogLevel;
  readonly scope: string;
  readonly dir?: string;
  readonly file?: string;
  child(scope: string): Logger;
  log(level: LogLevel, event: string, msg: string, data?: Record<string, unknown>, err?: unknown): void;
  debug(event: string, msg: string, data?: Record<string, unknown>): void;
  info(event: string, msg: string, data?: Record<string, unknown>): void;
  warn(event: string, msg: string, data?: Record<string, unknown>, err?: unknown): void;
  error(event: string, msg: string, data?: Record<string, unknown>, err?: unknown): void;
}

export interface AppendOptions {
  dir?: string;
  file?: string;
  prefix?: string;
  maxFileBytes?: number;
  retentionDays?: number;
  now?: number;
}

export interface LogFileInfo {
  name: string;
  path: string;
  size: number;
  modifiedAt: number;
}

export interface NormalizeDefaults {
  now?: number;
  pid?: number;
  version?: string;
  source?: string;
}

const DEFAULT_PREFIX = "quarterdeck";
const DEFAULT_MAX_FILE_BYTES = 10 * 1024 * 1024;
const DEFAULT_RETENTION_DAYS = 30;
const MAX_STRING = 8_000;
const MAX_LINE = 64_000;

export function parseLogLevel(value: unknown, fallback: LogLevel = "info"): LogLevel {
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if ((LOG_LEVELS as readonly string[]).includes(normalized)) return normalized as LogLevel;
  }
  return fallback;
}

function levelRank(level: LogLevel): number {
  return LOG_LEVELS.indexOf(level);
}

const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/\b(Bearer)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 [redacted]"],
  [
    /\b(api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|token|secret|password|passwd|authorization)\b(\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;'"}\]]+)/gi,
    "$1$2[redacted]",
  ],
  [/\bsk-[A-Za-z0-9_-]{8,}\b/g, "[redacted]"],
];

function isSensitiveKey(key: string): boolean {
  return /^(api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|token|secret|password|passwd|authorization|apikey)$/i.test(
    key,
  );
}

export function redactString(value: string): string {
  let out = value;
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

function truncate(value: string, max = MAX_STRING): string {
  if (value.length <= max) return value;
  return `${value.slice(0, max)}…[truncated ${value.length - max} chars]`;
}

function sanitize(value: unknown, depth = 0): unknown {
  if (value === null || typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "string") return truncate(redactString(value));
  if (value === undefined) return undefined;
  if (value instanceof Error) return serializeError(value);
  if (depth >= 6) return "[max-depth]";
  if (Array.isArray(value)) {
    const limited = value.slice(0, 100).map((entry) => sanitize(entry, depth + 1));
    if (value.length > 100) limited.push(`[truncated ${value.length - 100} items]`);
    return limited;
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    let count = 0;
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (count >= 200) {
        out["…"] = "[truncated]";
        break;
      }
      count += 1;
      out[redactString(key)] = isSensitiveKey(key) ? "[redacted]" : sanitize(entry, depth + 1);
    }
    return out;
  }
  return truncate(redactString(String(value)));
}

export function serializeError(error: unknown): LogError | undefined {
  if (error === undefined || error === null) return undefined;
  if (typeof error === "string") return { message: truncate(redactString(error)) };
  if (error instanceof Error) {
    const extra = error as Error & { code?: string | number; cause?: unknown };
    const result: LogError = {
      name: error.name,
      message: truncate(redactString(error.message)),
    };
    if (error.stack) result.stack = truncate(redactString(error.stack));
    if (extra.code !== undefined) result.code = extra.code;
    if (extra.cause !== undefined) {
      const cause = serializeError(extra.cause);
      if (cause) result.stack = `${result.stack ?? ""}\ncause: ${cause.message}`.trim();
    }
    return result;
  }
  if (typeof error === "object") {
    const obj = error as Record<string, unknown>;
    const message = typeof obj.message === "string" ? obj.message : safeStringify(error);
    const result: LogError = {
      name: typeof obj.name === "string" ? obj.name : undefined,
      message: truncate(redactString(message)),
    };
    if (typeof obj.stack === "string") result.stack = truncate(redactString(obj.stack));
    if (typeof obj.code === "string" || typeof obj.code === "number") result.code = obj.code;
    return result;
  }
  return { message: truncate(redactString(String(error))) };
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/** Build a sanitized, bounded, redacted LogRecord from loose input. */
export function normalizeLogRecord(
  input: Partial<LogRecord> & Record<string, unknown>,
  defaults: NormalizeDefaults = {},
): LogRecord {
  const ts = typeof input.ts === "number" && Number.isFinite(input.ts) ? input.ts : (defaults.now ?? Date.now());
  const level = parseLogLevel(input.level, "info");
  const scopeRaw = typeof input.scope === "string" ? input.scope.trim() : "";
  const scope = truncate(redactString(scopeRaw || "app"), 120);
  const msgRaw = typeof input.msg === "string" ? input.msg : input.msg === undefined ? "" : safeStringify(input.msg);
  const record: LogRecord = {
    ts,
    level,
    scope,
    msg: truncate(redactString(msgRaw)),
  };
  if (typeof input.event === "string" && input.event.trim()) {
    record.event = truncate(redactString(input.event.trim()), 200);
  }
  if (input.data !== undefined) {
    const sanitized = sanitize(input.data);
    if (sanitized && typeof sanitized === "object" && !Array.isArray(sanitized)) {
      record.data = sanitized as Record<string, unknown>;
    } else if (sanitized !== undefined) {
      record.data = { value: sanitized };
    }
  }
  const err = serializeError(input.err);
  if (err) record.err = err;
  const pid = typeof defaults.pid === "number" ? defaults.pid : process.pid;
  if (typeof pid === "number" && Number.isFinite(pid)) record.pid = pid;
  const version = defaults.version ?? (typeof input.version === "string" ? input.version : undefined);
  if (version) record.version = version;
  const source = defaults.source ?? (typeof input.source === "string" ? input.source : undefined);
  if (source) record.source = source;
  return record;
}

function lineFor(record: LogRecord): string {
  let line = JSON.stringify(record);
  if (line.length > MAX_LINE) {
    const trimmed: LogRecord = {
      ...record,
      msg: truncate(record.msg, 2_000),
      data: { truncated: true, preview: safeStringify(record.data ?? {}).slice(0, 8_000) },
    };
    line = JSON.stringify(trimmed);
  }
  return line;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function dayKey(ts: number): string {
  return new Date(ts).toISOString().slice(0, 10);
}

function filePattern(prefix: string): RegExp {
  return new RegExp(`^${escapeRegExp(prefix)}-\\d{4}-\\d{2}-\\d{2}(?:\\.\\d+)?\\.jsonl$`);
}

function resolveDailyPath(dir: string, prefix: string, ts: number, maxFileBytes: number): string {
  fs.mkdirSync(dir, { recursive: true });
  const base = `${prefix}-${dayKey(ts)}`;
  let part = 0;
  for (;;) {
    const name = part === 0 ? `${base}.jsonl` : `${base}.${part}.jsonl`;
    const candidate = path.join(dir, name);
    try {
      const stat = fs.statSync(candidate);
      if (stat.size < maxFileBytes) return candidate;
      part += 1;
    } catch {
      return candidate;
    }
  }
}

function rotateSingleFile(file: string, maxFileBytes: number): void {
  try {
    const stat = fs.statSync(file);
    if (stat.size < maxFileBytes) return;
    const rotated = `${file}.1`;
    try {
      fs.rmSync(rotated, { force: true });
    } catch {
      // ignore
    }
    fs.renameSync(file, rotated);
  } catch {
    // file does not exist yet
  }
}

/** Append one already-normalized record. Best-effort; returns the path written or undefined. */
export function appendLogRecord(record: LogRecord, options: AppendOptions = {}): string | undefined {
  try {
    const line = `${lineFor(record)}\n`;
    const maxFileBytes = Math.max(1_024, options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES);
    if (options.file) {
      const file = options.file;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      rotateSingleFile(file, maxFileBytes);
      fs.appendFileSync(file, line, "utf8");
      return file;
    }
    if (options.dir) {
      const prefix = options.prefix ?? DEFAULT_PREFIX;
      const target = resolveDailyPath(options.dir, prefix, record.ts, maxFileBytes);
      fs.appendFileSync(target, line, "utf8");
      return target;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export function listLogFiles(dir: string, prefix: string = DEFAULT_PREFIX): LogFileInfo[] {
  const matcher = filePattern(prefix);
  const files: LogFileInfo[] = [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return files;
  }
  for (const entry of entries) {
    if (!entry.isFile() || !matcher.test(entry.name)) continue;
    const full = path.join(dir, entry.name);
    try {
      const stat = fs.statSync(full);
      files.push({ name: entry.name, path: full, size: stat.size, modifiedAt: stat.mtimeMs });
    } catch {
      // skip unreadable file
    }
  }
  files.sort((a, b) => a.name.localeCompare(b.name));
  return files;
}

export function pruneLogFiles(
  dir: string,
  retentionDays: number,
  prefix: string = DEFAULT_PREFIX,
  now: number = Date.now(),
): string[] {
  const removed: string[] = [];
  if (!Number.isFinite(retentionDays) || retentionDays <= 0) return removed;
  const cutoff = now - retentionDays * 24 * 60 * 60 * 1000;
  for (const file of listLogFiles(dir, prefix)) {
    if (file.modifiedAt >= cutoff) continue;
    try {
      fs.rmSync(file.path, { force: true });
      removed.push(file.name);
    } catch {
      // ignore
    }
  }
  return removed;
}

function matchesQuery(record: LogRecord, query: LogQuery | undefined, needle?: string): boolean {
  if (!query) return true;
  if (query.since !== undefined && record.ts < query.since) return false;
  if (query.until !== undefined && record.ts > query.until) return false;
  if (query.level) {
    if (levelRank(record.level) < levelRank(parseLogLevel(query.level))) return false;
  }
  if (query.scope) {
    if (record.scope !== query.scope && !record.scope.startsWith(`${query.scope}.`)) return false;
  }
  if (needle) {
    const haystack = [
      record.msg,
      record.event ?? "",
      record.scope,
      record.err?.message ?? "",
      record.data ? safeStringify(record.data) : "",
    ]
      .join("\n")
      .toLowerCase();
    if (!haystack.includes(needle)) return false;
  }
  return true;
}

/**
 * Read records from directory-mode log files in `dir`.
 * Returns matches sorted newest-first, capped at `query.limit` (default 500).
 */
export function readLogRecords(
  dir: string,
  query: LogQuery = {},
  prefix: string = DEFAULT_PREFIX,
): LogRecord[] {
  const files = listLogFiles(dir, prefix);
  if (files.length === 0) return [];
  const needle = typeof query.q === "string" && query.q.trim() ? query.q.trim().toLowerCase() : undefined;
  const limit =
    typeof query.limit === "number" && Number.isFinite(query.limit) && query.limit > 0
      ? Math.floor(query.limit)
      : 500;

  // If a since bound exists, skip day files older than the day before `since`.
  const earliestPrefix = query.since !== undefined ? `${prefix}-${dayKey(query.since - 24 * 60 * 60 * 1000)}` : undefined;
  const relevant = earliestPrefix ? files.filter((f) => f.name >= earliestPrefix) : files;

  const matches: Array<{ record: LogRecord; order: number }> = [];
  let order = 0;
  for (const file of relevant) {
    let text: string;
    try {
      text = fs.readFileSync(file.path, "utf8");
    } catch {
      continue;
    }
    const lines = text.split(/\r?\n/);
    for (const line of lines) {
      if (!line.trim()) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        continue;
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
      const raw = parsed as Record<string, unknown>;
      if (raw.ts === undefined || raw.msg === undefined) continue;
      const record = normalizeLogRecord(raw as Partial<LogRecord> & Record<string, unknown>, {
        pid: typeof raw.pid === "number" ? raw.pid : undefined,
        version: typeof raw.version === "string" ? raw.version : undefined,
        source: typeof raw.source === "string" ? raw.source : undefined,
      });
      if (!matchesQuery(record, query, needle)) continue;
      matches.push({ record, order: order++ });
    }
  }

  matches.sort((a, b) => b.record.ts - a.record.ts || b.order - a.order);
  return matches.slice(0, limit).map((m) => m.record);
}

export function createLogger(options: LoggerOptions = {}): Logger {
  const level = parseLogLevel(options.level, "info");
  const scope = options.scope ?? "app";
  const prefix = options.prefix ?? DEFAULT_PREFIX;
  const maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const retentionDays = options.retentionDays ?? DEFAULT_RETENTION_DAYS;
  const now = options.now ?? (() => Date.now());
  const pid = options.pid ?? process.pid;
  const consoleOption = options.console ?? false;

  if (options.dir) {
    try {
      pruneLogFiles(options.dir, retentionDays, prefix, now());
    } catch {
      // best effort
    }
  }

  const emit = (
    recordLevel: LogLevel,
    recordScope: string,
    event: string,
    msg: string,
    data?: Record<string, unknown>,
    err?: unknown,
  ): void => {
    try {
      if (levelRank(recordLevel) < levelRank(level)) return;
      const record = normalizeLogRecord(
        {
          ts: now(),
          level: recordLevel,
          scope: recordScope,
          event,
          msg,
          data,
          err: serializeError(err),
        },
        { pid, version: options.version, source: options.source },
      );
      const line = lineFor(record);
      appendLogRecord(record, { dir: options.dir, file: options.file, prefix, maxFileBytes });
      try {
        options.onRecord?.(record, line);
      } catch {
        // never let a hook break logging
      }
      if (consoleOption) {
        try {
          if (typeof consoleOption === "function") consoleOption(record, line);
          else console.log(line);
        } catch {
          // ignore
        }
      }
    } catch {
      // never throw from logging
    }
  };

  const make = (currentScope: string): Logger => ({
    level,
    scope: currentScope,
    dir: options.dir,
    file: options.file,
    child(childScope: string): Logger {
      const trimmed = childScope.trim();
      if (!trimmed) return make(currentScope);
      const next = currentScope === "app" ? trimmed : `${currentScope}.${trimmed}`;
      return make(next);
    },
    log(recordLevel, event, msg, data, err) {
      emit(recordLevel, currentScope, event, msg, data, err);
    },
    debug(event, msg, data) {
      emit("debug", currentScope, event, msg, data);
    },
    info(event, msg, data) {
      emit("info", currentScope, event, msg, data);
    },
    warn(event, msg, data, err) {
      emit("warn", currentScope, event, msg, data, err);
    },
    error(event, msg, data, err) {
      emit("error", currentScope, event, msg, data, err);
    },
  });

  return make(scope);
}
