import type { DatabaseSync } from "node:sqlite";

export interface PlatformSettings {
  allowPaid: boolean;
  localModel: string;
  lmsContextLength: number;
  outputReserve: number;
  localFallback: boolean;
  manualModel: string;
  retentionDays: number;
  warnThreshold: number;
  criticalThreshold: number;
}

const KEY = "platform.settings";

export function defaultSettings(): PlatformSettings {
  return {
    allowPaid: process.env.SMART_ROUTER_ALLOW_PAID !== "0",
    localModel: process.env.SMART_ROUTER_LOCAL_MODEL || "nvidia/nemotron-3-nano-4b",
    lmsContextLength: Number(process.env.SMART_ROUTER_LMS_CONTEXT ?? 8192) || 8192,
    outputReserve: Number(process.env.SMART_ROUTER_OUTPUT_RESERVE ?? 4096) || 4096,
    localFallback: process.env.SMART_ROUTER_LOCAL_FALLBACK !== "0",
    manualModel: process.env.SMART_ROUTER_MANUAL_MODEL || "",
    retentionDays: 90,
    warnThreshold: 0.8,
    criticalThreshold: 0.95,
  };
}

export function getSettings(db: DatabaseSync): PlatformSettings {
  const defaults = defaultSettings();
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(KEY) as { value?: string } | undefined;
  if (!row?.value) return defaults;
  try {
    const stored = JSON.parse(row.value) as Partial<PlatformSettings>;
    return { ...defaults, ...stored };
  } catch {
    return defaults;
  }
}

export function updateSettings(db: DatabaseSync, patch: Partial<PlatformSettings>): PlatformSettings {
  const current = getSettings(db);
  const next: PlatformSettings = { ...current };
  if (typeof patch.allowPaid === "boolean") next.allowPaid = patch.allowPaid;
  if (typeof patch.localModel === "string") next.localModel = patch.localModel;
  if (typeof patch.lmsContextLength === "number" && Number.isFinite(patch.lmsContextLength)) next.lmsContextLength = Math.round(patch.lmsContextLength);
  if (typeof patch.outputReserve === "number" && Number.isFinite(patch.outputReserve)) next.outputReserve = Math.round(patch.outputReserve);
  if (typeof patch.localFallback === "boolean") next.localFallback = patch.localFallback;
  if (typeof patch.manualModel === "string") next.manualModel = patch.manualModel;
  if (typeof patch.retentionDays === "number" && Number.isFinite(patch.retentionDays)) next.retentionDays = Math.round(patch.retentionDays);
  if (typeof patch.warnThreshold === "number" && Number.isFinite(patch.warnThreshold)) next.warnThreshold = patch.warnThreshold;
  if (typeof patch.criticalThreshold === "number" && Number.isFinite(patch.criticalThreshold)) next.criticalThreshold = patch.criticalThreshold;
  db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(KEY, JSON.stringify(next), Date.now());
  return next;
}
