import { describe, expect, it } from "vitest";
import { estimateCost, type CostEstimate } from "../../../src/core/pricing.js";
import type { Candidate } from "../../../src/core/types.js";

function candidate(overrides: Partial<Candidate> = {}): Candidate {
  return {
    key: "test/test-model",
    providerID: "test",
    id: "test-model",
    name: "Test Model",
    context: 8192,
    maxOutput: 4096,
    inputModalities: ["text"],
    tools: true,
    enabled: true,
    costTiers: [{ input: 0.5, output: 1.5 }],
    inputPrice: 0.5,
    outputPrice: 1.5,
    free: false,
    local: false,
    tier: 3,
    tierLabel: "paid",
    raw: {} as any,
    ...overrides,
  };
}

describe("estimateCost", () => {
  it("returns zero for local models", () => {
    const result = estimateCost(candidate({ local: true }), 1000, 500);
    expect(result).toEqual({ inputCost: 0, outputCost: 0, cachedCost: 0, total: 0 });
  });

  it("returns zero for free models", () => {
    const result = estimateCost(candidate({ free: true }), 1000, 500);
    expect(result).toEqual({ inputCost: 0, outputCost: 0, cachedCost: 0, total: 0 });
  });

  it("calculates cost for paid models", () => {
    const result = estimateCost(candidate({ inputPrice: 2.0, outputPrice: 6.0 }), 1_000_000, 500_000);
    expect(result.inputCost).toBe(2.0);
    expect(result.outputCost).toBe(3.0);
    expect(result.cachedCost).toBe(0);
    expect(result.total).toBe(5.0);
  });

  it("handles cached input tokens", () => {
    const result = estimateCost(candidate({ inputPrice: 1.0 }), 500_000, 100_000, 250_000);
    expect(result.inputCost).toBe(0.5);
    expect(result.outputCost).toBeCloseTo(0.15);
    expect(result.cachedCost).toBe(0.25);
    expect(result.total).toBeCloseTo(0.9);
  });

  it("handles zero tokens", () => {
    const result = estimateCost(candidate(), 0, 0, 0);
    expect(result).toEqual({ inputCost: 0, outputCost: 0, cachedCost: 0, total: 0 });
  });

  it("handles negative tokens as zero", () => {
    const result = estimateCost(candidate({ inputPrice: 1.0, outputPrice: 2.0 }), -100, -50, -25);
    expect(result.inputCost).toBe(0);
    expect(result.outputCost).toBe(0);
    expect(result.cachedCost).toBe(0);
    expect(result.total).toBe(0);
  });

  it("handles subscription tier models", () => {
    const result = estimateCost(candidate({ inputPrice: 0.1, outputPrice: 0.3, tier: 2, tierLabel: "subscription" }), 2_000_000, 1_000_000);
    expect(result.inputCost).toBe(0.2);
    expect(result.outputCost).toBe(0.3);
    expect(result.total).toBe(0.5);
  });

  it("calculates fractional costs correctly", () => {
    const result = estimateCost(candidate({ inputPrice: 0.15, outputPrice: 0.6 }), 100_000, 50_000);
    expect(result.inputCost).toBe(0.015);
    expect(result.outputCost).toBe(0.03);
    expect(result.total).toBe(0.045);
  });

  it("uses cached rate equal to input rate when no separate cache price", () => {
    const c = candidate({ inputPrice: 0.5, outputPrice: 1.5 });
    const result = estimateCost(c, 0, 0, 1_000_000);
    expect(result.cachedCost).toBe(0.5);
  });

  it("returns CostEstimate type with all required fields", () => {
    const result: CostEstimate = estimateCost(candidate(), 100, 100);
    expect(result).toHaveProperty("inputCost");
    expect(result).toHaveProperty("outputCost");
    expect(result).toHaveProperty("cachedCost");
    expect(result).toHaveProperty("total");
  });
});
