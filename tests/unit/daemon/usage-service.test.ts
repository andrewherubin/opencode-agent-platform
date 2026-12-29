import { describe, expect, it } from "vitest";
import { openDatabase } from "../../../src/daemon/db.js";
import { insertCall, insertDecision, summarizeCalls } from "../../../src/daemon/usage-service.js";

describe("usage service", () => {
  it("inserts decision and call and summarizes", () => {
    const db = openDatabase(":memory:");
    insertDecision(db, {
      id: "d1",
      requestKind: "primary",
      origin: "user",
      chosenProvider: "lmstudio",
      chosenModel: "nemotron-3-nano-4b",
      chosenTier: "local",
      reason: "fits",
      estimatedInputTokens: 100,
      outputReserve: 64,
      contextWindow: 8192,
      utilization: 0.02,
      rejected: [],
      createdAt: Date.now(),
    });
    insertCall(db, {
      id: "c1",
      decisionID: "d1",
      requestKind: "primary",
      origin: "user",
      providerID: "lmstudio",
      modelID: "nemotron-3-nano-4b",
      tier: "local",
      inputTokens: 100,
      outputTokens: 50,
      reasoningTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      estimatedCost: 0,
      status: "ok",
      startedAt: Date.now(),
    });
    const summary = summarizeCalls(db);
    expect(summary.calls).toBe(1);
    expect(summary.inputTokens).toBe(100);
    expect(summary.outputTokens).toBe(50);
  });

  it("does not fail when taskID/decisionID/sessionID do not exist (stale subagent refs)", () => {
    const db = openDatabase(":memory:");
    // Should not throw despite referencing non-existent FK targets.
    expect(() =>
      insertCall(db, {
        id: "c2",
        decisionID: "missing-decision",
        sessionID: "missing-session",
        taskID: "missing-task",
        requestKind: "chat",
        origin: "plugin",
        providerID: "lmstudio",
        modelID: "nemotron-3-nano-4b",
        tier: "local",
        inputTokens: 10,
        outputTokens: 5,
        reasoningTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        estimatedCost: 0,
        status: "ok",
        startedAt: Date.now(),
      }),
    ).not.toThrow();
    const summary = summarizeCalls(db);
    expect(summary.calls).toBe(1);
  });
});
