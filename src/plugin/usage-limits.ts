import type { DaemonClient } from "./daemon-client.js";

type AnyRecord = Record<string, unknown>;

function asRecord(value: unknown): AnyRecord | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return value as AnyRecord;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function asBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function toLimitReport(item: unknown): AnyRecord | undefined {
  const rec = asRecord(item);
  if (!rec) return undefined;

  const source =
    asString(rec.source) ??
    asString(rec.providerID) ??
    asString(rec.providerId) ??
    asString(rec.provider) ??
    "opencode";
  const window = asString(rec.window) ?? asString(rec.period) ?? asString(rec.name) ?? "default";

  const percentRaw =
    asNumber(rec.percent) ??
    asNumber(rec.usagePercent) ??
    asNumber(rec.usage_percent) ??
    asNumber(rec.ratio) ??
    asNumber(rec.usedPercent);
  if (percentRaw === undefined) return undefined;

  // Accept either 0-1 or 0-100 percentages.
  const percent = percentRaw > 1 && percentRaw <= 100 ? percentRaw / 100 : percentRaw;

  const resetsAtRaw =
    asNumber(rec.resetsAt) ??
    asNumber(rec.resetAt) ??
    asNumber(rec.resets_at) ??
    asNumber(rec.reset_at) ??
    asNumber(rec.resetTime) ??
    asNumber(rec.reset_time);

  const resetsAt =
    resetsAtRaw === undefined
      ? Date.now() + 60 * 60 * 1000
      : resetsAtRaw < 1_000_000_000_000
        ? resetsAtRaw * 1000
        : resetsAtRaw;

  const providerID = asString(rec.providerID) ?? asString(rec.providerId) ?? asString(rec.provider);
  const limited = asBoolean(rec.limited) ?? asBoolean(rec.isLimited) ?? (percent >= 1);

  return {
    source,
    providerID,
    window,
    percent,
    limited,
    resetsAt,
    raw: rec,
  };
}

async function readLimitSource(ctx: unknown): Promise<unknown> {
  const root = asRecord(ctx);
  if (!root) return undefined;

  const experimental = asRecord(root.experimental);
  const expUsage = asRecord(experimental?.usage);
  const usage = asRecord(root.usage);

  const candidate =
    expUsage?.limits ??
    (usage as AnyRecord | undefined)?.limits ??
    (experimental as AnyRecord | undefined)?.limits;

  if (typeof candidate === "function") {
    try {
      return await (candidate as () => unknown)();
    } catch {
      return undefined;
    }
  }

  return candidate;
}

function normalizeLimitItems(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  const rec = asRecord(value);
  if (!rec) return [];

  // Common shapes: { items: [...] }, { limits: [...] }, or a single limit object.
  if (Array.isArray(rec.items)) return rec.items;
  if (Array.isArray(rec.limits)) return rec.limits;
  if (Array.isArray(rec.data)) return rec.data;

  // Map/object of windows.
  const values = Object.values(rec);
  if (values.length > 0 && values.every((v) => typeof v === "object" && v !== null)) return values;

  return [rec];
}

/**
 * Best-effort: read OpenCode usage limits (when exposed by host) and report to daemon.
 * No-op when unavailable or malformed.
 */
export async function pollUsageLimits(daemon: DaemonClient, ctx: unknown): Promise<number> {
  try {
    const source = await readLimitSource(ctx);
    if (source === undefined || source === null) return 0;

    const items = normalizeLimitItems(source);
    let reported = 0;
    for (const item of items) {
      const report = toLimitReport(item);
      if (!report) continue;
      const res = await daemon.post("/api/limits", report);
      if (res !== undefined) reported++;
    }

    if (reported > 0) {
      await daemon.post("/api/limits/evaluate", {});
    }
    return reported;
  } catch {
    // Best-effort by design.
    return 0;
  }
}
