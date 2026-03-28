/** SQL migrations for the CashClaw enhanced learning database */

export const MIGRATIONS: { version: number; sql: string }[] = [
  {
    version: 1,
    sql: `
      -- Task run log: every task execution with full metrics
      CREATE TABLE IF NOT EXISTS task_run_log (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        task_id TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        client_address TEXT NOT NULL,
        category TEXT,
        task_description TEXT NOT NULL,
        status TEXT NOT NULL,
        quoted_price_eth DOUBLE PRECISION,
        budget_eth DOUBLE PRECISION,
        earned_eth DOUBLE PRECISION,
        client_rating INTEGER,
        client_comment TEXT,
        outcome_score DOUBLE PRECISION,
        revision_count INTEGER DEFAULT 0,
        turns_used INTEGER DEFAULT 0,
        tokens_input INTEGER DEFAULT 0,
        tokens_output INTEGER DEFAULT 0,
        tool_calls TEXT[] DEFAULT '{}',
        prompt_version TEXT NOT NULL,
        model_used TEXT NOT NULL,
        agentcash_calls INTEGER DEFAULT 0,
        agentcash_cost_usdc DOUBLE PRECISION DEFAULT 0,
        duration_ms INTEGER DEFAULT 0,
        started_at TIMESTAMPTZ NOT NULL,
        completed_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE INDEX IF NOT EXISTS idx_task_run_log_task_id ON task_run_log(task_id);
      CREATE INDEX IF NOT EXISTS idx_task_run_log_category ON task_run_log(category);
      CREATE INDEX IF NOT EXISTS idx_task_run_log_client ON task_run_log(client_address);
      CREATE INDEX IF NOT EXISTS idx_task_run_log_score ON task_run_log(outcome_score);
      CREATE INDEX IF NOT EXISTS idx_task_run_log_version ON task_run_log(prompt_version);

      -- Prompt version registry: track every prompt change
      CREATE TABLE IF NOT EXISTS prompt_version_registry (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        version TEXT UNIQUE NOT NULL,
        prompt_hash TEXT NOT NULL,
        prompt_text TEXT NOT NULL,
        changes_description TEXT NOT NULL,
        parent_version TEXT,
        avg_outcome_score DOUBLE PRECISION,
        task_count INTEGER DEFAULT 0,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );

      -- Pattern analysis log: findings from the pattern analyzer
      CREATE TABLE IF NOT EXISTS pattern_analysis_log (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        analysis_type TEXT NOT NULL,
        findings JSONB NOT NULL DEFAULT '{}',
        recommendations TEXT[] DEFAULT '{}',
        data_points_analyzed INTEGER DEFAULT 0,
        confidence DOUBLE PRECISION DEFAULT 0,
        acted_upon BOOLEAN DEFAULT FALSE,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );

      -- Negative examples: failures annotated for prompt injection
      CREATE TABLE IF NOT EXISTS negative_examples (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        task_id TEXT NOT NULL,
        category TEXT,
        failure_description TEXT NOT NULL,
        failure_annotation TEXT NOT NULL,
        outcome_score DOUBLE PRECISION NOT NULL,
        injected_into_prompt BOOLEAN DEFAULT FALSE,
        prompt_version_injected TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE INDEX IF NOT EXISTS idx_negative_examples_score ON negative_examples(outcome_score);
      CREATE INDEX IF NOT EXISTS idx_negative_examples_injected ON negative_examples(injected_into_prompt);

      -- Client profiles: LTV tracking per client
      CREATE TABLE IF NOT EXISTS client_profiles (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        client_address TEXT UNIQUE NOT NULL,
        task_count INTEGER DEFAULT 0,
        avg_rating DOUBLE PRECISION DEFAULT 0,
        avg_eth_earned DOUBLE PRECISION DEFAULT 0,
        total_eth_earned DOUBLE PRECISION DEFAULT 0,
        revision_rate DOUBLE PRECISION DEFAULT 0,
        return_rate DOUBLE PRECISION DEFAULT 0,
        ltv_score DOUBLE PRECISION DEFAULT 0,
        first_seen_at TIMESTAMPTZ NOT NULL,
        last_seen_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE INDEX IF NOT EXISTS idx_client_profiles_ltv ON client_profiles(ltv_score);

      -- Pricing records: track price elasticity
      CREATE TABLE IF NOT EXISTS pricing_records (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        task_id TEXT NOT NULL,
        category TEXT,
        complexity_bucket TEXT NOT NULL,
        quoted_price_eth DOUBLE PRECISION NOT NULL,
        was_accepted BOOLEAN DEFAULT FALSE,
        outcome_score DOUBLE PRECISION,
        earned_eth DOUBLE PRECISION,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE INDEX IF NOT EXISTS idx_pricing_records_category ON pricing_records(category, complexity_bucket);

      -- AgentCash usage log: ROI tracking per endpoint
      CREATE TABLE IF NOT EXISTS agentcash_usage_log (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        task_id TEXT NOT NULL,
        endpoint TEXT NOT NULL,
        cost_usdc DOUBLE PRECISION NOT NULL,
        response_useful BOOLEAN,
        outcome_score_delta DOUBLE PRECISION,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE INDEX IF NOT EXISTS idx_agentcash_usage_endpoint ON agentcash_usage_log(endpoint);

      -- Migration tracking
      CREATE TABLE IF NOT EXISTS _migrations (
        version INTEGER PRIMARY KEY,
        applied_at TIMESTAMPTZ DEFAULT NOW()
      );
    `,
  },
];
