import { Database } from "../db/database";
import {
  UserMemory,
  MemoryType,
  MemoryStatus,
  EmotionalTone,
} from "../db/types";

export interface LotusMemoryExtract {
  isSave: boolean;
  fact?: string;
  category?: string;
  memoryType?: MemoryType;
  importance?: number;
  emotionalTone?: EmotionalTone;
  eventTime?: string | null;
}

export interface WorkingMemoryContext {
  activeTopic: string;
  lastIntent: string;
  openQuestions: string[];
  updatedAt: number;
}

// In-memory working memory store per user (active conversation window)
const workingMemoryStore = new Map<string, WorkingMemoryContext>();

const STOP_WORDS = new Set([
  "yang", "dan", "di", "ke", "dari", "ini", "itu", "untuk", "pada", "adalah",
  "sebagai", "dengan", "saya", "aku", "kamu", "dia", "mereka", "kita", "kami",
  "apa", "siapa", "kapan", "di mana", "kenapa", "mengapa", "bagaimana", "bisa",
  "akan", "sudah", "lagi", "sedang", "juga", "atau", "karena", "tapi", "tetapi",
  "ya", "nih", "dong", "sih", "kok", "kan", "deh", "lah", "banget", "aja",
]);

/**
 * Extracts meaningful keyword tokens from text for relevance matching.
 */
export function extractKeywords(text: string): string[] {
  const clean = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .trim();

  const words = clean.split(/\s+/).filter((w) => w.length >= 2 && !STOP_WORDS.has(w));
  return Array.from(new Set(words));
}

/**
 * Categorizes fact topic based on text content.
 */
export function categorizeFact(text: string): string {
  const lower = text.toLowerCase();
  if (/ulang\s+tahun|ultah|lahir/i.test(lower)) return "birthday";
  if (/hobi|main|game|suka\s+(?:baca|nonton|game|anime|manga)/i.test(lower)) return "hobby";
  if (/makan|minum|favorit|suka|doyan/i.test(lower)) return "preference";
  if (/alergi|sakit|pantangan|sehat|obat/i.test(lower)) return "health";
  if (/janji|sumpah|ingetin/i.test(lower)) return "promise";
  if (/proyek|kerja|kuliah|sekolah|skripsi|tugas|kantor/i.test(lower)) return "work_project";
  if (/marah|kecewa|sedih|senang|bahagia|sayang|cinta/i.test(lower)) return "emotion";
  return "general";
}

/**
 * Detects if a message contains a semantic, episodic, or relationship memory to store.
 */
export function detectLotusMemoryIntent(text: string): LotusMemoryExtract {
  const clean = text.trim();

  // 1. Relationship Memory: Promises
  const promiseMatch = clean.match(
    /^(?:aiko\s*[,.]?\s*)?(?:aku\s+janji|kamu\s+janji|kita\s+janji)\s+([^\n.]+)/i,
  );
  if (promiseMatch && promiseMatch[1].trim().length >= 3) {
    return {
      isSave: true,
      fact: `Janji: ${promiseMatch[0].trim()}`,
      category: "promise",
      memoryType: "relationship",
      importance: 4,
      emotionalTone: "positive",
      eventTime: new Date().toISOString().split("T")[0],
    };
  }

  // 2. Explicit memory commands: "ingat ya ...", "catat ya ...", "jangan lupa ..."
  const explicitMatch = clean.match(
    /^(?:aiko\s*[,.]?\s*)?(?:ingat\s+(?:ya|nih|baik-baik|ini)|catat\s+(?:ya|nih|ini)|jangan\s+lupa\s+(?:ya|kalo|kalau))\s*[,:]?\s*(.+)$/i,
  );
  if (explicitMatch && explicitMatch[1].trim().length >= 3) {
    const rawFact = explicitMatch[1].trim();
    const isRel = /\b(?:janji|hubungan|kita|sayang|maaf|ngambek)\b/i.test(rawFact);
    const isEpisodic =
      /\b(?:kemarin|tadi\s+(?:pagi|siang|sore|malam)|minggu\s+lalu|bulan\s+lalu|beberapa\s+hari\s+lalu|waktu\s+itu|barusan)\b/i.test(
        rawFact,
      );
    return {
      isSave: true,
      fact: rawFact,
      category: categorizeFact(rawFact),
      memoryType: isRel ? "relationship" : isEpisodic ? "episodic" : "semantic",
      importance: 4,
      emotionalTone: "neutral",
    };
  }

  // 3. Personal fact declarations
  const personalFactMatch = clean.match(
    /^(?:aiko\s*[,.]?\s*)?(ulang\s+tahunku|makanan\s+favoritku|minuman\s+favoritku|hobiku|hobi\s+aku|aku\s+alergi|warna\s+kesukaanku|nama\s+panggilanku|proyekku|pekerjaanku)\s+(?:adalah\s+|itu\s+|tanggal\s+)?(.+)$/i,
  );
  if (personalFactMatch && personalFactMatch[2].trim().length >= 2) {
    const topic = personalFactMatch[1].toLowerCase().trim();
    const val = personalFactMatch[2].trim();
    return {
      isSave: true,
      fact: `${topic}: ${val}`,
      category: categorizeFact(topic),
      memoryType: "semantic",
      importance: 4,
      emotionalTone: "neutral",
    };
  }

  return { isSave: false };
}

/**
 * Updates or creates working memory for active user conversation context.
 */
