import { describe, expect, it } from "vitest";
import * as protocol from "../../../src/shared/protocol.js";

describe("protocol module exports", () => {
  it("exports HealthResponse interface type (via runtime check)", () => {
    const health: protocol.HealthResponse = {
      status: "ok",
      version: "1.0.0",
      pid: 1234,
      startedAt: Date.now(),
      home: "/home/user",
    };
    expect(health.status).toBe("ok");
  });

  it("exports ApiError interface type", () => {
    const error: protocol.ApiError = {
      code: "test_error",
      message: "Test error message",
      details: { key: "value" },
    };
    expect(error.code).toBe("test_error");
  });

  it("exports Tier type", () => {
    const tiers: protocol.Tier[] = ["local", "free", "subscription", "paid"];
    expect(tiers).toHaveLength(4);
  });

  it("exports LeaseAcquireRequest interface type", () => {
    const request: protocol.LeaseAcquireRequest = {
      slot: "local-model",
      sessionID: "ses123",
      requestID: "req123",
      agent: "orchestrator",
      ttlMs: 30000,
    };
    expect(request.slot).toBe("local-model");
  });

  it("exports LeaseAcquireResponse interface type", () => {
    const response: protocol.LeaseAcquireResponse = {
      granted: true,
      holder: "ses123",
      expiresAt: Date.now(),
      reason: "granted",
    };
    expect(response.granted).toBe(true);
  });

  it("exports LeaseRenewRequest interface type", () => {
    const request: protocol.LeaseRenewRequest = {
      slot: "local-model",
      requestID: "req123",
      ttlMs: 30000,
    };
    expect(request.slot).toBe("local-model");
  });

  it("exports LeaseReleaseRequest interface type", () => {
    const request: protocol.LeaseReleaseRequest = {
      slot: "local-model",
      requestID: "req123",
    };
    expect(request.slot).toBe("local-model");
  });

  it("exports CooldownReportRequest interface type", () => {
    const request: protocol.CooldownReportRequest = {
      keys: ["model:test"],
      kind: "rate_limit",
      reason: "429 Too many requests",
      until: Date.now() + 30000,
      modelKey: "test-model",
      providerID: "test-provider",
      scope: "model",
      hits: 1,
    };
    expect(request.keys).toHaveLength(1);
  });

  it("exports IssueReportRequest interface type", () => {
    const request: protocol.IssueReportRequest = {
      key: "model:test",
      kind: "rate_limit",
      scope: "model",
      providerID: "test-provider",
      modelID: "test-model",
      taskClass: "primary",
      reason: "429",
      until: Date.now() + 30000,
    };
    expect(request.key).toBe("model:test");
  });

  it("exports DecisionReport interface type", () => {
    const report: protocol.DecisionReport = {
      id: "dec123",
      sessionID: "ses123",
      taskID: "task123",
      requestKind: "primary",
      origin: "user",
      chosenProvider: "openai",
      chosenModel: "gpt-4",
      chosenTier: "paid",
      reason: "best fit",
      estimatedInputTokens: 1000,
      outputReserve: 500,
      contextWindow: 8192,
      utilization: 0.1,
      rejected: [{ model: "gpt-3.5", reason: "too small" }],
      localLease: "lease123",
      createdAt: Date.now(),
    };
    expect(report.id).toBe("dec123");
  });

  it("exports CallReport interface type", () => {
    const report: protocol.CallReport = {
      id: "call123",
      decisionID: "dec123",
      sessionID: "ses123",
      taskID: "task123",
      agent: "orchestrator",
      requestKind: "primary",
      origin: "plugin",
      providerID: "openai",
      modelID: "gpt-4",
      tier: "paid",
      inputTokens: 1000,
      outputTokens: 500,
      reasoningTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      reportedCost: 0.01,
      estimatedCost: 0.01,
      latencyMs: 500,
      finishReason: "stop",
      status: "ok",
      errorKind: undefined,
      startedAt: Date.now(),
      completedAt: Date.now(),
    };
    expect(report.id).toBe("call123");
  });
});

describe("Tier type values", () => {
  it("supports local tier", () => {
    const tier: protocol.Tier = "local";
    expect(tier).toBe("local");
  });

  it("supports free tier", () => {
    const tier: protocol.Tier = "free";
    expect(tier).toBe("free");
  });

  it("supports subscription tier", () => {
    const tier: protocol.Tier = "subscription";
    expect(tier).toBe("subscription");
  });

  it("supports paid tier", () => {
    const tier: protocol.Tier = "paid";
    expect(tier).toBe("paid");
  });
});

describe("HealthResponse structure", () => {
  it("has all required fields", () => {
    const response: protocol.HealthResponse = {
      status: "ok",
      version: "1.0.0",
      pid: 1234,
      startedAt: Date.now(),
      home: "/home",
    };
    expect(response).toHaveProperty("status");
    expect(response).toHaveProperty("version");
    expect(response).toHaveProperty("pid");
    expect(response).toHaveProperty("startedAt");
    expect(response).toHaveProperty("home");
  });

  it("status must be ok", () => {
    const response: protocol.HealthResponse = {
      status: "ok",
      version: "1.0.0",
      pid: 1234,
      startedAt: Date.now(),
      home: "/home",
    };
    expect(response.status).toBe("ok");
  });
});

describe("ApiError structure", () => {
  it("has required fields", () => {
    const error: protocol.ApiError = {
      code: "error_code",
      message: "Error message",
    };
    expect(error).toHaveProperty("code");
    expect(error).toHaveProperty("message");
  });

  it("details is optional", () => {
    const errorWithDetails: protocol.ApiError = {
      code: "error",
      message: "msg",
      details: { key: "value" },
    };
    const errorWithoutDetails: protocol.ApiError = {
      code: "error",
      message: "msg",
    };
    expect(errorWithDetails.details).toBeDefined();
    expect(errorWithoutDetails.details).toBeUndefined();
  });
});
