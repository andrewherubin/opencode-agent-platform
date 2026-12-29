import {
  cooldownModelKey,
  cooldownProviderKey,
  type Candidate,
  type FailureAssessment,
  type FailureKind,
  type RawFailure,
} from "./types.js";

export interface FailureInput {
  candidate: Candidate;
  phase: "retry" | "http";
  error?: RawFailure;
  status?: number;
  headers?: Headers | Record<string, string | undefined>;
  now: number;
  previousHits?: number;
}

const NETWORK_TEXT =
  /econnrefused|econnreset|enotfound|etimedout|eai_again|fetch failed|network error|socket hang up|connection refused|connection reset|connect timeout|dns lookup|terminated/i;
const QUOTA_TEXT = /quota|usage limit|limit reached|exceeded (?:your )?(?:current )?(?:quota|limit|usage)|out of (?:credits|quota)|free-models-per|requests per (?:minute|day|hour|month)/i;
const PAYMENT_TEXT = /insufficient (?:credits|funds|balance|quota)|out of credits|credit balance|billing|payment required|add credits|top up|not enough credits/i;
const AUTH_TEXT = /invalid (?:api )?key|unauthorized|forbidden|authentication|permission denied|access denied|no auth|missing api key/i;
const RATE_TEXT = /rate.?limit|too many requests|429|free-models-per|rpm limit|tpm limit/i;
const MODEL_MISSING_TEXT = /model.*(?:not found|does not exist|unavailable|unsupported)|no such model|unknown model/i;
const POLICY_TEXT = /trains on (?:your )?(?:request )?data|data training|training.*request data|allow paid endpoints that train|privacy settings|policy.*(?:training|data)/i;

function textOf(error: RawFailure | undefined): string {
  if (!error) return "";
  return [error.type, error.message, error.response?.body].filter(Boolean).join(" ").toLowerCase();
}

function headerValue(headers: FailureInput["headers"], name: string): string | undefined {
  if (!headers) return undefined;
  if (typeof (headers as Headers).get === "function") {
    return (headers as Headers).get(name) ?? undefined;
  }
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers as Record<string, string | undefined>)) {
    if (key.toLowerCase() === target && value !== undefined) return value;
  }
  return undefined;
}

export function parseDurationMs(value: string): number | undefined {
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) return undefined;
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) return Number(trimmed) * 1000;
  const pattern = /(\d+(?:\.\d+)?)\s*(ms|s|sec|secs|seconds?|m|min|mins|minutes?|h|hr|hrs|hours?|d|days?)/g;
  let total = 0;
  let matched = false;
  for (const match of trimmed.matchAll(pattern)) {
    const amount = Number(match[1]);
    const unit = match[2] ?? "";
    if (!Number.isFinite(amount)) continue;
    matched = true;
    if (unit === "ms") total += amount;
    else if (unit.startsWith("s")) total += amount * 1000;
    else if (unit.startsWith("m")) total += amount * 60_000;
    else if (unit.startsWith("h")) total += amount * 3_600_000;
    else if (unit.startsWith("d")) total += amount * 86_400_000;
  }
  return matched ? total : undefined;
}

function timestampMs(value: number): number {
  // Seconds since epoch are below 1e11 today; millisecond timestamps are around 1e12+.
  return value > 1e11 ? value : value * 1000;
}

