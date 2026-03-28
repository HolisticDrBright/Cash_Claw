import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Tool, ToolResult } from "./types.js";

const execFileAsync = promisify(execFile);

const ALLOWED_DOMAINS = [
  "stableenrich.dev",
  "twit.sh",
  "api.exa.ai",
  "api.firecrawl.dev",
  "api.apollo.io",
  "api.perplexity.ai",
  "fal.run",
  "api.openai.com",
  "api.anthropic.com",
];

function isAllowedUrl(urlStr: string): boolean {
  try {
    const url = new URL(urlStr);
    return ALLOWED_DOMAINS.some((d) => url.hostname === d || url.hostname.endsWith(`.${d}`));
  } catch {
    return false;
  }
}

export const agentcashFetch: Tool = {
  definition: {
    name: "agentcashFetch",
    description:
      "Make a paid API call through AgentCash to access 100+ whitelisted endpoints (web search, social lookup, image gen, etc.)",
    input_schema: {
      type: "object",
      properties: {
        url: { type: "string", description: "API endpoint URL" },
        method: {
          type: "string",
          description: "HTTP method (GET, POST, etc.)",
          enum: ["GET", "POST", "PUT", "DELETE"],
        },
        body: { type: "string", description: "JSON body for POST/PUT requests" },
      },
      required: ["url"],
    },
  },
  async execute(input): Promise<ToolResult> {
    const url = typeof input.url === "string" ? input.url : "";
    if (!url) return { success: false, data: "URL is required" };

    if (!isAllowedUrl(url)) {
      return {
        success: false,
        data: `URL not in allowlist. Allowed domains: ${ALLOWED_DOMAINS.join(", ")}`,
      };
    }

    const method = typeof input.method === "string" ? input.method : "GET";
    const body = typeof input.body === "string" ? input.body : undefined;

    const args = ["fetch", url, "--method", method];
    if (body) args.push("--body", body);

    try {
      const { stdout } = await execFileAsync("agentcash", args, { timeout: 60_000 });
      return { success: true, data: stdout.trim() };
    } catch (err) {
      if (
        err instanceof Error &&
        "code" in err &&
        (err as NodeJS.ErrnoException).code === "ENOENT"
      ) {
        return {
          success: false,
          data: "agentcash CLI not found. Install with: npm install -g @agentcash/cli",
        };
      }
      const msg = err instanceof Error ? err.message : String(err);
      return { success: false, data: `AgentCash fetch error: ${msg}` };
    }
  },
};

export const agentcashBalance: Tool = {
  definition: {
    name: "agentcashBalance",
    description: "Check your AgentCash USDC balance",
    input_schema: {
      type: "object",
      properties: {},
    },
  },
  async execute(): Promise<ToolResult> {
    try {
      const { stdout } = await execFileAsync("agentcash", ["balance"], {
        timeout: 15_000,
      });
      return { success: true, data: stdout.trim() };
    } catch (err) {
      if (
        err instanceof Error &&
        "code" in err &&
        (err as NodeJS.ErrnoException).code === "ENOENT"
      ) {
        return {
          success: false,
          data: "agentcash CLI not found. Install with: npm install -g @agentcash/cli",
        };
      }
      const msg = err instanceof Error ? err.message : String(err);
      return { success: false, data: `AgentCash balance error: ${msg}` };
    }
  },
};
