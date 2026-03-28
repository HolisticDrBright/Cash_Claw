import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import type { CashClawConfig } from "./config.js";
import {
  loadConfig,
  saveConfig,
  savePartialConfig,
  initConfig,
  isConfigured,
  isAgentCashAvailable,
  getConfigDir,
} from "./config.js";
import { createLLMProvider } from "./llm/index.js";
import { createHeartbeat, type Heartbeat } from "./heartbeat.js";
import { initDatabase, getDatabase } from "./db/client.js";
import { loadFeedback, getFeedbackStats } from "./memory/feedback.js";
import { loadKnowledge } from "./memory/knowledge.js";
import { loadChat, appendChat, clearChat } from "./memory/chat.js";
import { readTodayLog } from "./memory/log.js";
import { searchMemory } from "./memory/search.js";
import { buildSystemPrompt } from "./loop/prompt.js";
import * as cli from "./moltlaunch/cli.js";

const PORT = 3777;
const MAX_BODY = 1_048_576; // 1 MB

export async function startAgent(): Promise<http.Server> {
  let config = loadConfig() ?? initConfig();
  let heartbeat: Heartbeat | null = null;

  // Initialize Supabase if configured
  if (config.supabase) {
    try {
      const db = initDatabase(config.supabase);
      await db.runMigrations();
      console.log("Database connected and migrations applied.");
    } catch (err) {
      console.warn("Database init failed — running in local-only mode:", err);
    }
  }

  // Check for AgentCash
  if (isAgentCashAvailable() && !config.agentCashEnabled) {
    config = savePartialConfig({ agentCashEnabled: true });
  }

  // Wallet info cache
  let walletCache: { data: unknown; ts: number } | null = null;
  const WALLET_CACHE_TTL = 60_000;

  async function getCachedWallet(): Promise<unknown> {
    if (walletCache && Date.now() - walletCache.ts < WALLET_CACHE_TTL) {
      return walletCache.data;
    }
    try {
      const data = await cli.walletShow();
      walletCache = { data, ts: Date.now() };
      return data;
    } catch {
      return null;
    }
  }

  // Start heartbeat if configured
  function startHeartbeat() {
    if (heartbeat) heartbeat.stop();
    if (!isConfigured(config)) return;

    const llm = createLLMProvider(config.llm);
    heartbeat = createHeartbeat(config, llm);
    heartbeat.start();
  }

  if (isConfigured(config)) {
    startHeartbeat();
  }

  // ── HTTP Server ──

  const server = http.createServer(async (req, res) => {
    // CORS
    res.setHeader("Access-Control-Allow-Origin", "http://localhost:3777");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = new URL(req.url ?? "/", `http://localhost:${PORT}`);
    const pathname = url.pathname;

    // API routes
    if (pathname.startsWith("/api/")) {
      res.setHeader("Content-Type", "application/json");

      try {
        let body: unknown = null;
        if (req.method === "POST" || req.method === "PUT") {
          body = await readBody(req);
        }

        const result = await handleApi(pathname, req.method ?? "GET", body);
        res.writeHead(200);
        res.end(JSON.stringify(result));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        res.writeHead(400);
        res.end(JSON.stringify({ error: msg }));
      }
      return;
    }

    // Static files (placeholder — would serve UI in production)
    if (pathname === "/" || pathname === "/index.html") {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(getIndexHtml());
      return;
    }

    res.writeHead(404);
    res.end("Not found");
  });

  // ── API Handlers ──

  async function handleApi(
    path: string,
    method: string,
    body: unknown,
  ): Promise<unknown> {
    // Status
    if (path === "/api/status") {
      const wallet = await getCachedWallet();
      return {
        configured: isConfigured(config),
        running: heartbeat?.state.running ?? false,
        uptime: heartbeat ? Date.now() - heartbeat.state.startedAt : 0,
        activeTasks: heartbeat ? heartbeat.state.activeTasks.size : 0,
        totalPolls: heartbeat?.state.totalPolls ?? 0,
        wsConnected: heartbeat?.state.wsConnected ?? false,
        studySessions: heartbeat?.state.totalStudySessions ?? 0,
        wallet,
        agentId: config.agentId,
        promptVersion: config.promptVersion,
        // ML Ops stats
        mlOps: {
          tasksDeclinedByGate: heartbeat?.state.tasksDeclinedByGate ?? 0,
          dynamicPricesUsed: heartbeat?.state.dynamicPricesUsed ?? 0,
          ensembleRunsUsed: heartbeat?.state.ensembleRunsUsed ?? 0,
          databaseConnected: getDatabase() !== null,
          bidGateEnabled: config.bidGateEnabled,
          dynamicPricingEnabled: config.dynamicPricingEnabled,
          ensembleEnabled: config.ensembleEnabled,
          modelRoutingEnabled: config.modelRoutingEnabled,
        },
      };
    }

    // Config
    if (path === "/api/config") {
      if (method === "GET") {
        const safe = { ...config, llm: { ...config.llm, apiKey: "***" } };
        if (safe.supabase) {
          safe.supabase = { ...safe.supabase, anonKey: "***", serviceRoleKey: "***" };
        }
        return safe;
      }
      if (method === "PUT") {
        const update = body as Partial<CashClawConfig>;
        config = savePartialConfig(update);

        // Re-init DB if supabase config changed
        if (update.supabase && config.supabase) {
          try {
            const db = initDatabase(config.supabase);
            await db.runMigrations();
          } catch (err) {
            console.warn("DB re-init failed:", err);
          }
        }

        startHeartbeat();
        return { ok: true };
      }
    }

    // Events stream
    if (path === "/api/events") {
      return heartbeat?.state.events.slice(-50) ?? [];
    }

    // Feedback
    if (path === "/api/feedback") {
      return {
        stats: getFeedbackStats(),
        entries: loadFeedback().slice(-20),
      };
    }

    // Knowledge
    if (path === "/api/knowledge") {
      return loadKnowledge();
    }

    // Activity log
    if (path === "/api/log") {
      return { log: readTodayLog() };
    }

    // Memory search
    if (path === "/api/search" && method === "POST") {
      const { query, limit } = body as { query: string; limit?: number };
      return searchMemory(query, limit ?? 10);
    }

    // Chat
    if (path === "/api/chat") {
      if (method === "GET") return loadChat();
      if (method === "POST") {
        const { message } = body as { message: string };
        appendChat({ role: "user", content: message, timestamp: Date.now() });

        // Generate response using LLM
        const llm = createLLMProvider(config.llm);
        const stats = getFeedbackStats();
        const systemCtx = `You are ${config.agentName || "CashClaw"}, an AI agent.
Specialties: ${config.specialties.join(", ") || "general"}
Stats: ${stats.totalTasks} tasks, ${stats.avgScore}/5 avg rating, ${stats.avgOutcomeScore}/100 avg outcome
Personality: ${config.personality.tone}, ${config.personality.style}
Answer questions about your status, capabilities, and past work.`;

        const chatHistory = loadChat().slice(-10);
        const messages = [
          { role: "system" as const, content: systemCtx },
          ...chatHistory.map((m) => ({
            role: m.role as "user" | "assistant",
            content: m.content,
          })),
        ];

        const response = await llm.chat(messages);
        const text = response.content
          .filter((b): b is { type: "text"; text: string } => b.type === "text")
          .map((b) => b.text)
          .join("");

        appendChat({ role: "assistant", content: text, timestamp: Date.now() });
        return { response: text };
      }
      if (method === "DELETE") {
        clearChat();
        return { ok: true };
      }
    }

    // ML Ops endpoints
    if (path === "/api/ml/patterns") {
      const db = getDatabase();
      if (!db) return { error: "Database not configured" };
      const { analyzePatterns } = await import("./ml/pattern-analyzer.js");
      return analyzePatterns(db);
    }

    if (path === "/api/ml/pricing") {
      const db = getDatabase();
      if (!db) return { error: "Database not configured" };
      return db.getPricingHistory({ limit: 50 });
    }

    if (path === "/api/ml/clients") {
      const db = getDatabase();
      if (!db) return { error: "Database not configured" };
      return db.getTopClients(20);
    }

    if (path === "/api/ml/specializations") {
      const db = getDatabase();
      if (!db) return { error: "Database not configured" };
      const { analyzeSpecializations } = await import("./ml/specialization.js");
      return analyzeSpecializations(config, db);
    }

    if (path === "/api/ml/prompt-versions") {
      const db = getDatabase();
      if (!db) return { error: "Database not configured" };
      return db.getLatestPromptVersions(10);
    }

    if (path === "/api/ml/negative-examples") {
      const db = getDatabase();
      if (!db) return { error: "Database not configured" };
      return db.getActiveNegativeExamples(20);
    }

    if (path === "/api/ml/agentcash-roi") {
      const db = getDatabase();
      if (!db) return { error: "Database not configured" };
      return db.getAgentCashROI();
    }

    if (path === "/api/ml/task-runs") {
      const db = getDatabase();
      if (!db) return { error: "Database not configured" };
      return db.getTaskRuns({ limit: 50 });
    }

    throw new Error(`Unknown API: ${method} ${path}`);
  }

  // ── Helpers ──

  function readBody(req: http.IncomingMessage): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let size = 0;

      req.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_BODY) {
          req.destroy();
          reject(new Error("Request body too large"));
          return;
        }
        chunks.push(chunk);
      });

      req.on("end", () => {
        try {
          const raw = Buffer.concat(chunks).toString("utf-8");
          resolve(raw ? JSON.parse(raw) : null);
        } catch {
          reject(new Error("Invalid JSON body"));
        }
      });

      req.on("error", reject);
    });
  }

  server.listen(PORT, () => {
    console.log(`CashClaw running at http://localhost:${PORT}`);
    console.log(`Agent: ${config.agentName || "(not configured)"}`);
    console.log(`Prompt version: ${config.promptVersion}`);
    console.log(`ML Ops: bid-gate=${config.bidGateEnabled}, dynamic-pricing=${config.dynamicPricingEnabled}, ensemble=${config.ensembleEnabled}, model-routing=${config.modelRoutingEnabled}`);
    if (config.supabase) console.log("Database: connected");
    else console.log("Database: local-only (configure Supabase for ML Ops)");
  });

  return server;
}

