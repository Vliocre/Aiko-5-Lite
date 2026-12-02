import { suspendWarnMember } from "./group-suspension";
import { proto, WASocket } from "@whiskeysockets/baileys";
import { Database } from "../db/database";
import { features } from "../ai/emotions";
import { getActiveWhatsAppModel } from "../models";
import { maxWarnings } from "./group-commands";

export type AntiToxicMode = "delete" | "warn" | "kick";

/**
 * Curated default toxic / profanity / NSFW wordlist (Indonesian & English).
 * Designed for whole-token matching to avoid false positives on benign words
 * like "seksama", "masuk", "kasus", "cewek", "santai", or "SKS".
 */
export const DEFAULT_TOXIC_WORDS: readonly string[] = [
  // Indonesian profanity & slurs (including common single-vowel censored forms)
  "anjing",
  "anjng",
  "anjg",
  "njing",
  "ajg",
  "bangsat",
  "bngsat",
  "bgst",
  "bngst",
  "bajingan",
  "keparat",
  "brengsek",
  "kampret",
  "jancok",
  "jancuk",
  "dancok",
  "asu",
  "tolol",
  "goblok",
  "goblog",
  "bego",
  "idiot",
  "taik",
  "pantek",
  "puki",
  "pukimak",
  "kimak",
  // Indonesian vulgar / sexual / NSFW
  "kontol",
  "kntol",
  "kntl",
  "kontl",
  "memek",
  "mmek",
  "mmk",
  "ngentot",
  "ngntot",
  "ngentod",
  "entot",
  "ngtd",
  "ngewe",
  "ngwe",
  "ewe",
  "seks",
  "sex",
  "bokep",
  "porno",
  "colmek",
  "coli",
  "sepong",
  "sange",
  "horny",
  "pepek",
  "jembut",
  "titit",
  "tetek",
  "peler",
  "itil",
  "perek",
  "lonte",
  "pelacur",
  "jablay",
  "lacur",
  // English hard profanity / NSFW
  "fuck",
  "fucking",
  "fucker",
  "motherfucker",
  "shit",
  "bitch",
  "asshole",
  "dick",
  "pussy",
  "porn",
  "hentai",
];

const MAX_CUSTOM_WORDS = 100;

export function isAntiToxicEnabled(db: Database, groupId: string): boolean {
  return db.getSetting<boolean>("antitoxic:" + groupId, false);
}

export function setAntiToxicEnabled(
  db: Database,
  groupId: string,
  enabled: boolean,
): void {
  db.setSetting("antitoxic:" + groupId, enabled);
}

export function getAntiToxicMode(db: Database, groupId: string): AntiToxicMode {
  const mode = db.getSetting<string>("antitoxic-mode:" + groupId, "warn");
  return mode === "warn" || mode === "kick" || mode === "delete" ? mode : "warn";
}

export function setAntiToxicMode(
  db: Database,
  groupId: string,
  mode: AntiToxicMode,
): void {
  db.setSetting("antitoxic-mode:" + groupId, mode);
}

