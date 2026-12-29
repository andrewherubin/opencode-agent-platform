import {
  emptyState,
  STATE_VERSION,
  type CooldownEntry,
  type FailureAssessment,
  type FailureKind,
  type Issue,
  type IssueKind,
  type RouterState,
} from "./types.js";

const FAILURE_KINDS = new Set<FailureKind>([
  "rate_limit",
  "quota",
  "payment",
  "auth",
  "outage",
  "unavailable",
]);

const ISSUE_KINDS = new Set<IssueKind>([
  "context_overflow",
  "local_start",
  "local_busy",
  "timeout",
  "other",
  "rate_limit",
  "quota",
  "payment",
  "auth",
  "outage",
  "unavailable",
  "no_feasible_candidate",
  "modality_missing",
  "budget_exceeded",
]);

/** Keep expired entries for a week so post-mortems/debug logs still have context. */
export const EXPIRED_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
/** Two hits closer together than this are one failure seen by both the HTTP and retry hooks. */
export const DEDUP_WINDOW_MS = 10_000;
const MAX_ENTRIES = 500;

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function sanitizeEntry(key: string, value: unknown): CooldownEntry | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  if (!isFiniteNumber(raw.until)) return undefined;
  const kind = typeof raw.kind === "string" && FAILURE_KINDS.has(raw.kind as FailureKind) ? (raw.kind as FailureKind) : "outage";
  const lastHitAt = isFiniteNumber(raw.lastHitAt) ? raw.lastHitAt : isFiniteNumber(raw.startedAt) ? raw.startedAt : 0;
  return {
    key,
    kind,
    modelKey: typeof raw.modelKey === "string" ? raw.modelKey : "",
    startedAt: isFiniteNumber(raw.startedAt) ? raw.startedAt : lastHitAt,
    until: raw.until,
    hits: isFiniteNumber(raw.hits) && raw.hits >= 1 ? Math.floor(raw.hits) : 1,
    reason: typeof raw.reason === "string" ? raw.reason : "",
    lastHitAt,
  };
}

function sanitizeIssue(value: unknown): Issue | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  if (typeof raw.kind !== "string" || !ISSUE_KINDS.has(raw.kind as IssueKind)) return undefined;
  if (typeof raw.message !== "string") return undefined;
  const issue: Issue = { kind: raw.kind as IssueKind, message: raw.message };
  if (isFiniteNumber(raw.at)) issue.at = raw.at;
  if (typeof raw.key === "string") issue.key = raw.key;
  return issue;
}

/** Accept whatever came out of storage and return a valid state object. */
export function sanitizeState(value: unknown): RouterState {
  const state = emptyState();
  if (!value || typeof value !== "object") return state;
  const raw = value as Record<string, unknown>;
  if (raw.version !== STATE_VERSION || !raw.cooldowns || typeof raw.cooldowns !== "object" || Array.isArray(raw.cooldowns)) {
    return state;
  }
  for (const [key, entry] of Object.entries(raw.cooldowns as Record<string, unknown>)) {
    const clean = sanitizeEntry(key, entry);
    if (clean) state.cooldowns[key] = clean;
  }
  if (Array.isArray(raw.issues)) {
    state.issues = state.issues ?? [];
    for (const item of raw.issues) {
      const clean = sanitizeIssue(item);
      if (clean) state.issues.push(clean);
    }
  }
  return state;
}

export function pruneState(state: RouterState, now: number, retentionMs = EXPIRED_RETENTION_MS): boolean {
  let changed = false;
  for (const [key, entry] of Object.entries(state.cooldowns)) {
    if (entry.until < now - retentionMs) {
      delete state.cooldowns[key];
      changed = true;
    }
  }
  const entries = Object.entries(state.cooldowns);
  if (entries.length > MAX_ENTRIES) {
    entries.sort((a, b) => a[1].lastHitAt - b[1].lastHitAt);
    for (const [key] of entries.slice(0, entries.length - MAX_ENTRIES)) {
      delete state.cooldowns[key];
      changed = true;
    }
  }
  return changed;
}

/**
 * Prior hits for the keys an assessment would touch (used to escalate cooldowns). If the latest
 * hit is inside the dedup window, one hit is discounted because the current failure was already
 * counted by another hook (typically http.response followed by retry).
 */
export function previousHitsFor(
  state: RouterState,
  keys: readonly string[],
  now: number,
  dedupWindowMs = DEDUP_WINDOW_MS,
): number {
  let hits = 0;
  let latest = Number.NEGATIVE_INFINITY;
  for (const key of keys) {
    const entry = state.cooldowns[key];
    if (!entry || entry.until <= now) continue;
    hits = Math.max(hits, entry.hits);
    latest = Math.max(latest, entry.lastHitAt);
  }
  if (hits > 0 && now - latest < dedupWindowMs) return hits - 1;
  return hits;
}

/**
 * Write an assessment into the state. Repeated reports of the same failure within the dedup
 * window extend the cooldown (never shorten it) without inflating the hit counter.
 */
export function recordAssessment(
  state: RouterState,
  assessment: FailureAssessment,
  now: number,
  dedupWindowMs = DEDUP_WINDOW_MS,
): CooldownEntry[] {
  const updated: CooldownEntry[] = [];
  for (const key of assessment.keys) {
    const existing = state.cooldowns[key];
    const active = existing !== undefined && existing.until > now;
    const sameFailure = active && now - existing.lastHitAt < dedupWindowMs;
    const entry: CooldownEntry = {
      key,
      kind: assessment.kind,
      modelKey: assessment.modelKey,
      startedAt: active && existing ? existing.startedAt : now,
      until: active ? Math.max(existing.until, assessment.until) : assessment.until,
      hits: sameFailure ? existing.hits : (existing?.hits ?? 0) + 1,
      reason: assessment.reason,
      lastHitAt: sameFailure ? existing.lastHitAt : now,
    };
    state.cooldowns[key] = entry;
    updated.push(entry);
  }
  return updated;
}

/** Cooldown keys currently in effect for a candidate, with the one lasting longest. */
export function findActiveCooldown(
  state: RouterState,
  keys: readonly string[],
  now: number,
): { entry: CooldownEntry; key: string } | undefined {
  let best: { entry: CooldownEntry; key: string } | undefined;
  for (const key of keys) {
    const entry = state.cooldowns[key];
    if (!entry || entry.until <= now) continue;
    if (!best || entry.until > best.entry.until) best = { entry, key };
  }
  return best;
}
