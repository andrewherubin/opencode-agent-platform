import type { Candidate } from "./types.js";

export interface CostEstimate {
  inputCost: number;
  outputCost: number;
  cachedCost: number;
  total: number;
}

/**
 * Estimate the cost of a request for a candidate. Prices are treated as USD per 1M tokens.
 * Local and free models are always zero. Subscription models use their list price.
 */
export function estimateCost(
  candidate: Candidate,
  inputTokens: number,
  outputTokens: number,
  cachedInputTokens = 0,
): CostEstimate {
  if (candidate.local || candidate.free) {
    return { inputCost: 0, outputCost: 0, cachedCost: 0, total: 0 };
  }

  const inputRate = candidate.inputPrice;
  const outputRate = candidate.outputPrice;
  // Cached input is billed at the (discounted) input rate when no separate cache price exists.
  const cachedRate = inputRate;

  const inputCost = (Math.max(0, inputTokens) / 1_000_000) * inputRate;
  const outputCost = (Math.max(0, outputTokens) / 1_000_000) * outputRate;
  const cachedCost = (Math.max(0, cachedInputTokens) / 1_000_000) * cachedRate;

  return {
    inputCost,
    outputCost,
    cachedCost,
    total: inputCost + outputCost + cachedCost,
  };
}