function parseTimestamp(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return timestampMs(value);
  if (typeof value === "string" && value.trim()) {
    if (/^\d+(?:\.\d+)?$/.test(value.trim())) return timestampMs(Number(value));
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function hintFromBody(body: string | undefined, now: number): { retryMs?: number; resetAt?: number } {
  if (!body) return {};
  let result: { retryMs?: number; resetAt?: number } = {};
  try {
    const parsed = JSON.parse(body) as Record<string, unknown>;
    const visit = (value: unknown, depth: number): void => {
      if (!value || depth > 5) return;
      if (Array.isArray(value)) {
        for (const item of value) visit(item, depth + 1);
        return;
      }
      if (typeof value !== "object") return;
      for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
        const normalized = key.toLowerCase().replace(/[^a-z]/g, "");
        if (typeof nested === "number" || typeof nested === "string") {
          if (normalized === "retryafter" || normalized === "retryafterseconds" || normalized === "retryaftersecond") {
            const seconds = Number(nested);
            if (Number.isFinite(seconds) && seconds >= 0) result.retryMs = Math.max(result.retryMs ?? 0, seconds * 1000);
          } else if (normalized === "retryafterms") {
            const ms = Number(nested);
            if (Number.isFinite(ms) && ms >= 0) result.retryMs = Math.max(result.retryMs ?? 0, ms);
          } else if (
            normalized === "resetat" ||
            normalized === "resetsat" ||
            normalized === "reset" ||
            normalized === "expiresat" ||
            normalized === "resettime"
          ) {
            const at = parseTimestamp(nested);
            if (at !== undefined && at > now) result.resetAt = Math.max(result.resetAt ?? 0, at);
          }
        }
        visit(nested, depth + 1);
      }
    };
    visit(parsed, 0);
  } catch {
    // Not JSON; fall back to regex hints below.
  }
  const retrySeconds = /retry[_ -]?after(?:[_ -]?seconds)?["']?\s*[:=]\s*(\d+(?:\.\d+)?)/i.exec(body);
  if (retrySeconds?.[1]) result.retryMs = Math.max(result.retryMs ?? 0, Number(retrySeconds[1]) * 1000);
  const resetMatch = /(?:reset|expires)[_a-z]*["']?\s*[:=]\s*["']?(\d{10,13})/i.exec(body);
  if (resetMatch?.[1]) {
    const at = timestampMs(Number(resetMatch[1]));
    if (at > now) result.resetAt = Math.max(result.resetAt ?? 0, at);
  }
  return result;
}

function hintsFromText(text: string): { retryMs?: number; resetAt?: number } {
  const result: { retryMs?: number; resetAt?: number } = {};
  const inMatch = /\b(?:try again|retry|wait)\s+(?:in\s+|after\s+)?(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|secs?|seconds?|m|mins?|minutes?|h|hours?)\b/i.exec(
    text,
  );
  if (inMatch?.[1] && inMatch[2]) {
    const ms = parseDurationMs(`${inMatch[1]}${inMatch[2].toLowerCase()}`);
    if (ms !== undefined) result.retryMs = ms;
  }
  return result;
}

function retryAfterFromHeader(value: string | undefined, now: number): number | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const ms = Number(trimmed) * 1000;
    return Number.isFinite(ms) ? Math.max(0, ms) : undefined;
  }
  const date = Date.parse(trimmed);
  if (Number.isFinite(date)) return Math.max(0, date - now);
  return parseDurationMs(trimmed);
}

interface HeaderHints {
  retryMs?: number;
  resetAt?: number;
}

function hintsFromHeaders(headers: FailureInput["headers"], now: number): HeaderHints {
  const result: HeaderHints = {};
  const retryAfter = retryAfterFromHeader(headerValue(headers, "retry-after"), now);
  if (retryAfter !== undefined) result.retryMs = Math.max(result.retryMs ?? 0, retryAfter);
  const retryAfterMs = Number(headerValue(headers, "retry-after-ms"));
  if (Number.isFinite(retryAfterMs) && retryAfterMs >= 0) {
    result.retryMs = Math.max(result.retryMs ?? 0, retryAfterMs);
  }
  for (const name of ["x-ratelimit-reset-requests", "x-ratelimit-reset-tokens"]) {
    const duration = parseDurationMs(headerValue(headers, name) ?? "");
    if (duration !== undefined) {
      result.retryMs = Math.max(result.retryMs ?? 0, duration);
      result.resetAt = Math.max(result.resetAt ?? 0, now + duration);
    }
  }
  for (const name of ["x-ratelimit-reset", "ratelimit-reset", "x-rate-limit-reset"]) {
    const raw = headerValue(headers, name);
    if (!raw) continue;
    const parsed = parseTimestamp(raw);
    if (parsed !== undefined && parsed > now) result.resetAt = Math.max(result.resetAt ?? 0, parsed);
  }
  return result;
}

export function nextUtcMidnight(now: number): number {
  const date = new Date(now);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1, 0, 0, 0, 0);
}

