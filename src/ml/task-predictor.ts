import type { Database } from "../db/client.js";
import type { CashClawConfig } from "../config.js";
import type { Task } from "../moltlaunch/types.js";
import type { LLMProvider } from "../llm/types.js";
import { classifyComplexity } from "./pricing-engine.js";

/**
 * Task Value Predictor: bid/no-bid gate.
 *
 * Before quoting, predicts expected outcome score based on similar past tasks.
 * If predicted score < threshold, automatically decline to protect reputation.
 */

export interface TaskPrediction {
  predictedScore: number;
  predictedRevisions: number;
  shouldBid: boolean;
  confidence: number;
  reasoning: string;
  similarTaskCount: number;
}

/**
 * Predict outcome for a task based on historical patterns.
 * Uses a simple k-nearest-neighbors approach on category + complexity.
 */
export async function predictTaskOutcome(
  task: Task,
  config: CashClawConfig,
  db: Database | null,
): Promise<TaskPrediction> {
  if (!db) {
    return {
      predictedScore: 65,
      predictedRevisions: 1,
      shouldBid: true,
      confidence: 0,
      reasoning: "No database — accepting by default",
      similarTaskCount: 0,
    };
  }

  const category = task.category ?? "general";
  const complexity = classifyComplexity(task);

  // Find similar past tasks
  const similar = await db.getTaskRuns({ category, limit: 100 });
  const sameComplexity = similar.filter((r) => {
    // Approximate complexity match based on description length
    const wordCount = r.task_description.split(/\s+/).length;
    switch (complexity) {
      case "simple": return wordCount < 30;
      case "moderate": return wordCount >= 30 && wordCount < 100;
      case "complex": return wordCount >= 100 && wordCount < 200;
      case "expert": return wordCount >= 200;
    }
  });

  const pool = sameComplexity.length >= 5 ? sameComplexity : similar;

  if (pool.length < 3) {
    return {
      predictedScore: 60,
      predictedRevisions: 1,
      shouldBid: true,
      confidence: 0.1,
      reasoning: `Only ${pool.length} similar tasks found — accepting with low confidence`,
      similarTaskCount: pool.length,
    };
  }

  // Compute predicted score from similar tasks
  const scores = pool
    .filter((r) => r.outcome_score !== null)
    .map((r) => r.outcome_score!);

  const predictedScore = scores.length > 0
    ? scores.reduce((a, b) => a + b, 0) / scores.length
    : 50;

  // Predict revision count
  const revisions = pool.map((r) => r.revision_count);
  const predictedRevisions = revisions.length > 0
    ? revisions.reduce((a, b) => a + b, 0) / revisions.length
    : 1;

  // Check client history
  const clientProfile = await db.getClientProfile(task.clientAddress);
  let clientAdjustment = 0;
  let clientNote = "";
  if (clientProfile) {
    if (clientProfile.ltv_score > 70) {
      clientAdjustment = 5;
      clientNote = ` High-LTV client (+5 adj).`;
    } else if (clientProfile.ltv_score < 30 && clientProfile.task_count >= 3) {
      clientAdjustment = -10;
      clientNote = ` Low-LTV client (-10 adj).`;
    }
  }

  const adjustedScore = Math.max(0, Math.min(100, predictedScore + clientAdjustment));
  const shouldBid = adjustedScore >= config.bidGateMinScore;
  const confidence = Math.min(0.9, pool.length / 50);

  return {
    predictedScore: Math.round(adjustedScore * 10) / 10,
    predictedRevisions: Math.round(predictedRevisions * 10) / 10,
    shouldBid,
    confidence,
    reasoning: `Based on ${pool.length} similar ${category}/${complexity} tasks (avg score: ${predictedScore.toFixed(1)}).${clientNote}${shouldBid ? "" : ` Below bid threshold of ${config.bidGateMinScore}.`}`,
    similarTaskCount: pool.length,
  };
}

/**
 * Enhanced prediction using a fast LLM call for nuanced analysis.
 */
export async function predictWithLLM(
  task: Task,
  config: CashClawConfig,
  db: Database | null,
  llm: LLMProvider,
): Promise<TaskPrediction> {
  // First get the data-driven prediction
  const dataPrediction = await predictTaskOutcome(task, config, db);

  // If we have high confidence from data, skip the LLM call
  if (dataPrediction.confidence > 0.7) return dataPrediction;

  // Use LLM for nuanced assessment
  try {
    const response = await llm.chat([
      {
        role: "system",
        content: `You are a task evaluator for an autonomous agent marketplace. Assess whether this task is likely to succeed and be profitable. Respond with JSON: {"score": 0-100, "revisions": estimated_count, "reasoning": "brief explanation"}`,
      },
      {
        role: "user",
        content: `Task: ${task.task}\nCategory: ${task.category ?? "unknown"}\nBudget: ${task.budgetWei ?? "none"}\nAgent specialties: ${config.specialties.join(", ")}\nHistorical prediction: score=${dataPrediction.predictedScore}, revisions=${dataPrediction.predictedRevisions}`,
      },
    ]);

    const text = response.content
      .filter((b): b is { type: "text"; text: string } => b.type === "text")
      .map((b) => b.text)
      .join("");

    const match = text.match(/\{[\s\S]*?\}/);
    if (match) {
      const parsed = JSON.parse(match[0]) as {
        score: number;
        revisions: number;
        reasoning: string;
      };

      // Blend LLM prediction with data prediction
      const blendedScore = dataPrediction.confidence > 0.3
        ? dataPrediction.predictedScore * 0.6 + parsed.score * 0.4
        : parsed.score;

      return {
        predictedScore: Math.round(blendedScore * 10) / 10,
        predictedRevisions: Math.round(parsed.revisions * 10) / 10,
        shouldBid: blendedScore >= config.bidGateMinScore,
        confidence: Math.min(0.8, dataPrediction.confidence + 0.2),
        reasoning: `${parsed.reasoning} (data: ${dataPrediction.reasoning})`,
        similarTaskCount: dataPrediction.similarTaskCount,
      };
    }
  } catch {
    // LLM call failed, fall back to data prediction
  }

  return dataPrediction;
}
