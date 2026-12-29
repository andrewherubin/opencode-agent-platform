import { describe, expect, it } from "vitest";
import {
  DEDUP_WINDOW_MS,
  EXPIRED_RETENTION_MS,
  findActiveCooldown,
  previousHitsFor,
  pruneState,
  recordAssessment,
  sanitizeState,
} from "../../../src/core/state.js";
import { emptyState, type FailureAssessment, type RouterState } from "../../../src/core/types.js";

const NOW = 1_800_000_000_000;

function assessment(overrides: Partial<FailureAssessment> = {}): FailureAssessment {
  return {
    switchable: true,
    kind: "rate_limit",
    status: 429,
    keys: ["model:acme/omega"],
    scope: "model",
    until: NOW + 30_000,
    cooldownMs: 30_000,
    reason: "429 � Too many requests",
    modelKey: "acme/omega",
    hitAt: NOW,
    ...overrides,
  };
}

describe("sanitizeState", () => {
  it("returns an empty state for missing or malformed values", () => {
    expect(sanitizeState(undefined)).toEqual(emptyState());
    expect(sanitizeState("nope")).toEqual(emptyState());
    expect(sanitizeState({ version: 99, cooldowns: {} })).toEqual(emptyState());
    expect(sanitizeState({ version: 1, cooldowns: [] })).toEqual(emptyState());
  });

  it("keeps valid entries and repairs partial ones", () => {
    const state = sanitizeState({
      version: 1,
      cooldowns: {
        "model:a": { until: NOW + 1000, kind: "rate_limit", modelKey: "a", startedAt: NOW, hits: 2, reason: "x", lastHitAt: NOW },
        "model:b": { until: NOW + 2000, kind: "mystery-kind", hits: -4 },
        "model:c": { kind: "rate_limit" },
        "model:d": "junk",
      },
    });
    expect(Object.keys(state.cooldowns).sort()).toEqual(["model:a", "model:b"]);
    expect(state.cooldowns["model:a"]?.hits).toBe(2);
    expect(state.cooldowns["model:b"]).toMatchObject({ until: NOW + 2000, kind: "outage", hits: 1, lastHitAt: 0 });
  });
});

describe("recordAssessment", () => {
  it("records a new cooldown with one hit", () => {
    const state = emptyState();
    const entries = recordAssessment(state, assessment(), NOW);
    expect(entries).toHaveLength(1);
    expect(state.cooldowns["model:acme/omega"]).toMatchObject({
      key: "model:acme/omega",
      kind: "rate_limit",
      modelKey: "acme/omega",
      startedAt: NOW,
      until: NOW + 30_000,
      hits: 1,
      lastHitAt: NOW,
    });
  });

  it("counts separate failures as hits and never shortens the cooldown", () => {
    const state = emptyState();
    recordAssessment(state, assessment(), NOW);
    // A second failure later with a shorter cooldown keeps the longer existing "until".
    const later = NOW + 20_000;
    recordAssessment(state, assessment({ until: later + 5_000, reason: "second" }), later);
    const entry = state.cooldowns["model:acme/omega"];
    expect(entry?.hits).toBe(2);
    expect(entry?.startedAt).toBe(NOW);
    expect(entry?.lastHitAt).toBe(later);
    expect(entry?.until).toBe(NOW + 30_000);
    expect(entry?.reason).toBe("second");

    // Once the cooldown expired, the next failure starts a fresh streak but keeps counting hits,
    // and a longer cooldown extends the window.
    const third = NOW + 40_000;
    recordAssessment(state, assessment({ until: third + 120_000 }), third);
    const after = state.cooldowns["model:acme/omega"];
    expect(after?.hits).toBe(3);
    expect(after?.startedAt).toBe(third);
    expect(after?.until).toBe(third + 120_000);
  });

  it("merges duplicate reports of the same failure within the dedup window", () => {
    const state = emptyState();
    recordAssessment(state, assessment(), NOW);
    recordAssessment(state, assessment({ until: NOW + 65_000, reason: "retry saw body" }), NOW + 200);
    const entry = state.cooldowns["model:acme/omega"];
    expect(entry?.hits).toBe(1);
    expect(entry?.startedAt).toBe(NOW);
    expect(entry?.lastHitAt).toBe(NOW);
    expect(entry?.until).toBe(NOW + 65_000);
    expect(entry?.reason).toBe("retry saw body");
  });

  it("starts a new streak once the old cooldown expired", () => {
    const state = emptyState();
    recordAssessment(state, assessment(), NOW);
    const later = NOW + 120_000;
    recordAssessment(state, assessment({ until: later + 30_000 }), later);
    const entry = state.cooldowns["model:acme/omega"];
    expect(entry?.hits).toBe(2);
    expect(entry?.startedAt).toBe(later);
    expect(entry?.until).toBe(later + 30_000);
  });

  it("writes every key in the assessment (group cooldowns)", () => {
    const state = emptyState();
    recordAssessment(state, assessment({ keys: ["openrouter:free", "provider:openrouter"], scope: "openrouter-free" }), NOW);
    expect(Object.keys(state.cooldowns).sort()).toEqual(["openrouter:free", "provider:openrouter"]);
  });
});

