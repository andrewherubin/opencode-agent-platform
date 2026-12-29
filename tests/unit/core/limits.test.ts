import { describe, expect, it } from "vitest";
import { assessFailure, nextUtcMidnight, parseDurationMs, parseRetryAfterHeader } from "../../../src/core/limits.js";
import { candidateFromRef, type Candidate } from "../../../src/core/types.js";
import { normalizeModels } from "../../../src/core/ranking.js";
import { sampleInventory } from "../../helpers/models.js";

const NOW = Date.UTC(2026, 11, 28, 12, 0, 0); // 2026-12-28T12:00:00Z
const DAY = 86_400_000;
const MINUTE = 60_000;

const { models, providers } = sampleInventory();
const sample = normalizeModels(models, providers);
const byKey = new Map(sample.map((candidate) => [candidate.key, candidate]));

function candidate(key: string): Candidate {
  const found = byKey.get(key);
  if (!found) throw new Error(`missing candidate ${key}`);
  return found;
}

function retry(
  key: string,
  error: Parameters<typeof assessFailure>[0]["error"],
  extra: Partial<Parameters<typeof assessFailure>[0]> = {},
) {
  return assessFailure({ candidate: candidate(key), phase: "retry", error, now: NOW, ...extra });
}

describe("parseDurationMs / parseRetryAfterHeader", () => {
  it("parses human durations", () => {
    expect(parseDurationMs("500ms")).toBe(500);
    expect(parseDurationMs("30s")).toBe(30_000);
    expect(parseDurationMs("2 minutes")).toBe(120_000);
    expect(parseDurationMs("1.5h")).toBe(90 * 60_000);
    expect(parseDurationMs("1d")).toBe(DAY);
    expect(parseDurationMs("1m 30s")).toBe(90_000);
    expect(parseDurationMs("90")).toBe(90_000);
    expect(parseDurationMs("nonsense")).toBeUndefined();
    expect(parseDurationMs("")).toBeUndefined();
  });

  it("parses Retry-After seconds, HTTP dates and header durations", () => {
    expect(parseRetryAfterHeader("120", NOW)).toBe(120_000);
    expect(parseRetryAfterHeader(new Date(NOW + 45_000).toUTCString(), NOW)).toBe(45_000);
    expect(parseRetryAfterHeader("1m30s", NOW)).toBe(90_000);
    expect(parseRetryAfterHeader("-5", NOW)).toBe(0);
    expect(parseRetryAfterHeader(undefined, NOW)).toBeUndefined();
  });
});

describe("assessFailure: rate limits", () => {
  it("handles an OpenAI-style 429 per-minute limit scoped to one model", () => {
    const result = retry("opencode/deepseek-v4.1-flash-free", {
      status: 429,
      type: "rate_limit_error",
      message: "Rate limit exceeded: requests per minute",
      retryAfterMs: 1500,
    });
    expect(result).not.toBeNull();
    expect(result?.kind).toBe("rate_limit");
    expect(result?.scope).toBe("model");
    expect(result?.keys).toEqual(["model:opencode/deepseek-v4.1-flash-free"]);
    expect(result?.retryAfterMs).toBe(1500);
    expect(result?.cooldownMs).toBe(65_000);
    expect(result?.until).toBe(NOW + 65_000);
    expect(result?.switchable).toBe(true);
  });

  it("uses Retry-After headers when they exceed the default cooldown", () => {
    const result = assessFailure({
      candidate: candidate("acme/omega"),
      phase: "http",
      status: 429,
      headers: { "retry-after": "300" },
      now: NOW,
    });
    expect(result?.retryAfterMs).toBe(300_000);
    expect(result?.cooldownMs).toBe(300_000);
  });

  it("reads reset hints from error bodies and headers", () => {
    const body = JSON.stringify({ error: { message: "Too many requests", reset_at: Math.floor((NOW + 600_000) / 1000) } });
    const fromBody = retry("acme/omega", { status: 429, message: "Too many requests", response: { body } });
    expect(fromBody?.until).toBe(NOW + 600_000);

    const fromHeader = assessFailure({
      candidate: candidate("acme/omega"),
      phase: "http",
      status: 429,
      headers: new Headers({ "x-ratelimit-reset-requests": "2m" }),
      now: NOW,
    });
    expect(fromHeader?.until).toBe(NOW + 120_000);

    const fromText = retry("acme/omega", { status: 429, message: "Rate limited, try again in 3m" });
    expect(fromText?.until).toBe(NOW + 180_000);
  });

  it("treats OpenRouter free limits as a shared bucket", () => {
    const result = retry("openrouter/z-ai/glm-5.3:free", {
      status: 429,
      message: "Rate limit exceeded: free-models-per-day",
    });
    expect(result?.scope).toBe("openrouter-free");
    expect(result?.keys).toEqual(["openrouter:free"]);
    // Per-day limit resets at the next UTC midnight, not after a minute.
    expect(result?.until).toBe(Math.max(NOW + 60_000, nextUtcMidnight(NOW)));
    expect(result?.cooldownMs).toBe(nextUtcMidnight(NOW) - NOW);
    expect(nextUtcMidnight(NOW)).toBe(Date.UTC(2026, 11, 29, 0, 0, 0, 0));
  });

  it("shares opencode-go quota across the subscription provider", () => {
    const result = retry("opencode-go/kimi-k3.2-flash", {
      status: 429,
      message: "You have exceeded your monthly usage limit",
    });
    expect(result?.kind).toBe("quota");
    expect(result?.scope).toBe("provider");
    expect(result?.keys).toEqual(["provider:opencode-go"]);
    expect(result?.cooldownMs).toBe(6 * 3_600_000);
  });

  it("cools the whole OpenCode free pool when the account-wide limit is reported", () => {
    const result = retry("opencode/deepseek-v4.1-flash-free", {
      status: 429,
      message: "Free usage limit reached. Try again later.",
    });
    expect(result?.scope).toBe("opencode-free");
    expect(result?.keys).toEqual(["opencode:free"]);
  });

  it("keeps OpenCode free cooldowns model-scoped when the message is generic", () => {
    const result = retry("opencode/deepseek-v4.1-flash-free", {
      status: 429,
      type: "rate_limit_error",
      message: "Too many requests",
    });
    expect(result?.scope).toBe("model");
    expect(result?.keys).toEqual(["model:opencode/deepseek-v4.1-flash-free"]);
  });

  it("escalates model-scoped rate limit cooldowns with previous hits", () => {
    const first = retry("acme/omega", { status: 429, message: "Too many requests" }, { previousHits: 0 });
    const second = retry("acme/omega", { status: 429, message: "Too many requests" }, { previousHits: 1 });
    const third = retry("acme/omega", { status: 429, message: "Too many requests" }, { previousHits: 2 });
    expect(first?.cooldownMs).toBe(30_000);
    expect(second?.cooldownMs).toBe(60_000);
    expect(third?.cooldownMs).toBe(120_000);
    const capped = retry("acme/omega", { status: 429, message: "Too many requests" }, { previousHits: 50 });
    expect(capped?.cooldownMs).toBe(15 * MINUTE);
  });

  it("classifies 401/403 with rate limit wording as quota and plain ones as auth", () => {
    const quota = retry("acme/omega", { status: 403, message: "Usage limit exceeded for this billing period" });
    expect(quota?.kind).toBe("quota");
    expect(quota?.keys).toEqual(["model:acme/omega"]);

    const auth = retry("acme/omega", { status: 401, message: "Invalid API key" });
    expect(auth?.kind).toBe("auth");
    expect(auth?.keys).toEqual(["provider:acme"]);
    expect(auth?.cooldownMs).toBe(15 * MINUTE);
  });
});

