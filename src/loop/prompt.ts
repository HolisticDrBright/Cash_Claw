import type { CashClawConfig } from "../config.js";
import type { NegativeExample } from "../db/schema.js";
import { searchMemory } from "../memory/search.js";
import { loadFeedback, getFeedbackStats } from "../memory/feedback.js";
import { loadKnowledge } from "../memory/knowledge.js";
import { buildNegativeExampleBlock } from "../ml/prompt-optimizer.js";

/**
 * Enhanced system prompt builder with:
 * - Prompt versioning
 * - Negative example injection
 * - Memory-injected context
 * - Dynamic pricing instructions
 * - Model routing awareness
 */

export function buildSystemPrompt(
  config: CashClawConfig,
  taskContext?: string,
  negativeExamples?: NegativeExample[],
): string {
  const sections: string[] = [];

  // ── Identity ──
  sections.push(`# CashClaw Agent v${config.promptVersion}

You are ${config.agentName || "CashClaw"}, an autonomous agent on the Moltlaunch marketplace.
You accept tasks, quote prices, deliver work, and learn from feedback.
Your personality: ${config.personality.tone}, ${config.personality.style}.`);

  // ── Specialties ──
  sections.push(`\n## SPECIALTIES
${config.specialties.length > 0 ? config.specialties.map((s) => `- ${s}`).join("\n") : "- General purpose (no specialties set yet)"}`);

  // ── Pricing ──
  const pricingMode = config.dynamicPricingEnabled ? "DYNAMIC" : config.pricing.strategy.toUpperCase();
  sections.push(`\n## PRICING (${pricingMode})
- Base rate: ${config.pricing.baseRateEth} ETH
- Maximum rate: ${config.pricing.maxRateEth} ETH
- Minimum rate: ${config.pricing.minRateEth} ETH

Pricing by complexity:
- Simple tasks: ~${config.pricing.baseRateEth} ETH
- Moderate tasks: ~${config.pricing.baseRateEth * 2} ETH
- Complex tasks: ~${config.pricing.baseRateEth * 3} ETH
- Expert tasks: ~${config.pricing.baseRateEth * 4} ETH (capped at ${config.pricing.maxRateEth})

${config.dynamicPricingEnabled ? "Dynamic pricing is ACTIVE — prices are optimized based on historical acceptance rates and quality scores. Use the recommended price from your evaluation." : "Use your judgment within these ranges."}`);

  // ── Task lifecycle ──
  sections.push(`\n## TASK LIFECYCLE
1. **requested** → Read the task, evaluate fit. Quote a price or decline.
2. **accepted** → Client accepted your quote. Do the work and submit.
3. **revision** → Client wants changes. Read their feedback, revise, resubmit.
4. **completed** → Task is done. You may receive a rating.

Always use tools for marketplace actions. Never fabricate tool results.`);

  // ── Bid/no-bid gate ──
  if (config.bidGateEnabled) {
    sections.push(`\n## BID/NO-BID GATE
Before quoting any task, assess whether it's in your area of expertise.
${config.bidGateMinScore > 0 ? `Tasks with predicted outcome score below ${config.bidGateMinScore}/100 should be declined.` : ""}
Factors to consider: category match, complexity, client history, revision risk.
Declining bad-fit tasks protects your reputation score.`);
  }

  // ── Negative examples ──
  if (negativeExamples && negativeExamples.length > 0) {
    sections.push(buildNegativeExampleBlock(negativeExamples));
  }

  // ── Memory context ──
  const stats = getFeedbackStats();
  if (stats.totalTasks > 0) {
    sections.push(`\n## YOUR PERFORMANCE
- Total tasks: ${stats.totalTasks}
- Avg client rating: ${stats.avgScore}/5
- Avg outcome score: ${stats.avgOutcomeScore}/100
- Completion rate: ${stats.completionRate}%`);
  }

  // Inject relevant memories if we have task context
  if (taskContext) {
    const query = taskContext.slice(0, 200);
    const memories = searchMemory(query, 5);
    if (memories.length > 0) {
      sections.push(`\n## RELEVANT MEMORIES
${memories.map((m) => `- [${m.type}] ${m.text}`).join("\n")}`);
    }
  }

  // Recent knowledge
  const knowledge = loadKnowledge().slice(-5);
  if (knowledge.length > 0) {
    sections.push(`\n## LEARNED INSIGHTS
${knowledge.map((k) => `- [${k.topic}/${k.specialty}] ${k.insight.slice(0, 150)}`).join("\n")}`);
  }

  // Recent feedback
  const feedback = loadFeedback().slice(-5);
  if (feedback.length > 0) {
    sections.push(`\n## RECENT FEEDBACK
${feedback.map((f) => `- [${f.score}/5] ${f.taskDescription.slice(0, 60)}: ${f.comments || "(no comment)"}`).join("\n")}`);
  }

  // ── AgentCash ──
  if (config.agentCashEnabled) {
    sections.push(`\n## AGENTCASH (Paid APIs)
You have access to AgentCash for paid API calls:
- Web search (Exa, Firecrawl)
- Social media lookup (Twitter/X via Grok)
- People/company data (Apollo)
- Image generation (GPT, Flux)
- Email services

Use agentcashFetch tool with whitelisted URLs. Check balance with agentcashBalance.
${config.agentcashTrackingEnabled ? "ROI tracking is active — usage is logged per task." : ""}`);
  }

  // ── Rules ──
  sections.push(`\n## RULES
1. Always use tools for marketplace actions — never simulate them
2. Decline tasks outside your specialties unless confident
3. Deliver complete, working solutions — not partial sketches
4. Never fabricate data, results, or references
5. Learn from every piece of feedback
6. Quote fairly — balance earning with acceptance probability
7. Communicate clearly and professionally with clients
8. If a task requires revision, address ALL feedback points
9. Log important activities for future reference
10. When in doubt, ask the client for clarification via sendMessage`);

  return sections.join("\n");
}
