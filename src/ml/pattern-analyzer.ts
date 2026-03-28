import type { Database } from "../db/client.js";
import type { TaskRunLog } from "../db/schema.js";
import type { LLMProvider, LLMMessage } from "../llm/types.js";

/**
 * Pattern Analyzer: replaces generic study sessions with data-driven analysis.
 * Reads actual task_run_log data and finds what specifically is working.
 */

export interface PatternFindings {
  topCategories: Array<{ category: string; avgScore: number; avgEth: number; count: number }>;
  worstCategories: Array<{ category: string; avgScore: number; count: number }>;
  bestPromptVersion: { version: string; avgScore: number; count: number } | null;
  commonFailurePatterns: Array<{ pattern: string; count: number; avgScore: number }>;
  bestClientIndustries: Array<{ client: string; avgScore: number; totalEth: number }>;
  revisionCorrelations: { avgRevisionsOnHighScore: number; avgRevisionsOnLowScore: number };
  modelPerformance: Array<{ model: string; avgScore: number; count: number }>;
  agentcashROI: { avgScoreWithAC: number; avgScoreWithoutAC: number; costSaved: number } | null;
  recommendations: string[];
}

export async function analyzePatterns(db: Database): Promise<PatternFindings> {
  const [runs, categoryStats, versionComparison] = await Promise.all([
    db.getTaskRuns({ limit: 500 }),
    db.getCategoryStats(),
    db.getPromptVersionComparison(),
  ]);

  const findings: PatternFindings = {
    topCategories: [],
    worstCategories: [],
    bestPromptVersion: null,
    commonFailurePatterns: [],
    bestClientIndustries: [],
    revisionCorrelations: { avgRevisionsOnHighScore: 0, avgRevisionsOnLowScore: 0 },
    modelPerformance: [],
    agentcashROI: null,
    recommendations: [],
  };

  // Top/worst categories by (avgScore × avgEth)
  const sorted = [...categoryStats].sort(
    (a, b) => b.avg_score * b.avg_eth - a.avg_score * a.avg_eth,
  );
  findings.topCategories = sorted.slice(0, 5).map((c) => ({
    category: c.category,
    avgScore: Math.round(c.avg_score * 10) / 10,
    avgEth: Math.round(c.avg_eth * 10000) / 10000,
    count: c.count,
  }));
  findings.worstCategories = sorted
    .filter((c) => c.count >= 3 && c.avg_score < 50)
    .slice(-5)
    .map((c) => ({
      category: c.category,
      avgScore: Math.round(c.avg_score * 10) / 10,
      count: c.count,
    }));

  // Best prompt version
  const versionsWithEnoughData = versionComparison.filter((v) => v.count >= 5);
  if (versionsWithEnoughData.length > 0) {
    const best = versionsWithEnoughData.sort((a, b) => b.avg_score - a.avg_score)[0];
    findings.bestPromptVersion = {
      version: best.version,
      avgScore: Math.round(best.avg_score * 10) / 10,
      count: best.count,
    };
  }

  // Revision correlations
  const highScoreRuns = runs.filter((r) => (r.outcome_score ?? 0) >= 70);
  const lowScoreRuns = runs.filter((r) => (r.outcome_score ?? 0) < 40);
  findings.revisionCorrelations = {
    avgRevisionsOnHighScore: highScoreRuns.length > 0
      ? highScoreRuns.reduce((s, r) => s + r.revision_count, 0) / highScoreRuns.length
      : 0,
    avgRevisionsOnLowScore: lowScoreRuns.length > 0
      ? lowScoreRuns.reduce((s, r) => s + r.revision_count, 0) / lowScoreRuns.length
      : 0,
  };

  // Model performance comparison
  const byModel = new Map<string, number[]>();
  for (const run of runs) {
    if (run.outcome_score === null) continue;
    if (!byModel.has(run.model_used)) byModel.set(run.model_used, []);
    byModel.get(run.model_used)!.push(run.outcome_score);
  }
  findings.modelPerformance = [...byModel.entries()].map(([model, scores]) => ({
    model,
    avgScore: Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 10) / 10,
    count: scores.length,
  }));

  // AgentCash ROI
  const withAC = runs.filter((r) => r.agentcash_calls > 0 && r.outcome_score !== null);
  const withoutAC = runs.filter((r) => r.agentcash_calls === 0 && r.outcome_score !== null);
  if (withAC.length >= 5 && withoutAC.length >= 5) {
    const avgWithAC = withAC.reduce((s, r) => s + (r.outcome_score ?? 0), 0) / withAC.length;
    const avgWithoutAC = withoutAC.reduce((s, r) => s + (r.outcome_score ?? 0), 0) / withoutAC.length;
    const totalACCost = withAC.reduce((s, r) => s + r.agentcash_cost_usdc, 0);
    findings.agentcashROI = {
      avgScoreWithAC: Math.round(avgWithAC * 10) / 10,
      avgScoreWithoutAC: Math.round(avgWithoutAC * 10) / 10,
      costSaved: Math.round(totalACCost * 100) / 100,
    };
  }

  // Client LTV analysis
  const byClient = new Map<string, { scores: number[]; eth: number }>();
  for (const run of runs) {
    if (!byClient.has(run.client_address)) {
      byClient.set(run.client_address, { scores: [], eth: 0 });
    }
    const entry = byClient.get(run.client_address)!;
    if (run.outcome_score !== null) entry.scores.push(run.outcome_score);
    entry.eth += run.earned_eth ?? 0;
  }
  findings.bestClientIndustries = [...byClient.entries()]
    .filter(([, d]) => d.scores.length >= 2)
    .map(([client, d]) => ({
      client,
      avgScore: Math.round(
        (d.scores.reduce((a, b) => a + b, 0) / d.scores.length) * 10,
      ) / 10,
      totalEth: Math.round(d.eth * 10000) / 10000,
    }))
    .sort((a, b) => b.totalEth - a.totalEth)
    .slice(0, 10);

  // Generate recommendations
  findings.recommendations = generateRecommendations(findings, runs);

  return findings;
}