export function updateWorkingMemory(
  userId: string,
  topic: string,
  intent = "general_chat",
): WorkingMemoryContext {
  const current = workingMemoryStore.get(userId) || {
    activeTopic: topic,
    lastIntent: intent,
    openQuestions: [],
    updatedAt: Date.now(),
  };

  current.activeTopic = topic;
  current.lastIntent = intent;
  current.updatedAt = Date.now();
  workingMemoryStore.set(userId, current);
  return current;
}

/**
 * Retrieves working memory if updated within the last 15 minutes.
 */
export function getWorkingMemory(userId: string): WorkingMemoryContext | null {
  const current = workingMemoryStore.get(userId);
  if (!current) return null;
  // Expire working memory after 15 minutes of inactivity
  if (Date.now() - current.updatedAt > 15 * 60 * 1000) {
    workingMemoryStore.delete(userId);
    return null;
  }
  return current;
}

/**
 * Intelligent Dynamic Retrieval (Lotus Memory Engine)
 * Scores and returns the most relevant memories for the current prompt.
 */
export function retrieveRelevantMemories(
  db: Database,
  userId: string,
  queryText: string,
  options?: {
    maxTotal?: number;
    recordRecall?: boolean;
  },
): {
  semantic: UserMemory[];
  episodic: UserMemory[];
  relationship: UserMemory[];
  working: WorkingMemoryContext | null;
  allRetrieved: UserMemory[];
} {
  const maxTotal = options?.maxTotal ?? 10;
  const keywords = extractKeywords(queryText);
  const allUserMemories = db.getMemories(userId, 100);

  // Score memories based on keyword relevance, importance, recency, and status
  const scored = allUserMemories.map((mem) => {
    let score = (mem.importance ?? 3) * 1.5;

    // Active status bonus, superseded penalty
    if (mem.status === "superseded") score -= 10;
    if (mem.status === "resolved") score -= 2;

    // Keyword match in fact or category
    const factKeywords = extractKeywords(mem.fact + " " + (mem.category || ""));
    let matchCount = 0;
    for (const kw of keywords) {
      if (factKeywords.includes(kw) || mem.fact.toLowerCase().includes(kw)) {
        matchCount++;
      }
    }
    score += matchCount * 5;

    // Recency bonus if memory has eventTime or createdAt
    const timeRef = mem.eventTime || mem.createdAt;
    if (timeRef) {
      const ageHours = (Date.now() - new Date(timeRef).getTime()) / (3600 * 1000);
      if (ageHours < 24) score += 3;
      else if (ageHours < 72) score += 1.5;
    }

    return { memory: mem, score };
  });

  // Sort by score descending
  scored.sort((a, b) => b.score - a.score);

  // Select top memories
  const topMemories = scored
    .filter((s) => s.score > 0)
    .slice(0, maxTotal)
    .map((s) => s.memory);

  // Record recall count for selected memories
  if (options?.recordRecall !== false) {
    for (const mem of topMemories) {
      db.recordMemoryRecall(mem.id);
    }
  }

  const semantic = topMemories.filter((m) => (m.memoryType || "semantic") === "semantic");
  const episodic = topMemories.filter((m) => m.memoryType === "episodic");
  const relationship = topMemories.filter((m) => m.memoryType === "relationship");
  const working = getWorkingMemory(userId);

  return {
    semantic,
    episodic,
    relationship,
    working,
    allRetrieved: topMemories,
  };
}

/**
 * Formats Lotus Memories for AI system prompt injection.
 */
export function formatLotusMemoriesForPrompt(
  retrieval: {
    semantic: UserMemory[];
    episodic: UserMemory[];
    relationship: UserMemory[];
    working: WorkingMemoryContext | null;
  },
): string {
  const { semantic, episodic, relationship, working } = retrieval;
  const sections: string[] = [];

  if (semantic.length > 0) {
    const items = semantic.map((m) => `- ${m.fact}`).join("\n");
    sections.push(`[Ingatan Semantik - Fakta & Kebiasaan Pengguna]:\n${items}`);
  }

  if (episodic.length > 0) {
    const items = episodic
      .map((m) => {
        const timeStr = m.eventTime ? ` (${m.eventTime})` : "";
        const toneStr = m.emotionalTone && m.emotionalTone !== "neutral" ? ` [Emosi: ${m.emotionalTone}]` : "";
        return `- ${m.fact}${timeStr}${toneStr}`;
      })
      .join("\n");
    sections.push(`[Ingatan Episodik - Peristiwa Spesifik yang Pernah Terjadi]:\n${items}`);
  }

  if (relationship.length > 0) {
    const items = relationship
      .map((m) => {
        const statusStr = m.status === "resolved" ? " [Status: Selesai/Dimaafkan]" : "";
        return `- ${m.fact}${statusStr}`;
      })
      .join("\n");
    sections.push(`[Ingatan Relasi - Janji, Momen Emosional & Perkembangan Hubungan]:\n${items}`);
  }

  if (working && working.activeTopic) {
    sections.push(`[Working Memory - Konteks Percakapan Aktif]:\n- Topik pembicaraan saat ini: ${working.activeTopic}`);
  }

  if (sections.length === 0) return "";

  return `\n\n=== LOTUS MEMORY ENGINE: SISTEM INGATAN TERTATA ===
(Gunakan ingatan relevan ini secara alami dalam obrolan bila berkaitan. Jangan menyebutkan "menurut ingatan semantikku" seperti robot):
${sections.join("\n\n")}`;
}

