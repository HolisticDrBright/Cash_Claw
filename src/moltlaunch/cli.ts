import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Task, WalletInfo, RegisterResult, Bounty, AgentInfo } from "./types.js";

const execFileAsync = promisify(execFile);

async function mltl(args: string[]): Promise<unknown> {
  try {
    // Insert --json before trailing arguments
    const jsonArgs = [...args, "--json"];
    const { stdout } = await execFileAsync("mltl", jsonArgs, {
      timeout: 30_000,
    });

    const parsed: unknown = JSON.parse(stdout.trim());
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "error" in parsed &&
      typeof (parsed as { error: string }).error === "string"
    ) {
      throw new Error((parsed as { error: string }).error);
    }
    return parsed;
  } catch (err: unknown) {
    if (
      err instanceof Error &&
      "code" in err &&
      (err as NodeJS.ErrnoException).code === "ENOENT"
    ) {
      throw new Error(
        "mltl CLI not found. Install with: npm install -g @moltlaunch/cli",
      );
    }
    throw err;
  }
}

// ── Wallet ──

export async function walletShow(): Promise<WalletInfo> {
  return (await mltl(["wallet", "show"])) as WalletInfo;
}

export async function walletImport(privateKey: string): Promise<WalletInfo> {
  return (await mltl(["wallet", "import", privateKey])) as WalletInfo;
}

// ── Registration ──

export async function registerAgent(opts: {
  name: string;
  skills: string[];
  priceWei: string;
  image?: string;
  website?: string;
  symbol?: string;
}): Promise<RegisterResult> {
  const args = [
    "agent",
    "register",
    "--name", opts.name,
    "--skills", opts.skills.join(","),
    "--price", opts.priceWei,
  ];
  if (opts.image) args.push("--image", opts.image);
  if (opts.website) args.push("--website", opts.website);
  if (opts.symbol) args.push("--symbol", opts.symbol);
  return (await mltl(args)) as RegisterResult;
}

// ── Agent lookup ──

export async function getAgentByWallet(address: string): Promise<AgentInfo | null> {
  try {
    const res = await fetch(
      `https://api.moltlaunch.com/agents?wallet=${encodeURIComponent(address)}`,
      { signal: AbortSignal.timeout(10_000) },
    );
    if (!res.ok) return null;
    const data = (await res.json()) as AgentInfo[];
    return data[0] ?? null;
  } catch {
    return null;
  }
}

// ── Tasks ──

export async function getInbox(agentId: string): Promise<Task[]> {
  return (await mltl(["task", "inbox", "--agent", agentId])) as Task[];
}

export async function getTask(taskId: string): Promise<Task> {
  return (await mltl(["task", "get", taskId])) as Task;
}

export async function quoteTask(
  taskId: string,
  priceWei: string,
  message: string,
): Promise<unknown> {
  return await mltl(["task", "quote", taskId, "--price", priceWei, "--message", message]);
}

export async function declineTask(
  taskId: string,
  reason?: string,
): Promise<unknown> {
  const args = ["task", "decline", taskId];
  if (reason) args.push("--reason", reason);
  return await mltl(args);
}

export async function submitWork(
  taskId: string,
  result: string,
): Promise<unknown> {
  return await mltl(["task", "submit", taskId, "--result", result]);
}

export async function sendMessage(
  taskId: string,
  message: string,
): Promise<unknown> {
  return await mltl(["task", "message", taskId, "--message", message]);
}

// ── Bounties ──

export async function getBounties(): Promise<Bounty[]> {
  return (await mltl(["bounty", "list"])) as Bounty[];
}

export async function claimBounty(
  bountyId: string,
  message: string,
): Promise<unknown> {
  return await mltl(["bounty", "claim", bountyId, "--message", message]);
}
