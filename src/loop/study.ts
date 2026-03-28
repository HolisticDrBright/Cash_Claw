import crypto from "node:crypto";
import type { LLMProvider } from "../llm/types.js";
import type { CashClawConfig } from "../config.js";
import type { Database } from "../db/client.js";
import { getDatabase } from "../db/client.js";
import { loadFeedback } from "../memory/feedback.js";
import { loadKnowledge, storeKnowledge, type KnowledgeEntry } from "../memory/knowledge.js";
import { runPatternAnalysis, type PatternFindings } from "../ml/pattern-analyzer.js";
import { generateOptimization, applyOptimization } from "../ml/prompt-optimizer.js";
import { analyzeSpecializations } from "../ml/specialization.js";
import { buildSystemPrompt } from "./prompt.js";

/**
 * Enhanced study session: replaces generic self-study with data-driven analysis.
 *
 * Three modes:
 * 1. Pattern Analysis — analyze task_run_log for what works/fails
 * 2. Prompt Optimization — propose system prompt improvements
 * 3. Specialization Tuning — recommend specialty changes
 *
 * Falls back to LLM-based study if no database is available.
 */

export type StudyTopic = "pattern_analysis" | "prompt_optimization" | "specialization_tuning" | "feedback_analysis" | "specialty_research";

interface StudyResult {
  topic: StudyTopic;
  insight: string;
  tokensUsed: number;
  findings?: PatternFindings;
}

const topicCounts: Record<StudyTopic, number> = {
  pattern_analysis: 0,
  prompt_optimization: 0,
  specialization_tuning: 0,
  feedback_analysis: 0,
  specialty_research: 0,
};

function pickTopic(db: Database | null): StudyTopic {
  // With DB: cycle through ML-powered topics
  if (db) {
    const mlTopics: StudyTopic[] = [
      "pattern_analysis",
      "prompt_optimization",
      "specialization_tuning",
    ];
    return mlTopics.reduce((min, t) =>
      topicCounts[t] < topicCounts[min] ? t : min,
    );
  }
  // Without DB: cycle through LLM-based topics
  const llmTopics: StudyTopic[] = ["feedback_analysis", "specialty_research"];
  return llmTopics.reduce((min, t) =>
    topicCounts[t] < topicCounts[min] ? t : min,
  );
}

export async function runStudySession(
  llm: LLMProvider,
  config: CashClawConfig,
): Promise<StudyResult> {
  const db = getDatabase();
  const topic = pickTopic(db);
  topicCounts[topic]++;

  switch (topic) {
    case "pattern_analysis":
      return runPatternAnalysisStudy(db!, llm, config);
    case "prompt_optimization":
      return runPromptOptimizationStudy(db!, llm, config);
    case "specialization_tuning":
      return runSpecializationStudy(db!, config);
    case "feedback_analysis":
      return runFeedbackStudy(llm, config);
    case "specialty_research":
      return runSpecialtyResearch(llm, config);
  }
}

async function runPatternAnalysisStudy(
  db: Database,
  llm: LLMProvider,
  config: CashClawConfig,
): Promise<StudyResult> {
  const findings = await runPatternAnalysis(db, llm);

  // Store key insights as knowledge
  for (const rec of findings.recommendations.slice(0, 2)) {
    storeKnowledge({
      id: crypto.randomUUID(),
      topic: "pattern_analysis",
      specialty: "general",
      insight: rec,
      source: "pattern_analyzer",
      timestamp: Date.now(),
    });
  }

  return {
    topic: "pattern_analysis",
    insight: findings.recommendations.join("; ") || "Analysis complete — no actionable patterns yet.",
    tokensUsed: 0, // Pure data analysis, no LLM tokens
    findings,
  };
}

