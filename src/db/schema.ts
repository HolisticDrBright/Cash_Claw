/** Database schema types for the enhanced CashClaw learning system */

export interface TaskRunLog {
  id?: string;
  task_id: string;
  agent_id: string;
  client_address: string;
  category: string | null;
  task_description: string;
  status: string;
  quoted_price_eth: number | null;
  budget_eth: number | null;
  earned_eth: number | null;
  client_rating: number | null;
  client_comment: string | null;
  outcome_score: number | null;
  revision_count: number;
  turns_used: number;
  tokens_input: number;
  tokens_output: number;
  tool_calls: string[];
  prompt_version: string;
  model_used: string;
  agentcash_calls: number;
  agentcash_cost_usdc: number;
  duration_ms: number;
  started_at: string;
  completed_at: string | null;
  created_at?: string;
}

export interface PromptVersionRegistry {
  id?: string;
  version: string;
  prompt_hash: string;
  prompt_text: string;
  changes_description: string;
  parent_version: string | null;
  avg_outcome_score: number | null;
  task_count: number;
  created_at?: string;
}

export interface PatternAnalysisLog {
  id?: string;
  analysis_type: string;
  findings: Record<string, unknown>;
  recommendations: string[];
  data_points_analyzed: number;
  confidence: number;
  acted_upon: boolean;
  created_at?: string;
}

export interface NegativeExample {
  id?: string;
  task_id: string;
  category: string | null;
  failure_description: string;
  failure_annotation: string;
  outcome_score: number;
  injected_into_prompt: boolean;
  prompt_version_injected: string | null;
  created_at?: string;
}

export interface ClientProfile {
  id?: string;
  client_address: string;
  task_count: number;
  avg_rating: number;
  avg_eth_earned: number;
  total_eth_earned: number;
  revision_rate: number;
  return_rate: number;
  ltv_score: number;
  first_seen_at: string;
  last_seen_at: string;
  updated_at?: string;
}

export interface PricingRecord {
  id?: string;
  task_id: string;
  category: string | null;
  complexity_bucket: string;
  quoted_price_eth: number;
  was_accepted: boolean;
  outcome_score: number | null;
  earned_eth: number | null;
  created_at?: string;
}

export interface AgentCashUsageLog {
  id?: string;
  task_id: string;
  endpoint: string;
  cost_usdc: number;
  response_useful: boolean | null;
  outcome_score_delta: number | null;
  created_at?: string;
}