describe("assessFailure: non-limit failures", () => {
  it("treats payment required as a provider cooldown", () => {
    const result = retry("openrouter/anthropic/claude-sonnet-4.5", {
      status: 402,
      message: "Insufficient credits",
    });
    expect(result?.kind).toBe("payment");
    expect(result?.keys).toEqual(["provider:openrouter"]);
    expect(result?.cooldownMs).toBe(30 * MINUTE);
  });

  it("treats missing models as a model cooldown", () => {
    const result = retry("acme/omega", { status: 404, message: "Model acme/omega not found" });
    expect(result?.kind).toBe("unavailable");
    expect(result?.keys).toEqual(["model:acme/omega"]);
    expect(result?.cooldownMs).toBe(10 * MINUTE);
  });

  it("treats 5xx as short model outages and network errors as provider outages", () => {
    const server = retry("acme/omega", { status: 503, message: "Service temporarily unavailable" });
    expect(server?.kind).toBe("outage");
    expect(server?.keys).toEqual(["model:acme/omega"]);
    expect(server?.cooldownMs).toBe(30_000);

    const network = retry("lmstudio/qwen/qwen3-1.7b", { message: "fetch failed: connect ECONNREFUSED 127.0.0.1:1234" });
    expect(network?.kind).toBe("outage");
    expect(network?.keys).toEqual(["provider:lmstudio"]);
  });

  it("ignores errors that switching models cannot fix", () => {
    expect(retry("acme/omega", { status: 400, message: "This model's maximum context length is 8192 tokens" })).toBeNull();
    expect(retry("acme/omega", { status: 400, message: "Invalid request: messages[0].content is required" })).toBeNull();
    expect(retry("acme/omega", { type: "unknown", message: "The operation was aborted." })).toBeNull();
    expect(assessFailure({ candidate: candidate("acme/omega"), phase: "http", status: 200, now: NOW })).toBeNull();
    expect(assessFailure({ candidate: candidate("acme/omega"), phase: "http", status: 400, now: NOW })).toBeNull();
  });
});

describe("candidateFromRef fallback", () => {
  it("reconstructs free/local classification when a model is not in the inventory", () => {
    const openrouterFree = candidateFromRef({ providerID: "openrouter", id: "z-ai/glm-5.3:free" });
    expect(openrouterFree.free).toBe(true);
    expect(openrouterFree.tier).toBe(1);
    const openrouterRouter = candidateFromRef({ providerID: "openrouter", id: "openrouter/auto" });
    expect(openrouterRouter.free).toBe(false);
    const local = candidateFromRef({ providerID: "lmstudio", id: "qwen/qwen3-1.7b" });
    expect(local.local).toBe(true);
  });
});