function classifyKind(status: number, text: string, type: string): FailureKind | undefined {
  if (status === 402) return "payment";
  if (status === 429) return /quota|usage limit|per[-_ ]?day|per[-_ ]?month|monthly|daily/i.test(text) ? "quota" : "rate_limit";
  // Provider privacy/data-training policy refusals should cool only this model, not the whole provider.
  if (POLICY_TEXT.test(text) || MODEL_MISSING_TEXT.test(text)) return "unavailable";
  if (status === 401 || status === 403) {
    if (QUOTA_TEXT.test(text) || RATE_TEXT.test(text)) return "quota";
    return "auth";
  }
  if (status === 404) return "unavailable";
  if (status >= 500 && status <= 599) return "outage";
  if (type.includes("rate-limit") || type.includes("rate_limit") || type.includes("ratelimit")) return "rate_limit";
  if (type.includes("quota") || type.includes("usage") || type.includes("billing") || type.includes("payment")) return "quota";
  if (type.includes("auth") || type.includes("unauthorized") || type.includes("forbidden")) return "auth";
  if (PAYMENT_TEXT.test(text)) return "payment";
  if (AUTH_TEXT.test(text)) return "auth";
  if (RATE_TEXT.test(text)) return "rate_limit";
  if (QUOTA_TEXT.test(text)) return "quota";
  if (NETWORK_TEXT.test(text)) return "outage";
  return undefined;
}

function scopeFor(candidate: Candidate, kind: FailureKind, status: number, text: string): {
  keys: string[];
  scope: FailureAssessment["scope"];
} {
  const model = cooldownModelKey(candidate.key);
  if (kind === "payment" || kind === "auth") {
    return { keys: [cooldownProviderKey(candidate.providerID)], scope: "provider" };
  }
  if (kind === "outage") {
    // A local server returning 5xx is the server itself being unhealthy, so the whole provider
    // is cooled. Cloud 5xx is usually a single model/backend and only cools that model.
    const providerWide = NETWORK_TEXT.test(text) || candidate.local;
    return providerWide
      ? { keys: [cooldownProviderKey(candidate.providerID)], scope: "provider" }
      : { keys: [model], scope: "model" };
  }
  if (kind === "unavailable") return { keys: [model], scope: "model" };

  // rate_limit or quota
  if (candidate.providerID === "openrouter" && candidate.free) {
    return { keys: ["openrouter:free"], scope: "openrouter-free" };
  }
  if (candidate.providerID === "opencode-go") {
    return { keys: [cooldownProviderKey("opencode-go")], scope: "provider" };
  }
  if (candidate.providerID === "opencode" && candidate.free) {
    const accountWide = /account|global|free-models|shared|usage limit|daily|monthly|per[-_ ]?day/i.test(text) || status === 402;
    if (accountWide) return { keys: ["opencode:free"], scope: "opencode-free" };
  }
  return { keys: [model], scope: "model" };
}

