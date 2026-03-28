import type { Database } from "../db/client.js";
import type { ClientProfile } from "../db/schema.js";

/**
 * Client LTV (Lifetime Value) Scoring.
 *
 * Tracks per-client: task_count, avg_rating, avg_ETH, revision_rate, return_rate.
 * Computes an LTV score to prioritize high-value clients and flag problematic ones.
 *
 * LTV formula:
 *   ltv = (task_count × 10, max 30)
 *       + (avg_rating/5 × 25)
 *       + (total_eth × 200, max 25)
 *       - (revision_rate × 20)
 *       + (return_rate × 20)
 */

export interface ClientLTVUpdate {
  clientAddress: string;
  taskId: string;
  rating?: number;
  ethEarned?: number;
  revisionCount: number;
}

export async function updateClientProfile(
  db: Database,
  update: ClientLTVUpdate,
): Promise<ClientProfile> {
  const existing = await db.getClientProfile(update.clientAddress);
  const now = new Date().toISOString();

  if (!existing) {
    // New client
    const profile: Omit<ClientProfile, "id" | "updated_at"> = {
      client_address: update.clientAddress,
      task_count: 1,
      avg_rating: update.rating ?? 0,
      avg_eth_earned: update.ethEarned ?? 0,
      total_eth_earned: update.ethEarned ?? 0,
      revision_rate: update.revisionCount > 0 ? 1 : 0,
      return_rate: 0,
      ltv_score: computeLTV({
        task_count: 1,
        avg_rating: update.rating ?? 3,
        total_eth_earned: update.ethEarned ?? 0,
        revision_rate: update.revisionCount > 0 ? 1 : 0,
        return_rate: 0,
      }),
      first_seen_at: now,
      last_seen_at: now,
    };
    return db.upsertClientProfile(profile);
  }

  // Update existing client
  const newTaskCount = existing.task_count + 1;
  const newTotalEth = existing.total_eth_earned + (update.ethEarned ?? 0);
  const newAvgEth = newTotalEth / newTaskCount;

  // Rolling average for rating
  let newAvgRating = existing.avg_rating;
  if (update.rating !== undefined && update.rating > 0) {
    newAvgRating =
      (existing.avg_rating * existing.task_count + update.rating) / newTaskCount;
  }

  // Revision rate: proportion of tasks that had revisions
  const tasksWithRevisions = existing.revision_rate * existing.task_count;
  const newRevisionRate =
    (tasksWithRevisions + (update.revisionCount > 0 ? 1 : 0)) / newTaskCount;

  // Return rate: 1 means this is a returning client
  const newReturnRate = Math.min(1, (newTaskCount - 1) / newTaskCount);

  const updatedProfile: Omit<ClientProfile, "id" | "updated_at"> = {
    client_address: update.clientAddress,
    task_count: newTaskCount,
    avg_rating: Math.round(newAvgRating * 100) / 100,
    avg_eth_earned: Math.round(newAvgEth * 10000) / 10000,
    total_eth_earned: Math.round(newTotalEth * 10000) / 10000,
    revision_rate: Math.round(newRevisionRate * 100) / 100,
    return_rate: Math.round(newReturnRate * 100) / 100,
    ltv_score: computeLTV({
      task_count: newTaskCount,
      avg_rating: newAvgRating,
      total_eth_earned: newTotalEth,
      revision_rate: newRevisionRate,
      return_rate: newReturnRate,
    }),
    first_seen_at: existing.first_seen_at,
    last_seen_at: now,
  };

  return db.upsertClientProfile(updatedProfile);
}

function computeLTV(data: {
  task_count: number;
  avg_rating: number;
  total_eth_earned: number;
  revision_rate: number;
  return_rate: number;
}): number {
  const taskBonus = Math.min(30, data.task_count * 10);
  const ratingBonus = (data.avg_rating / 5) * 25;
  const ethBonus = Math.min(25, data.total_eth_earned * 200);
  const revisionPenalty = data.revision_rate * 20;
  const returnBonus = data.return_rate * 20;

  const raw = taskBonus + ratingBonus + ethBonus - revisionPenalty + returnBonus;
  return Math.max(0, Math.min(100, Math.round(raw * 10) / 10));
}

/**
 * Check if a client is high-LTV (should be prioritized).
 */
export async function isHighLTVClient(
  db: Database,
  clientAddress: string,
): Promise<{ isHighLTV: boolean; ltvScore: number; taskCount: number }> {
  const profile = await db.getClientProfile(clientAddress);
  if (!profile) {
    return { isHighLTV: false, ltvScore: 0, taskCount: 0 };
  }
  return {
    isHighLTV: profile.ltv_score >= 60,
    ltvScore: profile.ltv_score,
    taskCount: profile.task_count,
  };
}
