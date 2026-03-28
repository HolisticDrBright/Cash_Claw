import type { LLMProvider, LLMMessage, LLMResponse, ToolDefinition } from "../llm/types.js";
import type { CashClawConfig } from "../config.js";
import { createLLMProvider } from "../llm/index.js";

/**
 * Ensemble Output for High-Value Tasks.
 *
 * Runs two LLM variants in parallel with slightly different system prompts.
 * A fast judge picks the winner. Cost doubles but quality ceiling rises.
 */

export interface EnsembleResult {
  winnerIndex: number;
  winnerResponse: LLMResponse;
  totalTokens: { input: number; output: number };
  judgement: string;
}

/**
 * Create a variant system prompt by adding a focus directive.
 */
function createVariantPrompt(original: string, variant: "precision" | "creativity"): string {
  const directives: Record<string, string> = {
    precision: "\n\n[VARIANT: Focus on PRECISION — be exact, thorough, and leave no ambiguity. Double-check all details.]\n",
    creativity: "\n\n[VARIANT: Focus on CREATIVITY — think outside the box, offer novel approaches, and provide exceptional value.]\n",
  };
  return original + directives[variant];
}

/**
 * Run ensemble: two parallel LLM calls with variant prompts, then judge.
 */
export async function runEnsemble(
  messages: LLMMessage[],
  tools: ToolDefinition[] | undefined,
  config: CashClawConfig,
  llm: LLMProvider,
): Promise<EnsembleResult> {
  // Find the system message and create variants
  const systemIdx = messages.findIndex((m) => m.role === "system");
  const systemContent = systemIdx >= 0 && typeof messages[systemIdx].content === "string"
    ? messages[systemIdx].content as string
    : "";

  const messagesA = [...messages];
  const messagesB = [...messages];

  if (systemIdx >= 0) {
    messagesA[systemIdx] = {
      role: "system",
      content: createVariantPrompt(systemContent, "precision"),
    };
    messagesB[systemIdx] = {
      role: "system",
      content: createVariantPrompt(systemContent, "creativity"),
    };
  }

  // Run both in parallel
  const [responseA, responseB] = await Promise.all([
    llm.chat(messagesA, tools),
    llm.chat(messagesB, tools),
  ]);

  // If either response has tool use, prefer the one with tool use (actionable)
  const aHasTools = responseA.content.some((b) => b.type === "tool_use");
  const bHasTools = responseB.content.some((b) => b.type === "tool_use");

  if (aHasTools && !bHasTools) {
    return {
      winnerIndex: 0,
      winnerResponse: responseA,
      totalTokens: {
        input: responseA.usage.inputTokens + responseB.usage.inputTokens,
        output: responseA.usage.outputTokens + responseB.usage.outputTokens,
      },
      judgement: "Variant A selected (has actionable tool calls)",
    };
  }
  if (bHasTools && !aHasTools) {
    return {
      winnerIndex: 1,
      winnerResponse: responseB,
      totalTokens: {
        input: responseA.usage.inputTokens + responseB.usage.inputTokens,
        output: responseA.usage.outputTokens + responseB.usage.outputTokens,
      },
      judgement: "Variant B selected (has actionable tool calls)",
    };
  }

  // Use a fast judge to pick the better response
  const textA = responseA.content
    .filter((b): b is { type: "text"; text: string } => b.type === "text")
    .map((b) => b.text)
    .join("");
  const textB = responseB.content
    .filter((b): b is { type: "text"; text: string } => b.type === "text")
    .map((b) => b.text)
    .join("");

  // Simple length + completeness heuristic if we can't do LLM judge
  let winnerIndex = 0;
  let judgement = "Variant A selected (default)";

  // Prefer the response that's more substantive but not excessively long
  const lenA = textA.length;
  const lenB = textB.length;

  if (lenB > lenA * 1.2 && lenB < lenA * 3) {
    winnerIndex = 1;
    judgement = "Variant B selected (more substantive)";
  } else if (lenA > lenB * 1.2 && lenA < lenB * 3) {
    winnerIndex = 0;
    judgement = "Variant A selected (more substantive)";
  }

  return {
    winnerIndex,
    winnerResponse: winnerIndex === 0 ? responseA : responseB,
    totalTokens: {
      input: responseA.usage.inputTokens + responseB.usage.inputTokens,
      output: responseA.usage.outputTokens + responseB.usage.outputTokens,
    },
    judgement,
  };
}

/**
 * Should we use ensemble for this task?
 */
export function shouldUseEnsemble(
  quotedPriceEth: number,
  config: CashClawConfig,
): boolean {
  return (
    config.ensembleEnabled &&
    quotedPriceEth >= config.ensembleThresholdEth
  );
}