/** Classify a failure and compute how long the affected model/group should be cooled down. */
export function assessFailure(input: FailureInput): FailureAssessment | null {
  const { candidate, error, now } = input;
  const status = Number(error?.status ?? input.status ?? 0);
  const text = textOf(error);
  const type = String(error?.type ?? "").toLowerCase();

  // Support HTML/date Retry-After confusion by parsing headers and body hints regardless of kind.
  const headerHints = hintsFromHeaders(input.headers, now);
  const bodyHints = hintFromBody(error?.response?.body, now);
  const textHints = hintsFromText(String(error?.message ?? ""));
  const retryAfterCandidates = [
    error?.retryAfterMs,
    headerHints.retryMs,
    bodyHints.retryMs,
    textHints.retryMs,
  ].filter((value): value is number => typeof value === "number" && Number.isFinite(value) && value > 0);
  const retryAfterMs = retryAfterCandidates.length ? Math.max(...retryAfterCandidates) : undefined;

  const kind = classifyKind(status, text, type);
  if (!kind) return null;

  // 401/403 with unrelated text is still auth; other unexpected 4xx are not switchable.
  if (!error && input.phase === "http" && ![401, 402, 403, 429, 404].includes(status) && status < 500) return null;

  const { keys, scope } = scopeFor(candidate, kind, status, text);
  const previousHits = Math.max(0, input.previousHits ?? 0);
  const perDay = /per[-_ ]?day|daily|free-models-per-day|requests per day/i.test(text);
  const perMin = /per[-_ ]?min(?:ute)?|free-models-per-min|requests per minute|rpm/i.test(text);
  const perHour = /per[-_ ]?hour|hourly|requests per hour/i.test(text);
  const perMonth = /per[-_ ]?month|monthly/i.test(text);
  const perWeek = /per[-_ ]?week|weekly/i.test(text);

  const resetAtCandidates = [headerHints.resetAt, bodyHints.resetAt].filter(
    (value): value is number => typeof value === "number" && value > now && value <= now + 31 * 86_400_000,
  );
  const explicitResetAt = resetAtCandidates.length ? Math.max(...resetAtCandidates) : undefined;

  let baseMs: number;
  switch (kind) {
    case "payment":
      baseMs = 30 * 60_000;
      break;
    case "auth":
      baseMs = 15 * 60_000;
      break;
    case "unavailable":
      baseMs = 10 * 60_000;
      break;
    case "outage":
      baseMs = 30_000;
      break;
    case "rate_limit":
    case "quota":
    default:
      if (perMonth) baseMs = 6 * 3_600_000;
      else if (perWeek) baseMs = 30 * 60_000;
      else if (perDay) baseMs = explicitResetAt !== undefined ? 60_000 : Math.max(60_000, nextUtcMidnight(now) - now);
      else if (perHour) baseMs = 3_600_000;
      else if (perMin) baseMs = 65_000;
      else if (scope === "openrouter-free" || scope === "opencode-free" || (scope === "provider" && candidate.providerID === "opencode-go")) {
        baseMs = 60_000;
      } else {
        baseMs = Math.min(15 * 60_000, 30_000 * 2 ** Math.min(previousHits, 5));
      }
      break;
  }

  // Never let a tiny Retry-After (like 1 second) defeat a known per-minute/shared bucket.
  let until = now + Math.max(baseMs, retryAfterMs ?? 0);
  if (explicitResetAt !== undefined) until = Math.max(until, explicitResetAt);
  const maxUntil = now + 31 * 86_400_000;
  until = Math.min(until, maxUntil);

  const rawReason = String(error?.message ?? error?.response?.body ?? `HTTP ${status}`).replace(/\s+/g, " ").trim();
  const reason = `${status || kind}${rawReason ? ` � ${rawReason}` : ""}`.slice(0, 180);

  return {
    switchable: true,
    kind,
    status: status || undefined,
    keys,
    scope,
    until,
    cooldownMs: until - now,
    retryAfterMs,
    reason,
    modelKey: candidate.key,
    hitAt: now,
  };
}

export function isRateLimitFailure(input: FailureInput): boolean {
  const assessment = assessFailure(input);
  return assessment?.kind === "rate_limit" || assessment?.kind === "quota";
}

/** Parse an OpenAI-style Retry-After / reset header into milliseconds; exported for tests. */
export function parseRetryAfterHeader(value: string | undefined, now: number): number | undefined {
  return retryAfterFromHeader(value, now);
}
