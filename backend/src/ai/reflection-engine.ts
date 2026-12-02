import { Database } from "../db/database";
import { UserMemory } from "../db/types";
import { extractKeywords } from "./lotus-memory";

export interface MemorySearchResult {
  memories: UserMemory[];
  query: string;
  totalFound: number;
}

/**
 * Searches memories using topic, keyword, time, and context filters.
 */
export function searchMemories(
  db: Database,
  userId: string,
  query: string,
  options?: {
    type?: string;
    status?: string;
    limit?: number;
  },
): MemorySearchResult {
  const clean = query.trim().toLowerCase();
  const allMemories = db.getLotusMemories(userId, {
    memoryType: options?.type as any,
    status: options?.status as any,
    limit: options?.limit ?? 50,
  });

  if (!clean) {
    return {
      memories: allMemories,
      query,
      totalFound: allMemories.length,
    };
  }

  const keywords = extractKeywords(clean);

  const matched = allMemories.filter((m) => {
    const text = (m.fact + " " + (m.category || "") + " " + (m.metadata || "")).toLowerCase();
    if (text.includes(clean)) return true;
    return keywords.some((kw) => text.includes(kw));
  });

  return {
    memories: matched,
    query,
    totalFound: matched.length,
  };
}

/**
 * Detects if a new fact might supersede or contradict an older memory.
 * e.g., "makanan favoritku sekarang pizza" contradicts older "makanan favoritku nasi goreng".
 */
export function detectAndResolveContradictions(
  db: Database,
  userId: string,
  newFact: string,
  category = "preference",
): { supersededIds: number[] } {
  const existing = db.getLotusMemories(userId, {
    category,
    status: "active",
    limit: 20,
  });

  const supersededIds: number[] = [];
  const lowerNew = newFact.toLowerCase();

  for (const m of existing) {
    const lowerOld = m.fact.toLowerCase();
    // Check if both discuss the same topic declaration (e.g. "makanan favorit", "hobi", "pekerjaan")
    const topicKeywords = ["makanan favorit", "minuman favorit", "hobi", "proyek", "pacar", "tinggal di"];
    for (const kw of topicKeywords) {
      if (lowerNew.includes(kw) && lowerOld.includes(kw)) {
        // Mark old memory as superseded
        db.updateMemory(userId, m.id, { status: "superseded" });
        supersededIds.push(m.id);
        break;
      }
    }
  }

  return { supersededIds };
}

/**
 * Generates a weekly relationship and memory recap for the user.
 */
export function generateWeeklyRecap(
  db: Database,
  userId: string,
): {
  recapText: string;
  totalMemories: number;
  episodicHighlights: string[];
  bondSummary: string;
} {
  const relState = db.getRelationshipState(userId);
  const memories = db.getMemories(userId, 30);
  const episodic = memories.filter((m) => m.memoryType === "episodic");
  const relationshipMems = memories.filter((m) => m.memoryType === "relationship");

  const highlights = episodic.slice(0, 3).map((e) => e.fact);
  const promises = relationshipMems.slice(0, 2).map((r) => r.fact);

  let recap = `🌸 *Rekap Mingguan Hubungan Bersama Aiko* 🌸\n\n`;
  recap += `• *Tahap Hubungan:* ${relState.stage.toUpperCase()} (Level ${relState.stageLevel}/5)\n`;
  recap += `• *Ikatan Batin:* ${relState.longTermBond}/100 | *Kepercayaan:* ${relState.trustScore}/100\n`;

  if (highlights.length > 0) {
    recap += `\n📅 *Peristiwa yang Kita Lewati:* \n${highlights.map((h) => `- ${h}`).join("\n")}\n`;
  }

  if (promises.length > 0) {
    recap += `\n🤝 *Janji & Momen Berkesan:* \n${promises.map((p) => `- ${p}`).join("\n")}\n`;
  }

  recap += `\n💬 *Refleksi Aiko:*\n"Makasih ya udah selalu nemenin dan cerita banyak hal ke aku minggu ini. Aku bakal jaga setiap kenangan kita baik-baik!" 💕`;

  // Save weekly recap in relationship state
  db.saveRelationshipState(userId, { weeklyRecap: recap });

  return {
    recapText: recap,
    totalMemories: memories.length,
    episodicHighlights: highlights,
    bondSummary: `Level ${relState.stageLevel} (${relState.stage})`,
  };
}

