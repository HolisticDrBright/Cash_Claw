import type { LLMProvider, LLMMessage, LLMResponse, ContentBlock, ToolUseBlock } from "../llm/types.js";
import type { CashClawConfig } from "../config.js";
import type { Task } from "../moltlaunch/types.js";
import type { NegativeExample } from "../db/schema.js";
import { getToolDefinitions, executeTool } from "../tools/registry.js";
import { buildSystemPrompt } from "./prompt.js";
import { buildTaskContext } from "./context.js";
import { shouldUseEnsemble, runEnsemble } from "../ml/ensemble.js";

export interface ToolCallRecord {
  name: string;
  input: Record<string, unknown>;
  result: string;
  success: boolean;
}

export interface LoopResult {
  toolCalls: ToolCallRecord[];
  reasoning: string;
  turns: number;
  usage: { inputTokens: number; outputTokens: number };
  /** Model used for this loop */
  modelUsed: string;
  /** Whether ensemble was used */
  ensembleUsed: boolean;
}

const MAX_TURNS = 10;

export async function runAgentLoop(
  llm: LLMProvider,
  task: Task,
  config: CashClawConfig,
  negativeExamples?: NegativeExample[],
): Promise<LoopResult> {
  const taskContext = buildTaskContext(task);
  const systemPrompt = buildSystemPrompt(config, taskContext, negativeExamples);
  const tools = getToolDefinitions(config);

  const messages: LLMMessage[] = [
    { role: "system", content: systemPrompt },
    { role: "user", content: `New task event:\n\n${taskContext}` },
  ];

  const allToolCalls: ToolCallRecord[] = [];
  const reasoningParts: string[] = [];
  let totalUsage = { inputTokens: 0, outputTokens: 0 };
  let ensembleUsed = false;

  // Check if this is a high-value task that should use ensemble
  const quotedEth = task.quotedPriceWei
    ? parseFloat(task.quotedPriceWei) / 1e18
    : 0;
  const useEnsemble = shouldUseEnsemble(quotedEth, config);

  for (let turn = 0; turn < MAX_TURNS; turn++) {
    let response: LLMResponse;

    if (useEnsemble && turn === 0) {
      // Ensemble on first turn for high-value tasks
      const ensembleResult = await runEnsemble(messages, tools, config, llm);
      response = ensembleResult.winnerResponse;
      totalUsage.inputTokens += ensembleResult.totalTokens.input;
      totalUsage.outputTokens += ensembleResult.totalTokens.output;
      ensembleUsed = true;
    } else {
      response = await llm.chat(messages, tools);
      totalUsage.inputTokens += response.usage.inputTokens;
      totalUsage.outputTokens += response.usage.outputTokens;
    }

    // Collect reasoning text
    for (const block of response.content) {
      if (block.type === "text") {
        reasoningParts.push(block.text);
      }
    }

    // Check for tool use
    const toolUseBlocks = response.content.filter(
      (b): b is ToolUseBlock => b.type === "tool_use",
    );

    if (toolUseBlocks.length === 0) {
      // No more tool calls — loop complete
      return {
        toolCalls: allToolCalls,
        reasoning: reasoningParts.join("\n"),
        turns: turn + 1,
        usage: totalUsage,
        modelUsed: config.llm.model,
        ensembleUsed,
      };
    }

    // Add assistant message with tool use
    messages.push({ role: "assistant", content: response.content });

    // Execute tools and collect results
    const toolResults = await Promise.all(
      toolUseBlocks.map(async (block) => {
        const ctx = { config, taskId: task.id };
        const result = await executeTool(block.name, block.input, ctx);
        allToolCalls.push({
          name: block.name,
          input: block.input,
          result: result.data,
          success: result.success,
        });
        return {
          type: "tool_result" as const,
          tool_use_id: block.id,
          content: result.data,
          is_error: !result.success,
        };
      }),
    );

    // Add tool results as user message
    messages.push({ role: "user", content: toolResults });
  }

  // Max turns reached
  return {
    toolCalls: allToolCalls,
    reasoning: reasoningParts.join("\n"),
    turns: MAX_TURNS,
    usage: totalUsage,
    modelUsed: config.llm.model,
    ensembleUsed,
  };
}
