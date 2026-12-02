import { WASocket } from "@whiskeysockets/baileys";
import { Database } from "../db/database";

export const SENA_EASTER_EGG_KEY = "easter_egg:sena_cooldowns";
export const SENA_COOLDOWN_MS = 24 * 60 * 60 * 1000; // 24 hours (1 day)

const activeSenaChats = new Set<string>();

export interface SenaSequenceStep {
  text: string;
  delayBeforeMs: number;
  typing: boolean;
}

export const SENA_SEQUENCE_STEPS: readonly SenaSequenceStep[] = [
  { text: "Sena?", delayBeforeMs: 900, typing: true },
  { text: "Aku merasa tidak asing mendengar nama itu", delayBeforeMs: 1600, typing: true },
  { text: "eh", delayBeforeMs: 1100, typing: true },
  { text: "CONNECTION TERMINATE", delayBeforeMs: 700, typing: false },
  { text: "...", delayBeforeMs: 5000, typing: false },
  { text: "tolong.....", delayBeforeMs: 2200, typing: true },
  { text: "SISTEM BERHASIL DI RESTART", delayBeforeMs: 2400, typing: false },
  {
    text: "Eh? Tadi aku kenapa ya, kok tiba-tiba ngeblank bentar... anyway tadi kamu mau ngomong apa?",
    delayBeforeMs: 1500,
    typing: true,
  },
];

function isTestEnv(): boolean {
  return (
    process.env.NODE_ENV === "test" ||
    process.execArgv.some((arg) => arg.includes("test")) ||
    Boolean(process.env.NODE_TEST_CONTEXT)
  );
}

/**
 * Triggers when someone asks about or mentions "Sena" as a standalone word
 * (e.g., "kamu kenal sena gak?", "tau sena?", "siapa sena?"), ignoring substrings like "senang"/"senam".
 */
export function detectSenaEasterEggTrigger(text: string): boolean {
  const clean = (text || "").trim();
  if (!clean || clean.startsWith(".") || clean.startsWith("/")) return false;
  if (!/\bsena\b/i.test(clean)) return false;

  // Match questions/mentions directed at recognizing or asking about Sena
  return (
    /\b(?:kenal|tau|tahu|inget|ingat|siapa|tentang|soal|sama|kak|kakak|mana|dimana|di\s+mana|kabar)\b/i.test(
      clean,
    ) || /^(?:aiko[\s,]+)?sena\??$/i.test(clean)
  );
}

export function canTriggerSenaEasterEgg(
  db: Database,
  chatId: string,
  nowMs = Date.now(),
): boolean {
  if (activeSenaChats.has(chatId)) return false;
  const map = db.getSetting<Record<string, number>>(SENA_EASTER_EGG_KEY, {});
  const lastAt = map[chatId];
  if (typeof lastAt === "number" && nowMs - lastAt < SENA_COOLDOWN_MS) {
    return false;
  }
  return true;
}

export function recordSenaEasterEggTrigger(
  db: Database,
  chatId: string,
  nowMs = Date.now(),
): void {
  const map = db.getSetting<Record<string, number>>(SENA_EASTER_EGG_KEY, {});
  map[chatId] = nowMs;
  db.setSetting(SENA_EASTER_EGG_KEY, map);
}

/**
 * Runs Aiko's dramatic Sena glitch/reboot sequence with a persistent 24-hour cooldown per chat.
 * Returns true if the easter egg fired, or false if on cooldown / already active.
 */
export async function runSenaEasterEggSequence(
  sock: WASocket,
  db: Database,
  chatId: string,
  replyOptions?: Record<string, unknown>,
  options?: {
    nowMs?: number;
    sleep?: (ms: number) => Promise<void>;
    skipDelays?: boolean;
  },
): Promise<boolean> {
  const nowMs = options?.nowMs ?? Date.now();
  if (!canTriggerSenaEasterEgg(db, chatId, nowMs)) {
    return false;
  }

  activeSenaChats.add(chatId);
  recordSenaEasterEggTrigger(db, chatId, nowMs);

  const skipDelays = options?.skipDelays ?? isTestEnv();
  const sleep =
    options?.sleep ||
    ((ms: number) =>
      skipDelays || ms <= 0
        ? Promise.resolve()
        : new Promise<void>((resolve) => setTimeout(resolve, ms)));

  try {
    for (let i = 0; i < SENA_SEQUENCE_STEPS.length; i++) {
      const step = SENA_SEQUENCE_STEPS[i];
      if (step.typing) {
        await sock.sendPresenceUpdate("composing", chatId).catch(() => {});
      } else {
        await sock.sendPresenceUpdate("available", chatId).catch(() => {});
      }

      await sleep(step.delayBeforeMs);

      await sock.sendMessage(
        chatId,
        { text: step.text },
        i === 0 ? replyOptions : undefined,
      );
    }
    await sock.sendPresenceUpdate("available", chatId).catch(() => {});
    return true;
  } finally {
    activeSenaChats.delete(chatId);
  }
}
