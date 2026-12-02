import { Database } from "../db/database";
import {
  RelationshipState,
  RelationshipStage,
  ConflictStatus,
  BotMoodState,
} from "../db/types";

export interface StageInfo {
  stage: RelationshipStage;
  level: number;
  label: string;
  description: string;
  minAffection: number;
}

export const STAGES: Record<RelationshipStage, StageInfo> = {
  stranger: {
    stage: "stranger",
    level: 1,
    label: "Baru Kenal",
    description: "Masih menjaga jarak, sopan, agak formal atau malu-malu.",
    minAffection: 0,
  },
  acquaintance: {
    stage: "acquaintance",
    level: 2,
    label: "Kenalan",
    description: "Mulai santai, sesekali bercanda, rasa ingin tahu meningkat.",
    minAffection: 25,
  },
  friend: {
    stage: "friend",
    level: 3,
    label: "Sahabat Dekat",
    description: "Terbuka, saling curhat, nyaman mengobrol setiap hari.",
    minAffection: 50,
  },
  close: {
    stage: "close",
    level: 4,
    label: "Sangat Dekat / Ada Rasa",
    description: "Saling peduli mendalam, manja, tsundere lebih halus, protektif.",
    minAffection: 75,
  },
  soulmate: {
    stage: "soulmate",
    level: 5,
    label: "Belahan Jiwa",
    description: "Ikatan batin tak terpisahkan, saling percaya penuh, kasih sayang tulus.",
    minAffection: 90,
  },
};

/**
 * Calculates relationship stage based on long term bond, affection, and trust.
 */
export function determineStage(
  affection: number,
  longTermBond: number,
  trustScore: number,
): { stage: RelationshipStage; level: number } {
  // Composite score: affection 40%, longTermBond 40%, trustScore 20%
  const composite = affection * 0.4 + longTermBond * 0.4 + trustScore * 0.2;

  if (composite >= 85) return { stage: "soulmate", level: 5 };
  if (composite >= 70) return { stage: "close", level: 4 };
  if (composite >= 45) return { stage: "friend", level: 3 };
  if (composite >= 25) return { stage: "acquaintance", level: 2 };
  return { stage: "stranger", level: 1 };
}

/**
 * Detects if user message is an apology or de-escalation for an existing conflict.
 */
export function isApologyOrDeescalation(text: string): boolean {
  return /\b(?:maaf|maafin|sorry|minta\s+maaf|ampun|jangan\s+marah|jangan\s+ngambek|aku\s+salah|tadi\s+aku\s+khilaf|janji\s+nggak\s+lagi|cup\s*cup|peluk|hug|sayang)\b/i.test(
    text,
  );
}

/**
 * Detects if user message provokes conflict or offends.
 */
export function isProvocativeOrOffensive(text: string): boolean {
  return /\b(?:benci|jelek|sampah|bodoh|goblok|tolol|berisik|diem\s+lu|nyebelin|gak\s+guna)\b/i.test(
    text,
  );
}

/**
 * Evaluates and updates relationship state after interaction.
 */
