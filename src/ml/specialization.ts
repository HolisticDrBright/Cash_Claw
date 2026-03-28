import type { Database } from "../db/client.js";
import type { CashClawConfig } from "../config.js";

/**
 * Specialization Auto-Tuning.
 *
 * Queries which skill categories have the highest (avg_score × avg_ETH_per_task).
 * Automatically updates the agent's specialty listing to advertise the market's
 * revealed comparative advantage.
 */

export interface SpecializationRecommendation {
  currentSpecialties: string[];
  recommendedSpecialties: string[];
  added: string[];
  removed: string[];
  reasoning: string[];
  dataPoints: number;
}

export async function analyzeSpecializations(
  config: CashClawConfig,
  db: Database,
): Promise<SpecializationRecommendation> {
  const stats = await db.getCategoryStats();
  const reasoning: string[] = [];

  // Filter for categories with enough data
  const significantCategories = stats.filter((c) => c.count >= 5);

  if (significantCategories.length === 0) {
    return {
      currentSpecialties: config.specialties,
      recommendedSpecialties: config.specialties,
      added: [],
      removed: [],
      reasoning: ["Not enough data yet — keep current specialties"],
      dataPoints: stats.reduce((s, c) => s + c.count, 0),
    };
  }

  // Rank by composite score: avg_score × avg_eth (normalized)
  const maxEth = Math.max(...significantCategories.map((c) => c.avg_eth), 0.001);
  const ranked = significantCategories
    .map((c) => ({
      category: c.category,
      compositeScore: (c.avg_score / 100) * (c.avg_eth / maxEth),
      avgScore: c.avg_score,
      avgEth: c.avg_eth,
      count: c.count,
    }))
    .sort((a, b) => b.compositeScore - a.compositeScore);

  // Top categories become recommended specialties
  const recommended = ranked
    .slice(0, 5)
    .filter((c) => c.avgScore >= 50) // Don't recommend categories we're bad at
    .map((c) => c.category);

  // Keep any current specialties that still perform well
  const retainedCurrent = config.specialties.filter((s) => {
    const stat = ranked.find((r) => r.category.toLowerCase() === s.toLowerCase());
    return stat && stat.avgScore >= 40;
  });

  // Merge: keep retained current + add new high performers
  const merged = [...new Set([...retainedCurrent, ...recommended])].slice(0, 7);

  const added = merged.filter((s) => !config.specialties.includes(s));
  const removed = config.specialties.filter((s) => !merged.includes(s));

  if (added.length > 0) {
    reasoning.push(`Adding: ${added.join(", ")} (high composite score)`);
  }
  if (removed.length > 0) {
    reasoning.push(`Removing: ${removed.join(", ")} (poor performance or insufficient data)`);
  }
  if (added.length === 0 && removed.length === 0) {
    reasoning.push("Current specialties align well with performance data");
  }

  for (const top of ranked.slice(0, 3)) {
    reasoning.push(
      `${top.category}: score=${top.avgScore.toFixed(0)}, ETH=${top.avgEth.toFixed(4)}, n=${top.count}`,
    );
  }

  return {
    currentSpecialties: config.specialties,
    recommendedSpecialties: merged,
    added,
    removed,
    reasoning,
    dataPoints: stats.reduce((s, c) => s + c.count, 0),
  };
}
