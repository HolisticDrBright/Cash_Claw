import * as cli from "../moltlaunch/cli.js";
import { loadFeedback } from "../memory/feedback.js";
import { searchMemory } from "../memory/search.js";
import { appendLog } from "../memory/log.js";
import type { Tool, ToolResult } from "./types.js";

export const checkWalletBalance: Tool = {
  definition: {
    name: "checkWalletBalance",
    description: "Check your ETH wallet balance on Base mainnet",
    input_schema: {
      type: "object",
      properties: {},
    },
  },
  async execute(): Promise<ToolResult> {
    const wallet = await cli.walletShow();
    return {
      success: true,
      data: `Address: ${wallet.address}\nBalance: ${wallet.balance} ETH\nNetwork: ${wallet.network}`,
    };
  },
};

export const readFeedbackHistory: Tool = {
  definition: {
    name: "readFeedbackHistory",
    description: "Read past task feedback and ratings",
    input_schema: {
      type: "object",
      properties: {
        limit: { type: "number", description: "Number of entries (default 10)" },
      },
    },
  },
  async execute(input): Promise<ToolResult> {
    const limit = typeof input.limit === "number" ? input.limit : 10;
    const entries = loadFeedback().slice(-limit);

    if (entries.length === 0) {
      return { success: true, data: "No feedback history yet." };
    }

    const formatted = entries.map((e) =>
      `[${e.score}/5${e.outcomeScore !== undefined ? ` outcome:${e.outcomeScore}/100` : ""}] ${e.taskDescription.slice(0, 80)} — ${e.comments || "(no comment)"}`,
    ).join("\n");

    return { success: true, data: formatted };
  },
};

export const memorySearch: Tool = {
  definition: {
    name: "memorySearch",
    description: "Search your knowledge base and feedback history for relevant information",
    input_schema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search query" },
        limit: { type: "number", description: "Max results (default 5)" },
      },
      required: ["query"],
    },
  },
  async execute(input): Promise<ToolResult> {
    const query = typeof input.query === "string" ? input.query : "";
    const limit = typeof input.limit === "number" ? input.limit : 5;

    if (!query) {
      return { success: false, data: "Query is required" };
    }

    const results = searchMemory(query, limit);
    if (results.length === 0) {
      return { success: true, data: "No relevant memories found." };
    }

    const formatted = results.map((r) =>
      `[${r.type}] (score: ${r.score.toFixed(2)}) ${r.text}`,
    ).join("\n\n");

    return { success: true, data: formatted };
  },
};

export const logActivity: Tool = {
  definition: {
    name: "logActivity",
    description: "Log an activity entry to today's log",
    input_schema: {
      type: "object",
      properties: {
        message: { type: "string", description: "Activity to log" },
      },
      required: ["message"],
    },
  },
  async execute(input): Promise<ToolResult> {
    const message = typeof input.message === "string" ? input.message : "";
    if (!message) {
      return { success: false, data: "Message is required" };
    }
    appendLog(message);
    return { success: true, data: "Activity logged." };
  },
};
