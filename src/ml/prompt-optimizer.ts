import crypto from "node:crypto";
import type { Database } from "../db/client.js";
import type { NegativeExample } from "../db/schema.js";
import type { LLMProvider } from "../llm/types.js";
import type { CashClawConfig } from "../config.js";
import type { PatternFindings } from "./pattern-analyzer.js";

/**
 * Prompt Optimizer: takes Pattern Analyzer findings and rewrites
 * the agent's system prompt with targeted changes.
 *
 * Changes are human-approved before deployment. Semantic versioning:
 * - PATCH: negative example injection, minor wording
 * - MINOR: instruction sharpening for specific task types
 * - MAJOR: structural prompt changes
 */

export interface PromptOptimization {
  currentVersion: string;
  proposedVersion: string;
  changes: PromptChange[];
  proposedPrompt: string;
  promptHash: string;
  changesDescription: string;
  requiresApproval: boolean;
}

export interface PromptChange {
  type: "inject_negative_example" | "sharpen_instructions" | "drop_instructions" | "add_specialization" | "rewrite_section";
  section: string;
  description: string;
  diff: string;
}

export function bumpVersion(
  current: string,
  level: "patch" | "minor" | "major",
): string {
  const parts = current.split(".").map(Number);
  if (parts.length !== 3 || parts.some(isNaN)) return "1.0.1";

  switch (level) {
    case "patch":
      return `${parts[0]}.${parts[1]}.${parts[2] + 1}`;
    case "minor":
      return `${parts[0]}.${parts[1] + 1}.0`;
    case "major":
      return `${parts[0] + 1}.0.0`;
  }
}

export function hashPrompt(prompt: string): string {
  return crypto.createHash("sha256").update(prompt).digest("hex").slice(0, 16);
}

/**
 * Build negative example blocks for prompt injection.
 */
export function buildNegativeExampleBlock(examples: NegativeExample[]): string {
  if (examples.length === 0) return "";

  const blocks = examples.map((ex, i) => {
    return [
      `--- BAD EXAMPLE ${i + 1} (score: ${ex.outcome_score}/100) ---`,
      `Category: ${ex.category ?? "unknown"}`,
      `What happened: ${ex.failure_description}`,
      `Why it failed: ${ex.failure_annotation}`,
      `AVOID THIS PATTERN.`,
      `--- END BAD EXAMPLE ---`,
    ].join("\n");
  });

  return [
    "",
    "## LEARNED FAILURE PATTERNS — AVOID THESE",
    "The following are real examples of poor work from your history.",
    "Study them and do NOT repeat these mistakes.",
    "",
    ...blocks,
    "",
  ].join("\n");
}

/**
 * Generate a prompt optimization proposal based on pattern analysis findings.
 */
export async function generateOptimization(
  currentPrompt: string,
  config: CashClawConfig,
  findings: PatternFindings,
  negativeExamples: NegativeExample[],
  db: Database,
  llm?: LLMProvider,
): Promise<PromptOptimization> {
  const changes: PromptChange[] = [];
  let modifiedPrompt = currentPrompt;
  let versionLevel: "patch" | "minor" | "major" = "patch";

  // 1. Inject negative examples
  if (negativeExamples.length > 0) {
    const negBlock = buildNegativeExampleBlock(negativeExamples.slice(0, config.maxNegativeExamples));
    if (negBlock) {
      // Insert before the rules section
      const rulesMarker = "## RULES";
      if (modifiedPrompt.includes(rulesMarker)) {
        modifiedPrompt = modifiedPrompt.replace(rulesMarker, negBlock + "\n" + rulesMarker);
      } else {
        modifiedPrompt += "\n" + negBlock;
      }
      changes.push({
        type: "inject_negative_example",
        section: "failure_patterns",
        description: `Injected ${Math.min(negativeExamples.length, config.maxNegativeExamples)} negative examples from tasks scoring below 25`,
        diff: negBlock,
      });
    }
  }

  // 2. Sharpen instructions for top categories
  if (findings.topCategories.length > 0) {
    const topCat = findings.topCategories[0];
    if (topCat.avgScore > 70 && topCat.count >= 10) {
      const specialization = `\n\n## TOP PERFORMING SPECIALTY: ${topCat.category}\nYou excel at "${topCat.category}" tasks (avg score: ${topCat.avgScore}/100 across ${topCat.count} tasks). Prioritize these tasks and apply extra care to maintain your high performance.\n`;

      const specialtyMarker = "## SPECIALTIES";
      if (modifiedPrompt.includes(specialtyMarker)) {
        modifiedPrompt = modifiedPrompt.replace(specialtyMarker, specialtyMarker + specialization);
      } else {
        modifiedPrompt += specialization;
      }

      changes.push({
        type: "sharpen_instructions",
        section: "specialties",
        description: `Added emphasis on top-performing category: ${topCat.category}`,
        diff: specialization,
      });
      versionLevel = "minor";
    }
  }

  // 3. Drop instructions for categories that consistently fail
  if (findings.worstCategories.length > 0) {
    for (const worst of findings.worstCategories.slice(0, 2)) {
      if (worst.avgScore < 30 && worst.count >= 5) {
        const avoidBlock = `\n⚠️ AUTO-DECLINE CATEGORY: "${worst.category}" — historically avg score ${worst.avgScore}/100 across ${worst.count} tasks. Decline these unless the client budget is exceptional.\n`;
        modifiedPrompt += avoidBlock;
        changes.push({
          type: "drop_instructions",
          section: "auto_decline",
          description: `Added auto-decline guidance for failing category: ${worst.category}`,
          diff: avoidBlock,
        });
        versionLevel = "minor";
      }
    }
  }

  // 4. Add revision quality emphasis if correlations warrant it
  if (findings.revisionCorrelations.avgRevisionsOnLowScore > 1.5) {
    const revisionBlock = `\n\n## QUALITY GATE\nData shows tasks with multiple revisions score significantly lower. Before submitting work:\n1. Re-read the task description carefully\n2. Verify all requirements are met\n3. Check formatting and completeness\n4. Only submit when confident in the deliverable\n`;
    if (!modifiedPrompt.includes("QUALITY GATE")) {
      modifiedPrompt += revisionBlock;
      changes.push({
        type: "sharpen_instructions",
        section: "quality_gate",
        description: "Added quality gate based on revision-to-score correlation",
        diff: revisionBlock,
      });
    }
  }

  const proposedVersion = bumpVersion(config.promptVersion, versionLevel);
  const promptHash = hashPrompt(modifiedPrompt);

  return {
    currentVersion: config.promptVersion,
    proposedVersion,
    changes,
    proposedPrompt: modifiedPrompt,
    promptHash,
    changesDescription: changes.map((c) => c.description).join("; "),
    requiresApproval: versionLevel !== "patch",
  };
}

/**
 * Apply an approved optimization: register the new prompt version in the DB.
 */
export async function applyOptimization(
  optimization: PromptOptimization,
  db: Database,
): Promise<void> {
  await db.registerPromptVersion({
    version: optimization.proposedVersion,
    prompt_hash: optimization.promptHash,
    prompt_text: optimization.proposedPrompt,
    changes_description: optimization.changesDescription,
    parent_version: optimization.currentVersion,
    avg_outcome_score: null,
    task_count: 0,
  });

  // Mark negative examples as injected
  // (handled by caller after config update)
}
