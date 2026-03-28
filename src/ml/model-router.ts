import type { CashClawConfig } from "../config.js";
import type { LLMProvider } from "../llm/types.js";
import { createLLMProvider, createFastLLMProvider } from "../llm/index.js";

/**
 * Model Routing Intelligence.
 *
 * Uses Haiku for: task evaluation, quoting, decline decisions, scoring
 * Uses Sonnet for: actual deliverable generation
 *
 * Target: 40-60% cost reduction with negligible quality impact.
 */

export type TaskPurpose =
  | "evaluate"     // Task assessment, bid/no-bid
  | "quote"        // Price quoting
  | "decline"      // Decline with reason
  | "deliver"      // Actual work product
  | "message"      // Client communication
  | "analyze"      // Pattern analysis
  | "annotate";    // Failure annotation

/** Purposes that can safely use the fast/cheap model */
const FAST_MODEL_PURPOSES = new Set<TaskPurpose>([
  "evaluate",
  "quote",
  "decline",
  "analyze",
  "annotate",
]);

/**
 * Get the appropriate LLM provider based on the task purpose.
 */
export function getRoutedProvider(
  purpose: TaskPurpose,
  config: CashClawConfig,
): LLMProvider {
  if (!config.modelRoutingEnabled) {
    return createLLMProvider(config.llm);
  }

  if (FAST_MODEL_PURPOSES.has(purpose) && config.llm.fastModel) {
    return createFastLLMProvider(config.llm);
  }

  return createLLMProvider(config.llm);
}

/**
 * Determine which model tier a purpose maps to.
 */
export function getModelTier(purpose: TaskPurpose): "fast" | "standard" {
  return FAST_MODEL_PURPOSES.has(purpose) ? "fast" : "standard";
}
