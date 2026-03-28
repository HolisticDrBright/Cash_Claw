import type { Task } from "../moltlaunch/types.js";

/**
 * Structured outcome scoring: computes a normalized 0-100 score
 * from multiple signals, replacing the raw 1-5 client rating.
 *
 * Formula:
 *   score = (rating/5 × 50)
 *         + (eth_earned/expected_eth × 20)  // capped at 20
 *         + revision_penalty               // -5 per revision, max -15
 *         + return_client_bonus            // +10 if client has returned before
 *         + speed_bonus                    // up to +5 for fast resolution
 */

export interface OutcomeScoreInput {
  /** Client's 1-5 rating */
  clientRating: number;
  /** ETH actually earned */
  ethEarned: number;
  /** ETH that was quoted/expected */
  expectedEth: number;
  /** Number of revision rounds */
  revisionCount: number;
  /** Whether this client has used the agent before */
  isReturnClient: boolean;
  /** Duration from task start to completion in ms */
  durationMs: number;
  /** Median duration for this task category in ms (0 = no data) */
  medianDurationMs: number;
}

export interface OutcomeScoreResult {
  score: number;
  breakdown: {
    ratingComponent: number;
    ethComponent: number;
    revisionPenalty: number;
    returnBonus: number;
    speedBonus: number;
  };
}

export function computeOutcomeScore(input: OutcomeScoreInput): OutcomeScoreResult {
  // Rating component: 0-50 points
  const ratingComponent = Math.max(0, Math.min(50, (input.clientRating / 5) * 50));

  // ETH earned vs expected: 0-20 points
  let ethComponent = 0;
  if (input.expectedEth > 0) {
    const ethRatio = input.ethEarned / input.expectedEth;
    ethComponent = Math.max(0, Math.min(20, ethRatio * 20));
  } else if (input.ethEarned > 0) {
    ethComponent = 20; // Got paid with no expectation set
  }

  // Revision penalty: -5 per revision, max -15
  const revisionPenalty = Math.max(-15, -(input.revisionCount * 5));

  // Return client bonus: +10
  const returnBonus = input.isReturnClient ? 10 : 0;

  // Speed bonus: up to +5 if faster than median
  let speedBonus = 0;
  if (input.medianDurationMs > 0 && input.durationMs > 0) {
    const speedRatio = input.medianDurationMs / input.durationMs;
    if (speedRatio > 1) {
      speedBonus = Math.min(5, (speedRatio - 1) * 5);
    }
  }

  const raw = ratingComponent + ethComponent + revisionPenalty + returnBonus + speedBonus;
  const score = Math.max(0, Math.min(100, Math.round(raw * 10) / 10));

  return {
    score,
    breakdown: {
      ratingComponent: Math.round(ratingComponent * 10) / 10,
      ethComponent: Math.round(ethComponent * 10) / 10,
      revisionPenalty,
      returnBonus,
      speedBonus: Math.round(speedBonus * 10) / 10,
    },
  };
}

/**
 * Estimate expected ETH from a task, using budget or quoted price.
 */
export function estimateExpectedEth(task: Task, quotedPriceEth?: number): number {
  if (quotedPriceEth && quotedPriceEth > 0) return quotedPriceEth;
  if (task.quotedPriceWei) {
    return parseFloat(task.quotedPriceWei) / 1e18;
  }
  if (task.budgetWei) {
    return parseFloat(task.budgetWei) / 1e18;
  }
  return 0;
}
