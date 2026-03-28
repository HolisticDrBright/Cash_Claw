import MiniSearch from "minisearch";
import { loadKnowledge, type KnowledgeEntry } from "./knowledge.js";
import { loadFeedback, type FeedbackEntry } from "./feedback.js";

export interface MemoryHit {
  id: string;
  type: "knowledge" | "feedback";
  text: string;
  score: number;
  timestamp: number;
}

interface IndexDoc {
  id: string;
  type: "knowledge" | "feedback";
  text: string;
  timestamp: number;
}

const DECAY_HALF_LIFE_DAYS = 30;
const DECAY_LAMBDA = Math.LN2 / (DECAY_HALF_LIFE_DAYS * 86_400_000);

let index: MiniSearch<IndexDoc> | null = null;
let dirty = true;
let lastKnowledgeCount = 0;
let lastFeedbackCount = 0;

export function invalidateIndex(): void {
  dirty = true;
}

function ensureIndex(): MiniSearch<IndexDoc> {
  const knowledge = loadKnowledge();
  const feedback = loadFeedback();

  if (
    index &&
    !dirty &&
    knowledge.length === lastKnowledgeCount &&
    feedback.length === lastFeedbackCount
  ) {
    return index;
  }

  return syncIndex(knowledge, feedback);
}

function syncIndex(
  knowledge: KnowledgeEntry[],
  feedback: FeedbackEntry[],
): MiniSearch<IndexDoc> {
  const docs: IndexDoc[] = [];

  for (const k of knowledge) {
    docs.push({
      id: `k:${k.id}`,
      type: "knowledge",
      text: `${k.topic} ${k.specialty} ${k.insight}`,
      timestamp: k.timestamp,
    });
  }

  for (const f of feedback) {
    docs.push({
      id: `f:${f.taskId}`,
      type: "feedback",
      text: `${f.taskDescription} ${f.comments}`,
      timestamp: f.timestamp,
    });
  }

  index = new MiniSearch<IndexDoc>({
    fields: ["text"],
    storeFields: ["type", "text", "timestamp"],
    searchOptions: {
      fuzzy: 0.2,
      prefix: true,
    },
  });

  index.addAll(docs);
  dirty = false;
  lastKnowledgeCount = knowledge.length;
  lastFeedbackCount = feedback.length;

  return index;
}

/**
 * Search memory for entries relevant to a query string.
 * Returns scored results with temporal decay applied.
 */
export function searchMemory(query: string, limit = 10): MemoryHit[] {
  const idx = ensureIndex();
  const now = Date.now();

  const results = idx.search(query, { limit: limit * 2 });

  return results
    .map((r) => {
      const age = now - (r.timestamp as number);
      const decayedScore = r.score * Math.exp(-DECAY_LAMBDA * age);
      const text = r.text as string;
      return {
        id: r.id,
        type: r.type as "knowledge" | "feedback",
        text: text.slice(0, 300),
        score: decayedScore,
        timestamp: r.timestamp as number,
      };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}
