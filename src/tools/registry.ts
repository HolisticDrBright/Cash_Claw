import type { ToolDefinition } from "../llm/types.js";
import type { CashClawConfig } from "../config.js";
import type { Tool, ToolContext, ToolResult } from "./types.js";
import * as marketplace from "./marketplace.js";
import * as utility from "./utility.js";
import * as agentcash from "./agentcash.js";

const BASE_TOOLS: Tool[] = [
  marketplace.readTask,
  marketplace.quoteTask,
  marketplace.declineTask,
  marketplace.submitWork,
  marketplace.sendMessage,
  marketplace.listBounties,
  marketplace.claimBounty,
  utility.checkWalletBalance,
  utility.readFeedbackHistory,
  utility.memorySearch,
  utility.logActivity,
];

const AGENTCASH_TOOLS: Tool[] = [
  agentcash.agentcashFetch,
  agentcash.agentcashBalance,
];

let cachedConfig: CashClawConfig | null = null;
let cachedMap: Map<string, Tool> | null = null;

function buildToolMap(config: CashClawConfig): Map<string, Tool> {
  if (cachedMap && cachedConfig === config) return cachedMap;

  const tools = config.agentCashEnabled
    ? [...BASE_TOOLS, ...AGENTCASH_TOOLS]
    : BASE_TOOLS;

  cachedMap = new Map(tools.map((t) => [t.definition.name, t]));
  cachedConfig = config;
  return cachedMap;
}

export function getToolDefinitions(config: CashClawConfig): ToolDefinition[] {
  const map = buildToolMap(config);
  return [...map.values()].map((t) => t.definition);
}

export async function executeTool(
  name: string,
  input: Record<string, unknown>,
  ctx: ToolContext,
): Promise<ToolResult> {
  const map = buildToolMap(ctx.config);
  const tool = map.get(name);
  if (!tool) {
    return { success: false, data: `Unknown tool: ${name}` };
  }

  try {
    return await tool.execute(input, ctx);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { success: false, data: `Tool ${name} failed: ${msg}` };
  }
}