describe("previousHitsFor", () => {
  it("discounts one hit inside the dedup window", () => {
    const state = emptyState();
    recordAssessment(state, assessment(), NOW);
    expect(previousHitsFor(state, ["model:acme/omega"], NOW + 500)).toBe(0);
    expect(previousHitsFor(state, ["model:acme/omega"], NOW + DEDUP_WINDOW_MS + 1)).toBe(1);
    expect(previousHitsFor(state, ["model:acme/omega"], NOW + 60_000)).toBe(0);
    expect(previousHitsFor(state, ["model:unknown"], NOW)).toBe(0);
  });

  it("takes the maximum across group keys", () => {
    const state: RouterState = emptyState();
    // Hits are older than the dedup window, so they are not discounted.
    state.cooldowns["openrouter:free"] = {
      key: "openrouter:free",
      kind: "rate_limit",
      modelKey: "x",
      startedAt: NOW - 60_000,
      until: NOW + 60_000,
      hits: 3,
      reason: "",
      lastHitAt: NOW - DEDUP_WINDOW_MS - 1,
    };
    state.cooldowns["model:a"] = {
      key: "model:a",
      kind: "rate_limit",
      modelKey: "a",
      startedAt: NOW - 60_000,
      until: NOW + 60_000,
      hits: 1,
      reason: "",
      lastHitAt: NOW - DEDUP_WINDOW_MS - 1,
    };
    expect(previousHitsFor(state, ["model:a", "openrouter:free"], NOW)).toBe(3);
  });
});

describe("pruneState", () => {
  it("drops entries that expired more than the retention window ago", () => {
    const state = emptyState();
    state.cooldowns["old"] = {
      key: "old",
      kind: "outage",
      modelKey: "a",
      startedAt: 0,
      until: NOW - EXPIRED_RETENTION_MS - 1,
      hits: 1,
      reason: "",
      lastHitAt: 0,
    };
    state.cooldowns["recent"] = {
      key: "recent",
      kind: "outage",
      modelKey: "b",
      startedAt: NOW - 1000,
      until: NOW - 500,
      hits: 1,
      reason: "",
      lastHitAt: NOW - 1000,
    };
    expect(pruneState(state, NOW)).toBe(true);
    expect(Object.keys(state.cooldowns)).toEqual(["recent"]);
    expect(pruneState(state, NOW)).toBe(false);
  });

  it("caps the number of stored entries", () => {
    const state = emptyState();
    for (let i = 0; i < 520; i += 1) {
      state.cooldowns[`model:${i}`] = {
        key: `model:${i}`,
        kind: "rate_limit",
        modelKey: String(i),
        startedAt: NOW,
        until: NOW + 1000,
        hits: 1,
        reason: "",
        lastHitAt: NOW + i,
      };
    }
    pruneState(state, NOW);
    expect(Object.keys(state.cooldowns)).toHaveLength(500);
    expect(state.cooldowns["model:0"]).toBeUndefined();
    expect(state.cooldowns["model:519"]).toBeDefined();
  });
});

describe("findActiveCooldown", () => {
  it("returns the active entry that lasts longest", () => {
    const state = emptyState();
    state.cooldowns["a"] = {
      key: "a",
      kind: "rate_limit",
      modelKey: "x",
      startedAt: NOW,
      until: NOW + 1000,
      hits: 1,
      reason: "",
      lastHitAt: NOW,
    };
    state.cooldowns["b"] = {
      key: "b",
      kind: "rate_limit",
      modelKey: "x",
      startedAt: NOW,
      until: NOW + 5000,
      hits: 1,
      reason: "",
      lastHitAt: NOW,
    };
    state.cooldowns["c"] = {
      key: "c",
      kind: "rate_limit",
      modelKey: "x",
      startedAt: NOW,
      until: NOW - 1,
      hits: 1,
      reason: "",
      lastHitAt: NOW,
    };
    expect(findActiveCooldown(state, ["a", "b", "c"], NOW)?.key).toBe("b");
    expect(findActiveCooldown(state, ["c"], NOW)).toBeUndefined();
    expect(findActiveCooldown(state, ["missing"], NOW)).toBeUndefined();
  });
});
