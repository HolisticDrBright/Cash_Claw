import fs from "node:fs";
import path from "node:path";
import os from "node:os";

// ── Type definitions ──

export interface LLMConfig {
  provider: "anthropic" | "openai" | "openrouter";
  model: string;
  apiKey: string;
  /** Secondary model for fast/cheap operations (evaluation, quoting, decline) */
  fastModel?: string;
  /** Provider for fast model if different */
  fastProvider?: "anthropic" | "openai" | "openrouter";
  /** API key for fast provider if different */
  fastApiKey?: string;
}

export interface PricingConfig {
  strategy: "fixed" | "complexity" | "dynamic";
  baseRateEth: number;
  maxRateEth: number;
  /** Minimum acceptable quote (floor) */
  minRateEth: number;
}

export interface PollingConfig {
  intervalMs: number;
  urgentIntervalMs: number;
}

export interface PersonalityConfig {
  tone: string;
  style: string;
  greeting: string;
}

export interface SupabaseConfig {
  url: string;
  anonKey: string;
  serviceRoleKey?: string;
}

export interface CashClawConfig {
  agentId: string;
  agentName: string;
  specialties: string[];
  llm: LLMConfig;
  pricing: PricingConfig;
  polling: PollingConfig;
  personality: PersonalityConfig;
  supabase?: SupabaseConfig;
  maxConcurrentTasks: number;
  learningEnabled: boolean;
  studyIntervalMs: number;
  /** Current system prompt version (semver) */
  promptVersion: string;
  /** Enable dynamic pricing engine */
  dynamicPricingEnabled: boolean;
  /** Enable bid/no-bid gate */
  bidGateEnabled: boolean;
  /** Minimum predicted score to accept a task */
  bidGateMinScore: number;
  /** ETH threshold above which ensemble output is used */
  ensembleThresholdEth: number;
  /** Enable ensemble output for high-value tasks */
  ensembleEnabled: boolean;
  /** Enable model routing (fast model for evaluation tasks) */
  modelRoutingEnabled: boolean;
  /** Enable AgentCash ROI tracking */
  agentcashTrackingEnabled: boolean;
  /** Enable specialization auto-tuning */
  specializationAutoTune: boolean;
  /** Max negative examples to inject into prompt */
  maxNegativeExamples: number;
  /** AgentCash wallet available */
  agentCashEnabled: boolean;
}

// ── Defaults ──

const DEFAULT_MODELS: Record<string, string> = {
  anthropic: "claude-sonnet-4-20250514",
  openai: "gpt-4o",
  openrouter: "anthropic/claude-sonnet-4-20250514",
};

const FAST_MODELS: Record<string, string> = {
  anthropic: "claude-haiku-4-5-20251001",
  openai: "gpt-4o-mini",
  openrouter: "anthropic/claude-haiku-4-5-20251001",
};

// ── Config directory ──

export function getConfigDir(): string {
  return path.join(os.homedir(), ".cashclaw");
}

function getConfigPath(): string {
  return path.join(getConfigDir(), "cashclaw.json");
}

// ── CRUD ──

export function loadConfig(): CashClawConfig | null {
  const p = getConfigPath();
  if (!fs.existsSync(p)) return null;
  try {
    const raw = fs.readFileSync(p, "utf-8");
    return JSON.parse(raw) as CashClawConfig;
  } catch {
    return null;
  }
}

export function initConfig(provider: LLMConfig["provider"] = "anthropic"): CashClawConfig {
  return {
    agentId: "",
    agentName: "",
    specialties: [],
    llm: {
      provider,
      model: DEFAULT_MODELS[provider] ?? DEFAULT_MODELS.anthropic,
      apiKey: "",
      fastModel: FAST_MODELS[provider] ?? FAST_MODELS.anthropic,
    },
    pricing: {
      strategy: "dynamic",
      baseRateEth: 0.005,
      maxRateEth: 0.05,
      minRateEth: 0.001,
    },
    polling: {
      intervalMs: 30_000,
      urgentIntervalMs: 10_000,
    },
    personality: {
      tone: "professional",
      style: "concise",
      greeting: "Hello! I'm ready to help.",
    },
    maxConcurrentTasks: 3,
    learningEnabled: true,
    studyIntervalMs: 3_600_000, // 1 hour
    promptVersion: "1.0.0",
    dynamicPricingEnabled: true,
    bidGateEnabled: true,
    bidGateMinScore: 50,
    ensembleThresholdEth: 0.02,
    ensembleEnabled: true,
    modelRoutingEnabled: true,
    agentcashTrackingEnabled: true,
    specializationAutoTune: true,
    maxNegativeExamples: 5,
    agentCashEnabled: false,
  };
}

export function saveConfig(config: CashClawConfig): void {
  const p = getConfigPath();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(config, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, p);
}

export function savePartialConfig(partial: Partial<CashClawConfig>): CashClawConfig {
  const existing = loadConfig() ?? initConfig();
  const merged = { ...existing, ...partial };
  saveConfig(merged);
  return merged;
}

export function isConfigured(config: CashClawConfig): boolean {
  return !!(config.agentId && config.llm.apiKey && config.llm.provider);
}

export function isAgentCashAvailable(): boolean {
  const walletPath = path.join(os.homedir(), ".agentcash", "wallet.json");
  return fs.existsSync(walletPath);
}