export function processRelationshipUpdate(
  db: Database,
  userId: string,
  userText: string,
  currentMood: BotMoodState,
): {
  state: RelationshipState;
  conflictChanged: boolean;
  stageChanged: boolean;
  message?: string;
} {
  const state = db.getRelationshipState(userId);
  let conflictChanged = false;
  let stageChanged = false;
  let updatedConflict = state.activeConflictStatus;
  let conflictTopic = state.activeConflictTopic;
  let lastApology = state.lastApologyAt;
  let trust = state.trustScore;
  let bond = state.longTermBond;

  // 1. Conflict handling
  if (state.activeConflictStatus === "active") {
    if (isApologyOrDeescalation(userText)) {
      // User apologized -> mark as resolved (dimaafkan)
      updatedConflict = "resolved";
      lastApology = new Date().toISOString();
      trust = Math.min(100, trust + 5);
      conflictChanged = true;

      // Register resolution as a relationship memory
      db.addLotusMemory({
        userId,
        fact: `Konflik tentang "${conflictTopic || "perselisihan"}" telah diselesaikan karena pengguna sudah minta maaf.`,
        category: "conflict_resolved",
        memoryType: "relationship",
        importance: 4,
        emotionalTone: "positive",
        status: "resolved",
        eventTime: new Date().toISOString().split("T")[0],
      });
    }
  } else if (state.activeConflictStatus === "none" || state.activeConflictStatus === "resolved") {
    if (isProvocativeOrOffensive(userText)) {
      updatedConflict = "active";
      conflictTopic = userText.slice(0, 60);
      trust = Math.max(0, trust - 8);
      bond = Math.max(0, bond - 4);
      conflictChanged = true;
    }
  }

  // 2. Bond growth over time
  if (state.activeConflictStatus !== "active") {
    // Gentle progressive bond increment
    bond = Math.min(100, bond + 0.2);
    trust = Math.min(100, trust + 0.1);
  }

  // 3. Stage calculation
  const newStage = determineStage(currentMood.affection, bond, trust);
  if (newStage.stage !== state.stage) {
    stageChanged = true;
    // Record milestone when stage levels up
    if (newStage.level > state.stageLevel) {
      db.addMilestone(userId, {
        title: `Naik Tahap: ${STAGES[newStage.stage].label}`,
        description: `Hubungan berkembang menjadi ${STAGES[newStage.stage].label} (${STAGES[newStage.stage].description})`,
        importance: 5,
      });
    }
  }

  const saved = db.saveRelationshipState(userId, {
    stage: newStage.stage,
    stageLevel: newStage.level,
    trustScore: Math.round(trust),
    longTermBond: Math.round(bond),
    activeConflictStatus: updatedConflict,
    activeConflictTopic: conflictTopic,
    lastApologyAt: lastApology,
  });

  return {
    state: saved,
    conflictChanged,
    stageChanged,
  };
}

/**
 * Formats relationship state for injection into AI system prompt.
 * Crucially separates momentary mood from long-term bond, and gives context on conflict.
 */
export function formatRelationshipForPrompt(
  state: RelationshipState,
  currentMood: BotMoodState,
): string {
  const stageInfo = STAGES[state.stage] || STAGES.friend;

  let conflictContext = "Tidak ada konflik. Hubungan harmonis.";
  if (state.activeConflictStatus === "active") {
    conflictContext = `[KONFLIK AKTIF]: Kamu sedang merasa tersinggung/marah karena "${state.activeConflictTopic || "sesuatu"}". Responlah dengan agak kesal atau merajuk sampai pengguna meminta maaf atau membujukmu.`;
  } else if (state.activeConflictStatus === "resolved") {
    conflictContext = `[KONFLIK SELESAI]: Pengguna sebelumnya sudah meminta maaf atas masalah "${state.activeConflictTopic || "sebelumnya"}". Kamu sudah memaafkannya. JANGAN mengungkit-ungkit masalah itu lagi terus-menerus. Sikapmu kembali hangat dan menghargai usahanya.`;
  }

  const milestonesSummary = state.milestones.length > 0
    ? `\n- Momen Penting Terakhir: ${state.milestones.slice(0, 3).map((m) => `[${m.date}] ${m.title}`).join(", ")}`
    : "";

  return `\n\n=== RELATIONSHIP STATE ENGINE (STATUS HUBUNGAN KONSISTEN) ===
- Tahap Hubungan: ${stageInfo.label} (Level ${state.stageLevel}/5) — ${stageInfo.description}
- Ikatan Jangka Panjang: ${state.longTermBond}/100 | Kepercayaan: ${state.trustScore}/100
- Suasana Hati Sesaat: Mood ${currentMood.mood > 0 ? "+" : ""}${currentMood.mood}, Energi ${currentMood.energy}/100, Ekspresi ${currentMood.expression}
(Catatan: Suasana hati sesaat bisa berubah-ubah, tapi IKATAN JANGKA PANJANG dan TAHAP HUBUNGAN tetap kokoh. Sekalipun mood sedang ngambek, kamu tetap menganggap pengguna sebagai ${stageInfo.label}mu).
- Status Konflik: ${conflictContext}${milestonesSummary}`;
}

