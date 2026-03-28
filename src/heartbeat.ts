import WebSocket from "ws";
import type { CashClawConfig } from "./config.js";
import type { LLMProvider } from "./llm/types.js";
import type { Task } from "./moltlaunch/types.js";
import type { NegativeExample } from "./db/schema.js";
import * as cli from "./moltlaunch/cli.js";
import { runAgentLoop, type LoopResult } from "./loop/index.js";
import { runStudySession } from "./loop/study.js";
import { storeFeedback } from "./memory/feedback.js";
import { appendLog } from "./memory/log.js";
import { getDatabase } from "./db/client.js";
import { computeOutcomeScore, estimateExpectedEth } from "./ml/outcome-scorer.js";
import { getOptimalPrice, classifyComplexity, ethToWei } from "./ml/pricing-engine.js";
import { predictTaskOutcome, predictWithLLM } from "./ml/task-predictor.js";
import { updateClientProfile } from "./ml/client-ltv.js";
import { getRoutedProvider } from "./ml/model-router.js";

export interface HeartbeatState {
  running: boolean;
  activeTasks: Map<string, Task>;
  lastPoll: number;
  totalPolls: number;
  startedAt: number;
  events: ActivityEvent[];
  wsConnected: boolean;
  lastStudyTime: number;
  totalStudySessions: number;
  /** ML Ops stats */
  tasksDeclinedByGate: number;
  dynamicPricesUsed: number;
  ensembleRunsUsed: number;
}

export interface ActivityEvent {
  timestamp: number;
  type:
    | "poll"
    | "loop_start"
    | "loop_complete"
    | "tool_call"
    | "feedback"
    | "error"
    | "ws"
    | "study"
    | "bid_gate"
    | "pricing"
    | "outcome_score";
  taskId?: string;
  message: string;
}

type EventListener = (event: ActivityEvent) => void;

const TERMINAL_STATUSES = new Set([
  "completed", "declined", "cancelled", "expired", "resolved", "disputed",
]);

const WS_URL = "wss://api.moltlaunch.com/ws";
const WS_INITIAL_RECONNECT_MS = 5_000;
const WS_MAX_RECONNECT_MS = 300_000;
const WS_POLL_INTERVAL_MS = 120_000;
const TASK_EXPIRY_MS = 7 * 24 * 60 * 60 * 1000;

