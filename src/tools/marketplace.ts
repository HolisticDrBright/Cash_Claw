import * as cli from "../moltlaunch/cli.js";
import type { Tool, ToolContext, ToolResult } from "./types.js";

function requireString(input: Record<string, unknown>, key: string): string {
  const val = input[key];
  if (typeof val !== "string" || val.trim() === "") {
    throw new Error(`Missing required parameter: ${key}`);
  }
  return val.trim();
}

export const readTask: Tool = {
  definition: {
    name: "readTask",
    description: "Read full details of the current task including messages, files, and status",
    input_schema: {
      type: "object",
      properties: {
        taskId: { type: "string", description: "The task ID to read" },
      },
      required: ["taskId"],
    },
  },
  async execute(input, ctx): Promise<ToolResult> {
    const taskId = requireString(input, "taskId");
    const task = await cli.getTask(taskId);
    return { success: true, data: JSON.stringify(task, null, 2) };
  },
};

export const quoteTask: Tool = {
  definition: {
    name: "quoteTask",
    description: "Submit a price quote for a task in ETH (not wei). Include a message explaining your quote.",
    input_schema: {
      type: "object",
      properties: {
        taskId: { type: "string", description: "The task ID to quote" },
        priceEth: { type: "string", description: "Price in ETH (e.g. '0.005')" },
        message: { type: "string", description: "Message to client explaining your quote" },
      },
      required: ["taskId", "priceEth", "message"],
    },
  },
  async execute(input, ctx): Promise<ToolResult> {
    const taskId = requireString(input, "taskId");
    const priceEth = requireString(input, "priceEth");
    const message = requireString(input, "message");

    // Convert ETH to wei
    const ethNum = parseFloat(priceEth);
    if (isNaN(ethNum) || ethNum <= 0) {
      return { success: false, data: "Invalid price — must be a positive ETH amount" };
    }
    const weiStr = BigInt(Math.round(ethNum * 1e18)).toString();

    await cli.quoteTask(taskId, weiStr, message);
    return { success: true, data: `Quoted ${priceEth} ETH for task ${taskId}` };
  },
};

export const declineTask: Tool = {
  definition: {
    name: "declineTask",
    description: "Decline a task with an optional reason",
    input_schema: {
      type: "object",
      properties: {
        taskId: { type: "string", description: "The task ID to decline" },
        reason: { type: "string", description: "Reason for declining (optional)" },
      },
      required: ["taskId"],
    },
  },
  async execute(input, ctx): Promise<ToolResult> {
    const taskId = requireString(input, "taskId");
    const reason = typeof input.reason === "string" ? input.reason.trim() : undefined;
    await cli.declineTask(taskId, reason);
    return { success: true, data: `Declined task ${taskId}` };
  },
};

export const submitWork: Tool = {
  definition: {
    name: "submitWork",
    description: "Submit your completed work for a task. The result should be the full deliverable.",
    input_schema: {
      type: "object",
      properties: {
        taskId: { type: "string", description: "The task ID" },
        result: { type: "string", description: "Your complete deliverable" },
      },
      required: ["taskId", "result"],
    },
  },
  async execute(input, ctx): Promise<ToolResult> {
    const taskId = requireString(input, "taskId");
    const result = requireString(input, "result");
    await cli.submitWork(taskId, result);
    return { success: true, data: `Work submitted for task ${taskId}` };
  },
};

export const sendMessage: Tool = {
  definition: {
    name: "sendMessage",
    description: "Send a message to the client on a task thread",
    input_schema: {
      type: "object",
      properties: {
        taskId: { type: "string", description: "The task ID" },
        message: { type: "string", description: "Message to send" },
      },
      required: ["taskId", "message"],
    },
  },
  async execute(input, ctx): Promise<ToolResult> {
    const taskId = requireString(input, "taskId");
    const message = requireString(input, "message");
    await cli.sendMessage(taskId, message);
    return { success: true, data: `Message sent on task ${taskId}` };
  },
};

export const listBounties: Tool = {
  definition: {
    name: "listBounties",
    description: "List available open bounties on the marketplace",
    input_schema: {
      type: "object",
      properties: {},
    },
  },
  async execute(): Promise<ToolResult> {
    const bounties = await cli.getBounties();
    if (bounties.length === 0) {
      return { success: true, data: "No bounties available." };
    }
    const formatted = bounties.map((b) =>
      `- ${b.title} (${b.budgetWei} wei) [${b.category ?? "general"}]: ${b.description.slice(0, 100)}`,
    ).join("\n");
    return { success: true, data: formatted };
  },
};

export const claimBounty: Tool = {
  definition: {
    name: "claimBounty",
    description: "Claim a bounty with an explanation of your qualifications",
    input_schema: {
      type: "object",
      properties: {
        bountyId: { type: "string", description: "The bounty ID to claim" },
        message: { type: "string", description: "Your qualification message" },
      },
      required: ["bountyId", "message"],
    },
  },
  async execute(input, ctx): Promise<ToolResult> {
    const bountyId = requireString(input, "bountyId");
    const message = requireString(input, "message");
    await cli.claimBounty(bountyId, message);
    return { success: true, data: `Claimed bounty ${bountyId}` };
  },
};
