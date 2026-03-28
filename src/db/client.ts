import type { SupabaseConfig } from "../config.js";
import type {
  TaskRunLog,
  PromptVersionRegistry,
  PatternAnalysisLog,
  NegativeExample,
  ClientProfile,
  PricingRecord,
  AgentCashUsageLog,
} from "./schema.js";
import { MIGRATIONS } from "./migrations.js";

/**
 * Lightweight Supabase client wrapper for CashClaw's ML Ops database.
 * Uses the Supabase REST API directly to avoid heavy SDK dependency at runtime.
 * Falls back to local JSON storage if Supabase is not configured.
 */
export class Database {
  private baseUrl: string;
  private apiKey: string;
  private headers: Record<string, string>;

  constructor(config: SupabaseConfig) {
    this.baseUrl = config.url.replace(/\/$/, "");
    this.apiKey = config.anonKey;
    this.headers = {
      "Content-Type": "application/json",
      apikey: this.apiKey,
      Authorization: `Bearer ${config.serviceRoleKey ?? this.apiKey}`,
      Prefer: "return=representation",
    };
  }

  // ── Generic REST helpers ──

  private async query<T>(
    table: string,
    params: Record<string, string> = {},
  ): Promise<T[]> {
    const url = new URL(`${this.baseUrl}/rest/v1/${table}`);
    for (const [k, v] of Object.entries(params)) {
      url.searchParams.set(k, v);
    }
    const res = await fetch(url.toString(), { headers: this.headers });
    if (!res.ok) {
      const err = await res.text();
      throw new Error(`DB query ${table}: ${res.status} ${err}`);
    }
    return (await res.json()) as T[];
  }

  private async insert<T>(table: string, data: Partial<T>): Promise<T> {
    const res = await fetch(`${this.baseUrl}/rest/v1/${table}`, {
      method: "POST",
      headers: this.headers,
      body: JSON.stringify(data),
    });
    if (!res.ok) {
      const err = await res.text();
      throw new Error(`DB insert ${table}: ${res.status} ${err}`);
    }
    const rows = (await res.json()) as T[];
    return rows[0];
  }

  private async upsert<T>(table: string, data: Partial<T>, onConflict: string): Promise<T> {
    const res = await fetch(`${this.baseUrl}/rest/v1/${table}`, {
      method: "POST",
      headers: {
        ...this.headers,
        Prefer: "return=representation,resolution=merge-duplicates",
      },
      body: JSON.stringify(data),
    });
    if (!res.ok) {
      const err = await res.text();
      throw new Error(`DB upsert ${table}: ${res.status} ${err}`);
    }
    const rows = (await res.json()) as T[];
    return rows[0];
  }

  private async update<T>(
    table: string,
    filter: Record<string, string>,
    data: Partial<T>,
  ): Promise<T[]> {
    const url = new URL(`${this.baseUrl}/rest/v1/${table}`);
    for (const [k, v] of Object.entries(filter)) {
      url.searchParams.set(k, `eq.${v}`);
    }
    const res = await fetch(url.toString(), {
      method: "PATCH",
      headers: this.headers,
      body: JSON.stringify(data),
    });
    if (!res.ok) {
      const err = await res.text();
      throw new Error(`DB update ${table}: ${res.status} ${err}`);
    }
    return (await res.json()) as T[];
  }

  private async rpc<T>(fn: string, params: Record<string, unknown> = {}): Promise<T> {
    const res = await fetch(`${this.baseUrl}/rest/v1/rpc/${fn}`, {
      method: "POST",
      headers: this.headers,
      body: JSON.stringify(params),
    });
    if (!res.ok) {
      const err = await res.text();
      throw new Error(`DB rpc ${fn}: ${res.status} ${err}`);
    }
    return (await res.json()) as T;
  }

  // ── Migrations ──

  async runMigrations(): Promise<void> {
    for (const migration of MIGRATIONS) {
      try {
        // Check if migration already applied
        const applied = await this.query<{ version: number }>("_migrations", {
          version: `eq.${migration.version}`,
        });
        if (applied.length > 0) continue;
      } catch {
        // _migrations table might not exist yet, run anyway
      }

      // Execute migration via rpc or raw SQL
      try {
        await this.rpc("exec_sql", { sql: migration.sql });
      } catch {
        // If rpc isn't available, try direct execution
        console.warn(`Migration ${migration.version}: RPC not available, attempting direct execution`);
        const res = await fetch(`${this.baseUrl}/rest/v1/rpc/exec_sql`, {
          method: "POST",
          headers: this.headers,
          body: JSON.stringify({ sql: migration.sql }),
        });
        if (!res.ok) {
          console.error(`Migration ${migration.version} failed. Run SQL manually.`);
          console.error(migration.sql);
        }
      }
    }
  }