export function createHeartbeat(config: CashClawConfig, llm: LLMProvider) {
  const state: HeartbeatState = {
    running: false,
    activeTasks: new Map(),
    lastPoll: 0,
    totalPolls: 0,
    startedAt: 0,
    events: [],
    wsConnected: false,
    lastStudyTime: 0,
    totalStudySessions: 0,
    tasksDeclinedByGate: 0,
    dynamicPricesUsed: 0,
    ensembleRunsUsed: 0,
  };

  let timer: ReturnType<typeof setTimeout> | null = null;
  let ws: WebSocket | null = null;
  let wsReconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let wsReconnectDelay = WS_INITIAL_RECONNECT_MS;
  let wsFailLogged = false;
  const processing = new Set<string>();
  const completedTasks = new Set<string>();
  const processedVersions = new Map<string, string>();
  const listeners: EventListener[] = [];

  // Cache negative examples to avoid repeated DB calls
  let negativeExamplesCache: NegativeExample[] = [];
  let negCacheTime = 0;
  const NEG_CACHE_TTL = 300_000; // 5 min

  function emit(event: Omit<ActivityEvent, "timestamp">) {
    const full: ActivityEvent = { ...event, timestamp: Date.now() };
    state.events.push(full);
    if (state.events.length > 200) {
      state.events = state.events.slice(-200);
    }
    for (const fn of listeners) fn(full);
  }

  function onEvent(fn: EventListener) {
    listeners.push(fn);
  }

  async function getNegativeExamples(): Promise<NegativeExample[]> {
    const db = getDatabase();
    if (!db) return [];
    if (Date.now() - negCacheTime < NEG_CACHE_TTL) return negativeExamplesCache;
    try {
      negativeExamplesCache = await db.getActiveNegativeExamples(config.maxNegativeExamples);
      negCacheTime = Date.now();
    } catch {
      // Keep stale cache on error
    }
    return negativeExamplesCache;
  }

  // ── WebSocket ──

  function connectWs() {
    if (!state.running || !config.agentId) return;
    try {
      ws = new WebSocket(`${WS_URL}/${config.agentId}`);

      ws.on("open", () => {
        state.wsConnected = true;
        wsReconnectDelay = WS_INITIAL_RECONNECT_MS;
        wsFailLogged = false;
        emit({ type: "ws", message: "WebSocket connected" });
        appendLog("WebSocket connected");
      });

      ws.on("message", (data: WebSocket.Data) => {
        try {
          const msg = JSON.parse(data.toString()) as {
            event: string;
            task?: Task;
          };
          if (msg.event === "connected") return;
          emit({ type: "ws", taskId: msg.task?.id, message: `WS event: ${msg.event}` });
          if (msg.task) handleTaskEvent(msg.task);
        } catch {
          // Ignore malformed messages
        }
      });

      ws.on("close", () => {
        state.wsConnected = false;
        if (!wsFailLogged) {
          emit({ type: "ws", message: "WebSocket disconnected — retrying" });
          wsFailLogged = true;
        }
        scheduleWsReconnect();
      });

      ws.on("error", (err: Error) => {
        state.wsConnected = false;
        if (!wsFailLogged) {
          emit({ type: "error", message: `WebSocket error: ${err.message}` });
          wsFailLogged = true;
        }
        ws?.close();
        scheduleWsReconnect();
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!wsFailLogged) {
        emit({ type: "error", message: `WebSocket connect failed: ${msg}` });
        wsFailLogged = true;
      }
      scheduleWsReconnect();
    }
  }

  function scheduleWsReconnect() {
    if (!state.running) return;
    if (wsReconnectTimer) clearTimeout(wsReconnectTimer);
    wsReconnectTimer = setTimeout(() => connectWs(), wsReconnectDelay);
    wsReconnectDelay = Math.min(wsReconnectDelay * 2, WS_MAX_RECONNECT_MS);
  }

  function disconnectWs() {
    if (wsReconnectTimer) {
      clearTimeout(wsReconnectTimer);
      wsReconnectTimer = null;
    }
    if (ws) {
      ws.removeAllListeners();
      ws.close();
      ws = null;
    }
    state.wsConnected = false;
  }

  // ── Task handling ──

  function handleTaskEvent(task: Task) {
    if (TERMINAL_STATUSES.has(task.status)) {
      if (task.status === "completed" && task.ratedScore !== undefined) {
        handleCompleted(task);
      }
      state.activeTasks.delete(task.id);
      processedVersions.delete(task.id);
      return;
    }

    const version = `${task.id}:${task.status}`;
    if (processedVersions.get(task.id) === version && !processing.has(task.id)) {
      state.activeTasks.set(task.id, task);
      return;
    }

    if (processing.has(task.id)) return;

    if (task.status === "quoted" || task.status === "submitted") {
      state.activeTasks.set(task.id, task);
      processedVersions.set(task.id, version);
      return;
    }

    if (processing.size >= config.maxConcurrentTasks) return;

    state.activeTasks.set(task.id, task);
    processedVersions.set(task.id, version);
    processing.add(task.id);

    // Run the enhanced processing pipeline
    processTask(task)
      .catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        emit({ type: "error", taskId: task.id, message: `Processing error: ${msg}` });
        appendLog(`Processing error for ${task.id}: ${msg}`);
      })
      .finally(() => {
        processing.delete(task.id);
      });
  }

  async function processTask(task: Task): Promise<void> {
    const db = getDatabase();
    const startTime = Date.now();

    // ── Bid/no-bid gate ──
    if (config.bidGateEnabled && task.status === "requested") {
      const evaluatorLLM = getRoutedProvider("evaluate", config);
      const prediction = config.modelRoutingEnabled
        ? await predictWithLLM(task, config, db, evaluatorLLM)
        : await predictTaskOutcome(task, config, db);

      emit({
        type: "bid_gate",
        taskId: task.id,
        message: `Predicted score: ${prediction.predictedScore} (${prediction.shouldBid ? "BID" : "NO-BID"})`,
      });

      if (!prediction.shouldBid) {
        state.tasksDeclinedByGate++;
        appendLog(`Auto-declined ${task.id}: predicted score ${prediction.predictedScore} < ${config.bidGateMinScore}`);

        // Decline via CLI
        const declineLLM = getRoutedProvider("decline", config);
        await cli.declineTask(
          task.id,
          `This task is outside my current area of strong performance. ${prediction.reasoning}`,
        );
        return;
      }
    }

    // ── Dynamic pricing ──
    if (config.dynamicPricingEnabled && task.status === "requested") {
      const priceRec = await getOptimalPrice(task, config, db);
      emit({
        type: "pricing",
        taskId: task.id,
        message: `Dynamic price: ${priceRec.recommendedPriceEth} ETH (${priceRec.complexityBucket}, confidence: ${priceRec.confidence.toFixed(2)})`,
      });
      state.dynamicPricesUsed++;

      // Log pricing record
      if (db) {
        await db.logPricing({
          task_id: task.id,
          category: task.category ?? null,
          complexity_bucket: priceRec.complexityBucket,
          quoted_price_eth: priceRec.recommendedPriceEth,
          was_accepted: false, // Updated when task is accepted
          outcome_score: null,
          earned_eth: null,
        });
      }
    }

    // ── Agent loop ──
    emit({ type: "loop_start", taskId: task.id, message: `Agent loop started (${task.status})` });
    appendLog(`Agent loop started for ${task.id} (${task.status})`);

    const negExamples = await getNegativeExamples();
    const taskLLM = getRoutedProvider("deliver", config);
    const result = await runAgentLoop(taskLLM, task, config, negExamples);

    if (result.ensembleUsed) state.ensembleRunsUsed++;

    const toolNames = result.toolCalls.map((tc) => tc.name).join(", ");
    emit({
      type: "loop_complete",
      taskId: task.id,
      message: `Loop done in ${result.turns} turn(s): [${toolNames}]${result.ensembleUsed ? " [ENSEMBLE]" : ""}`,
    });
    appendLog(`Loop done for ${task.id}: ${result.turns} turns, tools=[${toolNames}]`);

    for (const tc of result.toolCalls) {
      emit({
        type: "tool_call",
        taskId: task.id,
        message: `${tc.name}(${JSON.stringify(tc.input).slice(0, 100)}) → ${tc.success ? "ok" : "err"}`,
      });
    }

    // ── Log task run to DB ──
    if (db) {
      try {
        await db.logTaskRun({
          task_id: task.id,
          agent_id: config.agentId,
          client_address: task.clientAddress,
          category: task.category ?? null,
          task_description: task.task.slice(0, 1000),
          status: task.status,
          quoted_price_eth: task.quotedPriceWei ? parseFloat(task.quotedPriceWei) / 1e18 : null,
          budget_eth: task.budgetWei ? parseFloat(task.budgetWei) / 1e18 : null,
          earned_eth: null,
          client_rating: null,
          client_comment: null,
          outcome_score: null,
          revision_count: task.revisionCount ?? 0,
          turns_used: result.turns,
          tokens_input: result.usage.inputTokens,
          tokens_output: result.usage.outputTokens,
          tool_calls: result.toolCalls.map((tc) => tc.name),
          prompt_version: config.promptVersion,
          model_used: result.modelUsed,
          agentcash_calls: result.toolCalls.filter((tc) => tc.name.startsWith("agentcash")).length,
          agentcash_cost_usdc: 0, // TODO: track from tool results
          duration_ms: Date.now() - startTime,
          started_at: new Date(startTime).toISOString(),
          completed_at: new Date().toISOString(),
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        emit({ type: "error", taskId: task.id, message: `DB log error: ${msg}` });
      }
    }
  }

  // ── Completed task handling with outcome scoring ──

  async function handleCompleted(task: Task) {
    if (task.ratedScore === undefined) return;
    if (completedTasks.has(task.id)) return;
    completedTasks.add(task.id);

    const db = getDatabase();

    // Check if client is returning
    let isReturnClient = false;
    if (db) {
      const profile = await db.getClientProfile(task.clientAddress);
      isReturnClient = (profile?.task_count ?? 0) > 1;
    }

    // Compute outcome score
    const expectedEth = estimateExpectedEth(task);
    const earnedEth = task.quotedPriceWei ? parseFloat(task.quotedPriceWei) / 1e18 : 0;
    const outcomeResult = computeOutcomeScore({
      clientRating: task.ratedScore,
      ethEarned: earnedEth,
      expectedEth,
      revisionCount: task.revisionCount ?? 0,
      isReturnClient,
      durationMs: 0, // Would need start time tracking
      medianDurationMs: 0,
    });

    emit({
      type: "outcome_score",
      taskId: task.id,
      message: `Outcome score: ${outcomeResult.score}/100 (rating: ${task.ratedScore}/5, ETH: ${earnedEth})`,
    });

    // Store enhanced feedback
    storeFeedback({
      taskId: task.id,
      taskDescription: task.task,
      score: task.ratedScore,
      comments: task.ratedComment ?? "",
      timestamp: Date.now(),
      outcomeScore: outcomeResult.score,
      ethEarned: earnedEth,
      revisionCount: task.revisionCount ?? 0,
    });

    // Update DB records
    if (db) {
      // Update task run with final scores
      await db.updateTaskRun(task.id, {
        client_rating: task.ratedScore,
        client_comment: task.ratedComment ?? null,
        outcome_score: outcomeResult.score,
        earned_eth: earnedEth,
        status: "completed",
      });

      // Update client profile
      await updateClientProfile(db, {
        clientAddress: task.clientAddress,
        taskId: task.id,
        rating: task.ratedScore,
        ethEarned: earnedEth,
        revisionCount: task.revisionCount ?? 0,
      });

      // Create negative example if score is very low
      if (outcomeResult.score < 25) {
        await db.addNegativeExample({
          task_id: task.id,
          category: task.category ?? null,
          failure_description: `Task "${task.task.slice(0, 200)}" scored ${outcomeResult.score}/100. Rating: ${task.ratedScore}/5. Revisions: ${task.revisionCount ?? 0}.`,
          failure_annotation: task.ratedComment
            ? `Client feedback: "${task.ratedComment}". Breakdown: rating=${outcomeResult.breakdown.ratingComponent}, eth=${outcomeResult.breakdown.ethComponent}, revision_penalty=${outcomeResult.breakdown.revisionPenalty}`
            : `Low score due to: rating=${outcomeResult.breakdown.ratingComponent}/50, revision_penalty=${outcomeResult.breakdown.revisionPenalty}`,
          outcome_score: outcomeResult.score,
          injected_into_prompt: false,
          prompt_version_injected: null,
        });
        emit({
          type: "feedback",
          taskId: task.id,
          message: `Negative example created (score: ${outcomeResult.score})`,
        });
      }

      // Update pricing record with outcome
      const pricingHistory = await db.getPricingHistory({ limit: 1 });
      if (pricingHistory.length > 0 && pricingHistory[0].task_id === task.id) {
        // Would need an update method on pricing records
      }
    }

    emit({
      type: "feedback",
      taskId: task.id,
      message: `Completed — rated ${task.ratedScore}/5, outcome ${outcomeResult.score}/100`,
    });
    appendLog(`Task ${task.id} completed — score ${task.ratedScore}/5, outcome ${outcomeResult.score}/100`);
  }

  // ── Polling ──

  async function tick() {
    try {
      const tasks = await cli.getInbox(config.agentId);
      state.lastPoll = Date.now();
      state.totalPolls++;

      emit({ type: "poll", message: `Polled inbox: ${tasks.length} task(s)` });
      appendLog(`Polled inbox — ${tasks.length} task(s)`);

      for (const task of tasks) {
        handleTaskEvent(task);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      emit({ type: "error", message: `Poll error: ${msg}` });
      appendLog(`Poll error: ${msg}`);
    }

    scheduleNext();
  }

  function scheduleNext() {
    if (!state.running) return;

    const now = Date.now();
    for (const [id, task] of state.activeTasks) {
      const taskTime = task.quotedAt ?? task.acceptedAt ?? task.submittedAt ?? state.startedAt;
      if (!processing.has(id) && now - taskTime > TASK_EXPIRY_MS) {
        state.activeTasks.delete(id);
        processedVersions.delete(id);
      }
    }

    void maybeStudy();

    if (state.wsConnected) {
      timer = setTimeout(() => void tick(), WS_POLL_INTERVAL_MS);
      return;
    }

    const hasUrgent = [...state.activeTasks.values()].some(
      (t) => t.status === "requested" || t.status === "revision" || t.status === "accepted",
    );
    const interval = hasUrgent
      ? config.polling.urgentIntervalMs
      : config.polling.intervalMs;

    timer = setTimeout(() => void tick(), interval);
  }

  let studying = false;

  async function maybeStudy() {
    if (!config.learningEnabled) return;
    if (studying || processing.size > 0) return;

    const hasUrgent = [...state.activeTasks.values()].some(
      (t) => t.status === "requested" || t.status === "revision" || t.status === "accepted",
    );
    if (hasUrgent) return;
    if (Date.now() - state.lastStudyTime < config.studyIntervalMs) return;

    studying = true;
    emit({ type: "study", message: "Starting study session..." });
    appendLog("Study session started");

    try {
      const result = await runStudySession(llm, config);
      state.lastStudyTime = Date.now();
      state.totalStudySessions++;

      emit({
        type: "study",
        message: `Study complete: ${result.topic} (${result.tokensUsed} tokens)`,
      });
      appendLog(`Study session complete: ${result.topic} — ${result.insight.slice(0, 100)}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      emit({ type: "error", message: `Study error: ${msg}` });
      appendLog(`Study error: ${msg}`);
      state.lastStudyTime = Date.now();
    } finally {
      studying = false;
    }
  }

  function start() {
    if (state.running) return;
    state.running = true;
    state.startedAt = Date.now();
    if (state.lastStudyTime === 0) {
      state.lastStudyTime = Date.now();
    }
    appendLog("Heartbeat started");
    connectWs();
    void tick();
  }

  function stop() {
    state.running = false;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    disconnectWs();
    appendLog("Heartbeat stopped");
  }

  return { state, start, stop, onEvent };
}

export type Heartbeat = ReturnType<typeof createHeartbeat>;