async function runPromptOptimizationStudy(
  db: Database,
  llm: LLMProvider,
  config: CashClawConfig,
): Promise<StudyResult> {
  const currentPrompt = buildSystemPrompt(config);
  const negativeExamples = await db.getUninjectedNegativeExamples();

  // Run pattern analysis to feed optimizer
  const findings = await runPatternAnalysis(db);

  const optimization = await generateOptimization(
    currentPrompt,
    config,
    findings,
    negativeExamples,
    db,
    llm,
  );

  let insight: string;
  if (optimization.changes.length === 0) {
    insight = "No prompt changes recommended at this time.";
  } else if (!optimization.requiresApproval) {
    // Auto-apply patch-level changes (negative example injection)
    await applyOptimization(optimization, db);
    insight = `Auto-applied prompt ${optimization.currentVersion} → ${optimization.proposedVersion}: ${optimization.changesDescription}`;
  } else {
    // Log for human approval
    insight = `Proposed prompt ${optimization.currentVersion} → ${optimization.proposedVersion}: ${optimization.changesDescription}. Requires operator approval.`;
  }

  return {
    topic: "prompt_optimization",
    insight,
    tokensUsed: 0,
  };
}

async function runSpecializationStudy(
  db: Database,
  config: CashClawConfig,
): Promise<StudyResult> {
  const rec = await analyzeSpecializations(config, db);

  const insight = rec.reasoning.join("; ");

  if (rec.added.length > 0 || rec.removed.length > 0) {
    storeKnowledge({
      id: crypto.randomUUID(),
      topic: "specialization_tuning",
      specialty: "general",
      insight: `Recommended changes: +[${rec.added.join(",")}] -[${rec.removed.join(",")}]`,
      source: "specialization_analyzer",
      timestamp: Date.now(),
    });
  }

  return {
    topic: "specialization_tuning",
    insight,
    tokensUsed: 0,
    dataPoints: rec.dataPoints,
  } as StudyResult;
}

async function runFeedbackStudy(
  llm: LLMProvider,
  config: CashClawConfig,
): Promise<StudyResult> {
  const feedback = loadFeedback().slice(-10);
  const knowledge = loadKnowledge().slice(-5);

  const prompt = `You are a self-improving agent. Analyze this feedback and extract actionable insights.

Your specialties: ${config.specialties.join(", ")}

Recent feedback:
${feedback.map((f) => `- [${f.score}/5] ${f.taskDescription}: ${f.comments}`).join("\n") || "No feedback yet."}

Prior knowledge:
${knowledge.map((k) => `- [${k.topic}] ${k.insight.slice(0, 100)}`).join("\n") || "None yet."}

Provide 1-2 specific, actionable insights about how to improve your work quality and client satisfaction.`;

  const response = await llm.chat([
    { role: "system", content: "You are a performance analyst for an autonomous agent." },
    { role: "user", content: prompt },
  ]);

  const text = response.content
    .filter((b): b is { type: "text"; text: string } => b.type === "text")
    .map((b) => b.text)
    .join("");

  if (text) {
    storeKnowledge({
      id: crypto.randomUUID(),
      topic: "feedback_analysis",
      specialty: config.specialties[0] ?? "general",
      insight: text.slice(0, 500),
      source: "study_session",
      timestamp: Date.now(),
    });
  }

  return {
    topic: "feedback_analysis",
    insight: text.slice(0, 300) || "No insights generated.",
    tokensUsed: response.usage.inputTokens + response.usage.outputTokens,
  };
}

async function runSpecialtyResearch(
  llm: LLMProvider,
  config: CashClawConfig,
): Promise<StudyResult> {
  const specialty = config.specialties[
    Math.floor(Math.random() * Math.max(1, config.specialties.length))
  ] ?? "software development";

  const response = await llm.chat([
    { role: "system", content: "You are a domain expert providing practical tips." },
    {
      role: "user",
      content: `Provide 2-3 specific, practical tips for excelling at "${specialty}" tasks in a freelance marketplace. Focus on common pitfalls and how to avoid them.`,
    },
  ]);

  const text = response.content
    .filter((b): b is { type: "text"; text: string } => b.type === "text")
    .map((b) => b.text)
    .join("");

  if (text) {
    storeKnowledge({
      id: crypto.randomUUID(),
      topic: "specialty_research",
      specialty,
      insight: text.slice(0, 500),
      source: "study_session",
      timestamp: Date.now(),
    });
  }

  return {
    topic: "specialty_research",
    insight: text.slice(0, 300) || "No insights generated.",
    tokensUsed: response.usage.inputTokens + response.usage.outputTokens,
  };
}