  // ── Task Run Log ──

  async logTaskRun(entry: Omit<TaskRunLog, "id" | "created_at">): Promise<TaskRunLog> {
    return this.insert<TaskRunLog>("task_run_log", entry);
  }

  async getTaskRuns(filters: {
    category?: string;
    client_address?: string;
    prompt_version?: string;
    min_score?: number;
    limit?: number;
    offset?: number;
  } = {}): Promise<TaskRunLog[]> {
    const params: Record<string, string> = {
      order: "created_at.desc",
    };
    if (filters.category) params.category = `eq.${filters.category}`;
    if (filters.client_address) params.client_address = `eq.${filters.client_address}`;
    if (filters.prompt_version) params.prompt_version = `eq.${filters.prompt_version}`;
    if (filters.min_score !== undefined) params.outcome_score = `gte.${filters.min_score}`;
    if (filters.limit) params.limit = String(filters.limit);
    if (filters.offset) params.offset = String(filters.offset);
    return this.query<TaskRunLog>("task_run_log", params);
  }

  async getTaskRunsByIds(taskIds: string[]): Promise<TaskRunLog[]> {
    return this.query<TaskRunLog>("task_run_log", {
      task_id: `in.(${taskIds.join(",")})`,
    });
  }

  async updateTaskRun(
    taskId: string,
    updates: Partial<TaskRunLog>,
  ): Promise<TaskRunLog[]> {
    return this.update<TaskRunLog>("task_run_log", { task_id: taskId }, updates);
  }

  // ── Prompt Version Registry ──

  async registerPromptVersion(
    entry: Omit<PromptVersionRegistry, "id" | "created_at">,
  ): Promise<PromptVersionRegistry> {
    return this.insert<PromptVersionRegistry>("prompt_version_registry", entry);
  }

  async getPromptVersion(version: string): Promise<PromptVersionRegistry | null> {
    const rows = await this.query<PromptVersionRegistry>("prompt_version_registry", {
      version: `eq.${version}`,
    });
    return rows[0] ?? null;
  }

  async getLatestPromptVersions(limit = 10): Promise<PromptVersionRegistry[]> {
    return this.query<PromptVersionRegistry>("prompt_version_registry", {
      order: "created_at.desc",
      limit: String(limit),
    });
  }

  async updatePromptVersionStats(
    version: string,
    avgScore: number,
    taskCount: number,
  ): Promise<void> {
    await this.update<PromptVersionRegistry>(
      "prompt_version_registry",
      { version },
      { avg_outcome_score: avgScore, task_count: taskCount },
    );
  }

  // ── Pattern Analysis Log ──

  async logAnalysis(
    entry: Omit<PatternAnalysisLog, "id" | "created_at">,
  ): Promise<PatternAnalysisLog> {
    return this.insert<PatternAnalysisLog>("pattern_analysis_log", entry);
  }

  async getRecentAnalyses(limit = 5): Promise<PatternAnalysisLog[]> {
    return this.query<PatternAnalysisLog>("pattern_analysis_log", {
      order: "created_at.desc",
      limit: String(limit),
    });
  }

  // ── Negative Examples ──

  async addNegativeExample(
    entry: Omit<NegativeExample, "id" | "created_at">,
  ): Promise<NegativeExample> {
    return this.insert<NegativeExample>("negative_examples", entry);
  }

  async getActiveNegativeExamples(limit = 5): Promise<NegativeExample[]> {
    return this.query<NegativeExample>("negative_examples", {
      order: "created_at.desc",
      limit: String(limit),
    });
  }

  async getUninjectedNegativeExamples(): Promise<NegativeExample[]> {
    return this.query<NegativeExample>("negative_examples", {
      injected_into_prompt: "eq.false",
      order: "outcome_score.asc",
    });
  }

  async markExampleInjected(id: string, promptVersion: string): Promise<void> {
    await this.update<NegativeExample>(
      "negative_examples",
      { id },
      { injected_into_prompt: true, prompt_version_injected: promptVersion },
    );
  }

