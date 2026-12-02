import { Database } from "../db/database";
import { UserMemory, MemoryType } from "../db/types";
import {
  extractKeywords,
  categorizeFact,
  detectLotusMemoryIntent,
  updateWorkingMemory,
  getWorkingMemory,
  retrieveRelevantMemories,
  formatLotusMemoriesForPrompt,
  LotusMemoryExtract,
  WorkingMemoryContext,
} from "./lotus-memory";

export {
  extractKeywords,
  categorizeFact,
  detectLotusMemoryIntent,
  updateWorkingMemory,
  getWorkingMemory,
  retrieveRelevantMemories,
  formatLotusMemoriesForPrompt,
};
export type { WorkingMemoryContext };

/**
 * Formats memories for injection into the AI system prompt.
 * Keeps full backward compatibility with tests while leveraging Lotus Memory Engine formatting when rich metadata exists.
 */
export function formatMemoriesForPrompt(memories: UserMemory[]): string {
  if (!memories.length) return "";

  const hasLotusTypes = memories.some(
    (m) => m.memoryType && m.memoryType !== "semantic",
  );

  if (hasLotusTypes) {
    const semantic = memories.filter((m) => (m.memoryType || "semantic") === "semantic");
    const episodic = memories.filter((m) => m.memoryType === "episodic");
    const relationship = memories.filter((m) => m.memoryType === "relationship");
    return formatLotusMemoriesForPrompt({
      semantic,
      episodic,
      relationship,
      working: null,
    });
  }

  const list = memories
    .slice(0, 15)
    .map((m) => `- ${m.fact}`)
    .join("\n");

  return `\n\n=== CATATAN MEMORI JANGKA PANJANG TENTANG PENGIRIM ===
(Fakta permanen tentang pengguna yang tersimpan di memori jangka panjangmu. Gunakan ingatan ini secara santai dan natural dalam obrolan bila relevan, jangan membacanya seperti daftar atau robot):
${list}`;
}

/**
 * Detects if the user's message contains an explicit statement asking Aiko to remember something.
 */
export function detectMemoryIntent(text: string): {
  isSave: boolean;
  fact?: string;
  category?: string;
  memoryType?: MemoryType;
} {
  const lotus = detectLotusMemoryIntent(text);
  if (lotus.isSave) {
    return {
      isSave: true,
      fact: lotus.fact,
      category: lotus.category,
      memoryType: lotus.memoryType,
    };
  }

  return { isSave: false };
}

/**
 * Saves a memory for a user and returns a friendly confirmation message.
 */
export function saveUserMemory(
  db: Database,
  userId: string,
  fact: string,
  category = "general",
  memoryType: MemoryType = "semantic",
): { id: number; replyText: string } {
  const id = db.addLotusMemory({
    userId,
    fact,
    category,
    memoryType,
  });

  const typeLabel =
    memoryType === "episodic"
      ? "Peristiwa"
      : memoryType === "relationship"
        ? "Momen Relasi"
        : "Fakta";

  return {
    id,
    replyText: `Udah aku simpan di memoriku (${typeLabel}) ya: "${fact}" 🧠✨`,
  };
}

/**
 * Formats a user's memory list into a readable message.
 */
export function formatUserMemoryList(memories: UserMemory[]): string {
  if (!memories.length) {
    return "Aku belum punya catatan memori tentang kamu nih. Mau ada yang mau kamu ceritakan biar aku ingat? (Contoh: *.ingat ulang tahunku 15 Mei*)";
  }

  const lines = memories.map((m, idx) => {
    const typeTag = m.memoryType && m.memoryType !== "semantic" ? ` [${m.memoryType.toUpperCase()}]` : "";
    return `${idx + 1}. [ID: ${m.id}]${typeTag} ${m.fact}`;
  });

  return `🧠 *Catatan Memori Aiko tentang Kamu:*
${lines.join("\n")}

_Ketik *.lupa <ID>* untuk menghapus catatan tertentu._`;
}