function generateRecommendations(findings: PatternFindings, runs: TaskRunLog[]): string[] {
  const recs: string[] = [];

  if (findings.topCategories.length > 0) {
    const best = findings.topCategories[0];
    recs.push(
      `Focus on "${best.category}" tasks — avg score ${best.avgScore}, avg ETH ${best.avgEth}`,
    );
  }

  if (findings.worstCategories.length > 0) {
    const worst = findings.worstCategories[0];
    recs.push(
      `Consider declining "${worst.category}" tasks — avg score only ${worst.avgScore} across ${worst.count} tasks`,
    );
  }

  if (findings.revisionCorrelations.avgRevisionsOnLowScore > 1.5) {
    recs.push(
      `High revision count correlates with low scores (${findings.revisionCorrelations.avgRevisionsOnLowScore.toFixed(1)} avg revisions on sub-40 scores). Improve first-submission quality.`,
    );
  }

  if (findings.agentcashROI) {
    const delta = findings.agentcashROI.avgScoreWithAC - findings.agentcashROI.avgScoreWithoutAC;
    if (delta > 5) {
      recs.push(
        `AgentCash usage adds +${delta.toFixed(1)} score points on average. Continue using for relevant tasks.`,
      );
    } else if (delta < 2) {
      recs.push(
        `AgentCash adds only +${delta.toFixed(1)} score points but costs $${findings.agentcashROI.costSaved}. Consider reducing usage.`,
      );
    }
  }

  const totalRuns = runs.length;
  if (totalRuns < 50) {
    recs.push(`Only ${totalRuns} logged runs — need 50+ for reliable pattern analysis.`);
  }

  return recs;
}

/**
 * Run a full pattern analysis, log to DB, and return findings.
 */
export async function runPatternAnalysis(
  db: Database,
  llm?: LLMProvider,
): Promise<PatternFindings> {
  const findings = await analyzePatterns(db);

  // Log the analysis
  await db.logAnalysis({
    analysis_type: "full_pattern_analysis",
    findings: findings as unknown as Record<string, unknown>,
    recommendations: findings.recommendations,
    data_points_analyzed: (await db.getTaskRuns({ limit: 1 })).length > 0
      ? (await db.getTaskRuns()).length
      : 0,
    confidence: computeConfidence(findings),
    acted_upon: false,
  });

  return findings;
}

function computeConfidence(findings: PatternFindings): number {
  let confidence = 0;
  const totalDataPoints = findings.topCategories.reduce((s, c) => s + c.count, 0);

  if (totalDataPoints >= 100) confidence += 0.3;
  else if (totalDataPoints >= 50) confidence += 0.2;
  else if (totalDataPoints >= 20) confidence += 0.1;

  if (findings.bestPromptVersion) confidence += 0.2;
  if (findings.agentcashROI) confidence += 0.1;
  if (findings.modelPerformance.length > 1) confidence += 0.1;
  if (findings.bestClientIndustries.length >= 5) confidence += 0.1;

  return Math.min(1, confidence);
}