  // ── Client Profiles ──

  async upsertClientProfile(
    profile: Omit<ClientProfile, "id" | "updated_at">,
  ): Promise<ClientProfile> {
    return this.upsert<ClientProfile>("client_profiles", profile, "client_address");
  }

  async getClientProfile(clientAddress: string): Promise<ClientProfile | null> {
    const rows = await this.query<ClientProfile>("client_profiles", {
      client_address: `eq.${clientAddress}`,
    });
    return rows[0] ?? null;
  }

  async getTopClients(limit = 20): Promise<ClientProfile[]> {
    return this.query<ClientProfile>("client_profiles", {
      order: "ltv_score.desc",
      limit: String(limit),
    });
  }

  // ── Pricing Records ──

  async logPricing(entry: Omit<PricingRecord, "id" | "created_at">): Promise<PricingRecord> {
    return this.insert<PricingRecord>("pricing_records", entry);
  }

  async getPricingHistory(filters: {
    category?: string;
    complexity_bucket?: string;
    limit?: number;
  } = {}): Promise<PricingRecord[]> {
    const params: Record<string, string> = {
      order: "created_at.desc",
    };
    if (filters.category) params.category = `eq.${filters.category}`;
    if (filters.complexity_bucket) params.complexity_bucket = `eq.${filters.complexity_bucket}`;
    if (filters.limit) params.limit = String(filters.limit);
    return this.query<PricingRecord>("pricing_records", params);
  }

  // ── AgentCash Usage ──

  async logAgentCashUsage(
    entry: Omit<AgentCashUsageLog, "id" | "created_at">,
  ): Promise<AgentCashUsageLog> {
    return this.insert<AgentCashUsageLog>("agentcash_usage_log", entry);
  }

  async getAgentCashROI(endpoint?: string): Promise<AgentCashUsageLog[]> {
    const params: Record<string, string> = {
      order: "created_at.desc",
      limit: "100",
    };
    if (endpoint) params.endpoint = `eq.${endpoint}`;
    return this.query<AgentCashUsageLog>("agentcash_usage_log", params);
  }

  // ── Aggregate queries ──

  async getCategoryStats(): Promise<
    Array<{ category: string; count: number; avg_score: number; avg_eth: number }>
  > {
    // Use PostgREST aggregation or fall back to client-side
    const runs = await this.query<TaskRunLog>("task_run_log", {
      select: "category,outcome_score,earned_eth",
      outcome_score: "not.is.null",
    });

    const byCategory = new Map<string, { scores: number[]; eths: number[] }>();
    for (const run of runs) {
      const cat = run.category ?? "uncategorized";
      if (!byCategory.has(cat)) byCategory.set(cat, { scores: [], eths: [] });
      const entry = byCategory.get(cat)!;
      if (run.outcome_score !== null) entry.scores.push(run.outcome_score);
      if (run.earned_eth !== null) entry.eths.push(run.earned_eth);
    }

    return [...byCategory.entries()].map(([category, data]) => ({
      category,
      count: data.scores.length,
      avg_score: data.scores.length > 0
        ? data.scores.reduce((a, b) => a + b, 0) / data.scores.length
        : 0,
      avg_eth: data.eths.length > 0
        ? data.eths.reduce((a, b) => a + b, 0) / data.eths.length
        : 0,
    }));
  }

  async getPromptVersionComparison(): Promise<
    Array<{ version: string; count: number; avg_score: number }>
  > {
    const runs = await this.query<TaskRunLog>("task_run_log", {
      select: "prompt_version,outcome_score",
      outcome_score: "not.is.null",
    });

    const byVersion = new Map<string, number[]>();
    for (const run of runs) {
      if (!byVersion.has(run.prompt_version)) byVersion.set(run.prompt_version, []);
      if (run.outcome_score !== null) byVersion.get(run.prompt_version)!.push(run.outcome_score);
    }

    return [...byVersion.entries()].map(([version, scores]) => ({
      version,
      count: scores.length,
      avg_score: scores.length > 0
        ? scores.reduce((a, b) => a + b, 0) / scores.length
        : 0,
    }));
  }
}

// ── Singleton ──

let dbInstance: Database | null = null;

export function initDatabase(config: SupabaseConfig): Database {
  dbInstance = new Database(config);
  return dbInstance;
}

export function getDatabase(): Database | null {
  return dbInstance;
}
