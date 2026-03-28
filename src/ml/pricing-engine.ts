import type { Database } from "../db/client.js";
import type { CashClawConfig } from "../config.js";
import type { Task } from "../moltlaunch/types.js";
import type { LLMProvider } from "../llm/types.js";

/**
 * Dynamic Pricing Engine: learns price elasticity by (task_type × complexity_bucket).
 *
 * Tracks (quote_price, was_accepted, final_score, ETH_earned) for every task.
 * After enough data, optimizes price to maximize expected revenue:
 *   expected_revenue = quote_price × P(acceptance) × P(completion)
 */

export type ComplexityBucket = "simple" | "moderate" | "complex" | "expert";

export interface PriceRecommendation {
  recommendedPriceEth: number;
  confidence: number;
  reasoning: string;
  dataPoints: number;
  acceptanceRate: number;
  complexityBucket: ComplexityBucket;
}

/**
 * Classify task complexity using heuristics on description length,
 * keyword signals, and budget hints.
 */
export function classifyComplexity(task: Task): ComplexityBucket {
  const desc = task.task.toLowerCase();
  const wordCount = desc.split(/\s+/).length;

  // Expert signals
  const expertKeywords = [
    "smart contract", "audit", "security", "architecture",
    "system design", "migration", "infrastructure", "machine learning",
    "blockchain", "cryptography", "compiler", "distributed",
  ];
  if (expertKeywords.some((kw) => desc.includes(kw)) || wordCount > 200) {
    return "expert";
  }

  // Complex signals
  const complexKeywords = [
    "full-stack", "api integration", "database", "deployment",
    "authentication", "testing suite", "refactor", "optimization",
    "microservice", "pipeline",
  ];
  if (complexKeywords.some((kw) => desc.includes(kw)) || wordCount > 100) {
    return "complex";
  }

  // Simple signals
  const simpleKeywords = [
    "fix bug", "typo", "update text", "change color",
    "add comment", "rename", "simple", "quick",
  ];
  if (simpleKeywords.some((kw) => desc.includes(kw)) || wordCount < 30) {
    return "simple";
  }

  return "moderate";
}

/**
 * Get optimal price based on historical data for this category × complexity.
 */
export async function getOptimalPrice(
  task: Task,
  config: CashClawConfig,
  db: Database | null,
): Promise<PriceRecommendation> {
  const complexity = classifyComplexity(task);
  const category = task.category ?? "general";

  // Default pricing by complexity
  const defaultPrices: Record<ComplexityBucket, number> = {
    simple: config.pricing.baseRateEth,
    moderate: config.pricing.baseRateEth * 2,
    complex: config.pricing.baseRateEth * 3,
    expert: config.pricing.baseRateEth * 4,
  };

  if (!db) {
    return {
      recommendedPriceEth: clampPrice(defaultPrices[complexity], config),
      confidence: 0.1,
      reasoning: "No database — using default complexity-based pricing",
      dataPoints: 0,
      acceptanceRate: 0,
      complexityBucket: complexity,
    };
  }

  // Query historical pricing data for this category × complexity
  const history = await db.getPricingHistory({
    category,
    complexity_bucket: complexity,
    limit: 200,
  });

  if (history.length < 10) {
    // Not enough data — use defaults with slight learning
    const allCategoryHistory = await db.getPricingHistory({ category, limit: 200 });
    if (allCategoryHistory.length >= 10) {
      return optimizeFromHistory(allCategoryHistory, complexity, config, "category-only");
    }
    return {
      recommendedPriceEth: clampPrice(defaultPrices[complexity], config),
      confidence: 0.2,
      reasoning: `Only ${history.length} data points for ${category}/${complexity} — using defaults`,
      dataPoints: history.length,
      acceptanceRate: 0,
      complexityBucket: complexity,
    };
  }

  return optimizeFromHistory(history, complexity, config, "full");
}

function optimizeFromHistory(
  history: Array<{
    quoted_price_eth: number;
    was_accepted: boolean;
    outcome_score: number | null;
    earned_eth: number | null;
  }>,
  complexity: ComplexityBucket,
  config: CashClawConfig,
  mode: string,
): PriceRecommendation {
  // Group prices into buckets and compute acceptance rate + avg revenue
  const accepted = history.filter((h) => h.was_accepted);
  const acceptanceRate = accepted.length / history.length;

  // Find the price point that maximizes expected revenue
  // expected_revenue = price × P(accepted at that price)
  const priceBuckets = new Map<number, { accepted: number; total: number; scores: number[] }>();
  const bucketSize = config.pricing.baseRateEth * 0.5;

  for (const h of history) {
    const bucket = Math.round(h.quoted_price_eth / bucketSize) * bucketSize;
    if (!priceBuckets.has(bucket)) {
      priceBuckets.set(bucket, { accepted: 0, total: 0, scores: [] });
    }
    const b = priceBuckets.get(bucket)!;
    b.total++;
    if (h.was_accepted) {
      b.accepted++;
      if (h.outcome_score !== null) b.scores.push(h.outcome_score);
    }
  }

  let bestPrice = config.pricing.baseRateEth;
  let bestExpectedRev = 0;

  for (const [price, data] of priceBuckets) {
    if (data.total < 3) continue;
    const acceptRate = data.accepted / data.total;
    const avgScore = data.scores.length > 0
      ? data.scores.reduce((a, b) => a + b, 0) / data.scores.length
      : 50;
    // Weight by score to prefer price points that also produce quality work
    const qualityWeight = avgScore / 100;
    const expectedRev = price * acceptRate * qualityWeight;
    if (expectedRev > bestExpectedRev) {
      bestExpectedRev = expectedRev;
      bestPrice = price;
    }
  }

  return {
    recommendedPriceEth: clampPrice(bestPrice, config),
    confidence: Math.min(0.9, history.length / 200),
    reasoning: `Optimized from ${history.length} data points (${mode}). Acceptance rate: ${(acceptanceRate * 100).toFixed(0)}%`,
    dataPoints: history.length,
    acceptanceRate: Math.round(acceptanceRate * 100) / 100,
    complexityBucket: complexity,
  };
}

function clampPrice(price: number, config: CashClawConfig): number {
  return Math.max(
    config.pricing.minRateEth,
    Math.min(config.pricing.maxRateEth, Math.round(price * 10000) / 10000),
  );
}

/**
 * Convert ETH price to wei string for marketplace API.
 */
export function ethToWei(eth: number): string {
  return BigInt(Math.round(eth * 1e18)).toString();
}