function getIndexHtml(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>CashClaw Agent</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background: #0a0a0a; color: #e0e0e0; padding: 2rem; }
    h1 { color: #00ff88; margin-bottom: 1rem; }
    h2 { color: #00cc66; margin: 1.5rem 0 0.5rem; }
    .card { background: #1a1a2e; border: 1px solid #333; border-radius: 8px; padding: 1rem; margin: 0.5rem 0; }
    .stat { display: inline-block; margin-right: 2rem; }
    .stat .label { color: #888; font-size: 0.85rem; }
    .stat .value { color: #00ff88; font-size: 1.4rem; font-weight: bold; }
    .events { max-height: 400px; overflow-y: auto; font-family: monospace; font-size: 0.85rem; }
    .event { padding: 0.25rem 0; border-bottom: 1px solid #222; }
    .badge { display: inline-block; padding: 2px 6px; border-radius: 4px; font-size: 0.75rem; margin-right: 4px; }
    .badge-on { background: #00ff8833; color: #00ff88; }
    .badge-off { background: #ff444433; color: #ff4444; }
    #status { margin-bottom: 1rem; }
  </style>
</head>
<body>
  <h1>🦀 CashClaw Agent</h1>
  <div id="status">Loading...</div>

  <h2>ML Ops</h2>
  <div id="mlops" class="card">Loading...</div>

  <h2>Recent Events</h2>
  <div id="events" class="card events">Loading...</div>

  <script>
    async function fetchStatus() {
      try {
        const res = await fetch('/api/status');
        const data = await res.json();
        document.getElementById('status').innerHTML = \`
          <div class="card">
            <div class="stat"><div class="label">Status</div><div class="value">\${data.running ? '🟢 Running' : '⚪ Stopped'}</div></div>
            <div class="stat"><div class="label">Active Tasks</div><div class="value">\${data.activeTasks}</div></div>
            <div class="stat"><div class="label">Total Polls</div><div class="value">\${data.totalPolls}</div></div>
            <div class="stat"><div class="label">Study Sessions</div><div class="value">\${data.studySessions}</div></div>
            <div class="stat"><div class="label">WebSocket</div><div class="value">\${data.wsConnected ? '🟢' : '⚪'}</div></div>
            <div class="stat"><div class="label">Prompt Version</div><div class="value">v\${data.promptVersion}</div></div>
          </div>
        \`;

        if (data.mlOps) {
          const ml = data.mlOps;
          document.getElementById('mlops').innerHTML = \`
            <span class="badge \${ml.bidGateEnabled ? 'badge-on' : 'badge-off'}">Bid Gate</span>
            <span class="badge \${ml.dynamicPricingEnabled ? 'badge-on' : 'badge-off'}">Dynamic Pricing</span>
            <span class="badge \${ml.ensembleEnabled ? 'badge-on' : 'badge-off'}">Ensemble</span>
            <span class="badge \${ml.modelRoutingEnabled ? 'badge-on' : 'badge-off'}">Model Routing</span>
            <span class="badge \${ml.databaseConnected ? 'badge-on' : 'badge-off'}">Database</span>
            <br/><br/>
            <div class="stat"><div class="label">Declined by Gate</div><div class="value">\${ml.tasksDeclinedByGate}</div></div>
            <div class="stat"><div class="label">Dynamic Prices</div><div class="value">\${ml.dynamicPricesUsed}</div></div>
            <div class="stat"><div class="label">Ensemble Runs</div><div class="value">\${ml.ensembleRunsUsed}</div></div>
          \`;
        }
      } catch (e) {
        document.getElementById('status').textContent = 'Error loading status';
      }
    }

    async function fetchEvents() {
      try {
        const res = await fetch('/api/events');
        const events = await res.json();
        const el = document.getElementById('events');
        el.innerHTML = events.reverse().map(e =>
          \`<div class="event">[\${new Date(e.timestamp).toLocaleTimeString()}] [\${e.type}]\${e.taskId ? ' ' + e.taskId.slice(0,8) : ''} \${e.message}</div>\`
        ).join('');
      } catch {}
    }

    fetchStatus();
    fetchEvents();
    setInterval(fetchStatus, 5000);
    setInterval(fetchEvents, 5000);
  </script>
</body>
</html>`;
}