function sanitizeCustomWord(raw: string): string {
  return raw
    .normalize("NFKD")
    .replace(/[\u0300-\u036f\u200b-\u200f\u2060\ufeff]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function getCustomToxicWords(db: Database, groupId: string): string[] {
  const raw = db.getSetting<unknown>("antitoxic-words:" + groupId, []);
  if (!Array.isArray(raw)) return [];
  return raw
    .map((w) => sanitizeCustomWord(String(w)))
    .filter((w) => w.length >= 2 && w.length <= 32);
}

export function getIgnoredToxicWords(db: Database, groupId: string): string[] {
  const raw = db.getSetting<unknown>("antitoxic-ignore:" + groupId, []);
  if (!Array.isArray(raw)) return [];
  return raw
    .map((w) => sanitizeCustomWord(String(w)))
    .filter((w) => w.length >= 2 && w.length <= 32);
}

export function addCustomToxicWord(
  db: Database,
  groupId: string,
  rawWord: string,
): { added: boolean; word: string; reason?: string } {
  const word = sanitizeCustomWord(rawWord);
  if (word.length < 2 || word.length > 32) {
    return {
      added: false,
      word,
      reason: "Kata filter harus terdiri dari 2 sampai 32 karakter huruf/angka.",
    };
  }

  // If the word was previously ignored from the default list, re-enable it cleanly
  const ignored = getIgnoredToxicWords(db, groupId);
  if (ignored.includes(word)) {
    db.setSetting(
      "antitoxic-ignore:" + groupId,
      ignored.filter((w) => w !== word),
    );
    return { added: true, word };
  }

  if (DEFAULT_TOXIC_WORDS.includes(word)) {
    return { added: false, word, reason: "Kata tersebut sudah ada di daftar bawaan." };
  }

  const custom = getCustomToxicWords(db, groupId);
  if (custom.includes(word)) {
    return { added: false, word, reason: "Kata tersebut sudah ada di daftar kustom grup." };
  }
  if (custom.length >= MAX_CUSTOM_WORDS) {
    return {
      added: false,
      word,
      reason: `Batas maksimal ${MAX_CUSTOM_WORDS} kata kustom per grup sudah tercapai.`,
    };
  }

  db.setSetting("antitoxic-words:" + groupId, [...custom, word]);
  return { added: true, word };
}

export function removeToxicWord(
  db: Database,
  groupId: string,
  rawWord: string,
): { removed: boolean; word: string; source?: "custom" | "default" } {
  const word = sanitizeCustomWord(rawWord);
  if (!word) return { removed: false, word };

  const custom = getCustomToxicWords(db, groupId);
  if (custom.includes(word)) {
    db.setSetting(
      "antitoxic-words:" + groupId,
      custom.filter((w) => w !== word),
    );
    return { removed: true, word, source: "custom" };
  }

  if (DEFAULT_TOXIC_WORDS.includes(word)) {
    const ignored = getIgnoredToxicWords(db, groupId);
    if (!ignored.includes(word)) {
      db.setSetting("antitoxic-ignore:" + groupId, [...ignored, word]);
    }
    return { removed: true, word, source: "default" };
  }

  return { removed: false, word };
}

export function getActiveToxicWords(db: Database, groupId: string): string[] {
  const ignored = new Set(getIgnoredToxicWords(db, groupId));
  const merged = new Set<string>();
  for (const w of DEFAULT_TOXIC_WORDS) {
    if (!ignored.has(w)) merged.add(w);
  }
  for (const w of getCustomToxicWords(db, groupId)) {
    if (!ignored.has(w)) merged.add(w);
  }
  return [...merged];
}

export function maskToxicWord(word: string): string {
  return word
    .split(/\s+/)
    .map((part) => {
      if (part.length <= 2) return part[0] + "*";
      return part[0] + "*".repeat(Math.min(4, part.length - 2)) + part[part.length - 1];
    })
    .join(" ");
}

function decodeLeet(token: string): string {
  return token
    .replace(/4/g, "a")
    .replace(/@/g, "a")
    .replace(/3/g, "e")
    .replace(/1/g, "i")
    .replace(/!/g, "i")
    .replace(/0/g, "o")
    .replace(/\$/g, "s")
    .replace(/5/g, "s")
    .replace(/7/g, "t");
}

function collapseRepeats(token: string): string {
  return token.replace(/(.)\1+/g, "$1");
}

function canonicalKey(word: string): string {
  return collapseRepeats(decodeLeet(word).replace(/[^a-z]/g, ""));
}

/**
 * Detects whether a message contains any active toxic word or phrase, handling
 * case variations, accents/zero-width chars, leetspeak (4nj1ng, k0nt0l),
 * repeated letters (anjiiing), inline symbol obfuscation (a.n.j.i.n.g, k*nt*l),
 * spaced letters (a n j i n g), and Indonesian suffixes (anjingnya, ngentotin),
 * while avoiding false positives on clean words like "seksama", "masuk", or "cewek".
 */
export function detectToxicWord(
  text: string,
  words: readonly string[] = DEFAULT_TOXIC_WORDS,
): string | null {
  if (!text || !text.trim() || words.length === 0) return null;

  const singleWordMap = new Map<string, string>();
  const phraseList: string[] = [];

  for (const rawWord of words) {
    const clean = sanitizeCustomWord(rawWord);
    if (!clean) continue;
    if (clean.includes(" ")) {
      phraseList.push(clean);
    } else {
      const key = canonicalKey(clean);
      if (key.length >= 2 && !singleWordMap.has(key)) {
        singleWordMap.set(key, clean);
      }
    }
  }

  const normalized = text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f\u200b-\u200f\u2060\ufeff]/g, "")
    .toLowerCase();

  // Check multi-word custom phrases first using clean word boundaries
  if (phraseList.length > 0) {
    const plainPhraseText = normalized
      .replace(/[^a-z0-9\s]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    for (const phrase of phraseList) {
      const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (new RegExp(`(?:^|\\s)${escaped}(?:\\s|$)`).test(plainPhraseText)) {
        return phrase;
      }
    }
  }

  const matchCandidate = (candidateRaw: string): string | null => {
    const key = canonicalKey(candidateRaw);
    if (key.length < 2) return null;
    const direct = singleWordMap.get(key);
    if (direct) return direct;

    // Indonesian conversational suffixes on >= 4 char toxic stems (e.g. "anjingnya", "ngentotin", "bangsatmu")
    const strippedSuffix = key.replace(/(?:nya|ku|mu|in|lah|kah)$/, "");
    if (strippedSuffix.length >= 4 && strippedSuffix !== key) {
      const suffixHit = singleWordMap.get(strippedSuffix);
      if (suffixHit) return suffixHit;
    }

    // Passive Indonesian "di-" prefix on >= 4 char stems (e.g. "dientot")
    if (key.startsWith("di") && key.length >= 6) {
      const stem = key.slice(2);
      const prefixHit = singleWordMap.get(stem);
      if (prefixHit) return prefixHit;
    }
    return null;
  };

  // 1. Inspect whitespace-separated tokens (also catches inline obfuscation like a.n.j.i.n.g or k*nt*l)
  const rawTokens = normalized.split(/\s+/).filter(Boolean);
  for (const rawToken of rawTokens) {
    // Skip WhatsApp numeric @mentions (e.g. @628123456789) and URLs
    if (/^@\d+$/.test(rawToken) || /^https?:\/\//.test(rawToken)) continue;

    // Trim surrounding punctuation so trailing "!" (e.g. "anjing!") is not decoded as "i"
    const trimmedToken = rawToken.replace(/^[^a-z0-9@$]+|[^a-z0-9@$]+$/g, "");
    if (!trimmedToken) continue;

    // Check full token after stripping inline obfuscators (., -, _, *, ~)
    const deobfuscated = trimmedToken.replace(/[._\-*~]/g, "");
    const wholeHit = matchCandidate(deobfuscated);
    if (wholeHit) return wholeHit;

    // Also split on standard punctuation (including "!", "/", ",") for joined words like "halo!anjing" or "dasar,anjing/lu"
    const subTokens = trimmedToken.split(/[^a-z0-9@$]+/).filter(Boolean);
    if (subTokens.length > 1) {
      for (const sub of subTokens) {
        const subHit = matchCandidate(sub);
        if (subHit) return subHit;
      }
    }
  }

  // 2. Spaced single-letter evasion (e.g. "a n j i n g", "k o n t o l", "s e k s")
  let run = "";
  let runCount = 0;
  for (const rawToken of rawTokens) {
    const cleanedChar = rawToken.replace(/[^a-z0-9@!$]/g, "");
    if (cleanedChar.length === 1) {
      run += cleanedChar;
      runCount++;
    } else {
      if (runCount >= 3) {
        const spacedHit = matchCandidate(run);
        if (spacedHit) return spacedHit;
      }
      run = "";
      runCount = 0;
    }
  }
  if (runCount >= 3) {
    const spacedHit = matchCandidate(run);
    if (spacedHit) return spacedHit;
  }

  return null;
}

export interface AntiToxicResult {
  handled: boolean;
  action: "none" | "deleted" | "warned" | "kicked";
  matchedWord?: string;
}

/**
 * Checks and enforces Anti-Toxic moderation in WhatsApp groups (Aiko 5 Sakura).
 * Deletes offending messages immediately as group admin and optionally warns or kicks.
 */
export async function processAntiToxic(
  sock: WASocket,
  db: Database,
  chatId: string,
  senderId: string,
  messageText: string,
  messageKey: proto.IMessageKey,
  isSenderAdmin: boolean,
  isBotAdmin: boolean,
): Promise<AntiToxicResult> {
  if (!isAntiToxicEnabled(db, chatId)) {
    return { handled: false, action: "none" };
  }

  if (!features(db).moderation || !db.getGroupSettings(chatId).moderationEnabled) {
    return { handled: false, action: "none" };
  }

  if (getActiveWhatsAppModel(db) !== "aiko-5-sakura") {
    return { handled: false, action: "none" };
  }

  // Group admins and verified owner are exempt from anti-toxic enforcement
  if (isSenderAdmin) {
    return { handled: false, action: "none" };
  }

  const activeWords = getActiveToxicWords(db, chatId);
  const matchedWord = detectToxicWord(messageText, activeWords);
  if (!matchedWord) {
    return { handled: false, action: "none" };
  }

  const cleanPhone = senderId.split("@")[0];
  const mode = getAntiToxicMode(db, chatId);

  // 1. Delete the toxic message immediately if bot is group admin ("Pesan ini dihapus oleh admin")
  let deletedOk = false;
  if (isBotAdmin && messageKey) {
    try {
      await sock.sendMessage(chatId, { delete: messageKey });
      deletedOk = true;
    } catch (err) {
      console.warn("[AntiToxic] Could not delete message:", err);
    }
  }

  // 2. Direct kick mode
  if (mode === "kick") {
    if (isBotAdmin) {
      try {
        await sock.groupParticipantsUpdate(chatId, [senderId], "remove");
        await sock.sendMessage(chatId, {
          text: `🚫 @${cleanPhone} dikeluarkan dari grup karena menggunakan bahasa kasar/tidak pantas (Anti-Toxic).`,
          mentions: [senderId],
        });
        return { handled: true, action: "kicked", matchedWord };
      } catch (err) {
        console.error("[AntiToxic] Kick failed:", err);
      }
    }
    // Fallback to warn if kick failed or bot not admin
  }

  // 3. Default: Delete mode (clean immediate deletion without adding warn)
  if (mode === "delete") {
    await sock.sendMessage(chatId, {
      text: deletedOk
        ? `🛡️ Pesan dari @${cleanPhone} telah dihapus karena mengandung kata kasar/tidak pantas. Mohon jaga bahasa di grup ya.`
        : `⚠️ @${cleanPhone} terdeteksi menggunakan kata kasar/tidak pantas. Jadikan Aiko sebagai admin grup agar pesan bisa langsung dihapus otomatis.`,
      mentions: [senderId],
    });
    return { handled: true, action: "deleted", matchedWord };
  }

  // 4. Warn mode (delete + increment warn + auto-kick at maxWarnings)
  const warnCount = db.incrementWarn(senderId, chatId);
  const max = maxWarnings(db, chatId);

  if (warnCount >= max && isBotAdmin) {
    try {
      await suspendWarnMember(sock, db, chatId, senderId);
      db.resetWarn(senderId, chatId);
      await sock.sendMessage(chatId, {
        text: `🚫 @${cleanPhone} telah mencapai batas maksimal peringatan (${max}/${max}) karena bahasa kasar/tidak pantas dan dikeluarkan dari grup.`,
        mentions: [senderId],
      });
      return { handled: true, action: "kicked", matchedWord };
    } catch (err) {
      console.error("[AntiToxic] Auto-kick failed:", err);
    }
  }

  await sock.sendMessage(chatId, {
    text: `⚠️ *Peringatan Anti-Toxic!*
@${cleanPhone} mohon jaga bahasa di grup ini${deletedOk ? " (pesan telah dihapus)" : ""}.
Peringatan: *${warnCount}/${max}* · Penalti EXP: *-15 poin* (Auto-kick saat mencapai ${max})`,
    mentions: [senderId],
  });

  return { handled: true, action: "warned", matchedWord };
}
