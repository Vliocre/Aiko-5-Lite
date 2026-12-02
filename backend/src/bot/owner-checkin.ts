import { WASocket } from "@whiskeysockets/baileys";
import { Database } from "../db/database";
import { features } from "../ai/emotions";
import { contactAddresses } from "./identity";
import { isOwner, ownerJid } from "./owner";
import { pickRandomLifeStory, setAikoActiveLifeEvent } from "./aiko-life";
import { evaluateProactiveFollowup, markProactivePingSent } from "../ai/emergent-behavior";

export interface CheckinState {
  lastActivity: number;
  notifiedFor: number;
  retryAt: number;
  privateChatKey?: string;
  notifiedAt?: number;
  sulking?: boolean;
  sulkReason?: "long_silence" | "ignored_checkin" | null;
  sleeping?: boolean;
  sleepUntil?: number;
  sleptAt?: number;
  missedDuringSleep?: number;
  morningGreetingSent?: boolean;
  justWokeUp?: boolean;
}

export const stateKey = (owner: string) => "owner-checkin:" + owner;

export function getNext6AmWib(now = Date.now()): number {
  const wibTime = now + 7 * 3600 * 1000;
  const d = new Date(wibTime);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth();
  const day = d.getUTCDate();
  const hour = d.getUTCHours();

  const targetDay = hour >= 6 ? day + 1 : day;
  const targetWib = Date.UTC(year, month, targetDay, 6, 0, 0, 0);
  return targetWib - 7 * 3600 * 1000;
}

export function detectSleepTogetherIntent(text: string): boolean {
  const t = text.toLowerCase();
  const hasSleep = /\b(?:tidur|bobo|sleep|ngantuk)\b/i.test(t);
  const hasDirectAiko =
    /\b(?:kamu\s+(?:juga\s+)?(?:tidur|bobo)|tidur\s+(?:juga|gih|yuk)|yuk\s+tidur|kita\s+tidur|kamu\s+tidur)\b/i.test(
      t,
    );
  return hasSleep && hasDirectAiko;
}

export function isApologyOrPersuasion(text: string): boolean {
  return /\b(?:maaf|maafin|sorry|ampun|jangan\s+ngambek|sayang|gemas|gemes|cup\s*cup|peluk|hug|manja|janji|kangen|cinta|loveyou|love\s+you|bujuk|ngambek\s+terus|jangan\s+marah|tadi\s+(?:sibuk|ada\s+urusan|kerja|nugas|baterai\s+habis))\b/i.test(
    text,
  );
}

/**
 * Detects if a message is a bedtime farewell / parting closing
 * (e.g., "papay ❤️", "iya sayang mimpi indah", "selamat tidur juga", "goodnight", pure emojis).
 * These messages should NOT count as unreplied missed chats that require an apology next morning.
 */
export function isGoodnightFarewell(text?: string): boolean {
  if (!text) return true;
  const trimmed = text.trim();
  if (!trimmed) return true;

  // Pure emojis / hearts / stickers / symbols (e.g. "❤️", "😴💤", "😘", "🌸")
  const withoutEmojisAndPunct = trimmed
    .replace(
      /[\p{Emoji_Presentation}\p{Extended_Pictographic}\s.,!?:;~'"`*❤️💖💕💓💗💞💘✨😴💤🥱😘😚🥰🤗🌸🌙⭐🌟🛌\-_/\\()]+/gu,
      "",
    )
    .trim();
  if (withoutEmojisAndPunct.length === 0) {
    return true;
  }

  const normalized = trimmed.toLowerCase();

  // Pattern for bedtime farewell / goodnight keywords
  const farewellPattern =
    /\b(?:papay+|dadah+|daah+|bye+|byebye+|good\s*bye|good\s*night|gn|night+|nite|nighty|selamat\s+(?:tidur|malam|istirahat)|met\s+(?:tidur|bobo|istirahat|malam)|mimpi\s+indah|sweet\s+dreams|tidur\s+nyenyak|bobo\s+nyenyak|see\s+you|sampai\s+jumpa|besok\s+lagi)\b/i;

  if (farewellPattern.test(normalized)) {
    // If it contains farewell phrases, check whether it's primarily a parting closure
    const stripped = normalized
      .replace(farewellPattern, "")
      .replace(
        /\b(?:iya+|ya+|yaa+|oke+|ok+|sip+|yoi+|sayang+|ayang+|syg+|suamiku+|kamu|juga|dan|tapi|pun|deh|dong|sih|yaudah|met|selamat|cinta|bobo|tidur|banget|jaga|kesehatan|istirahat|semoga)\b/gi,
        "",
      )
      .replace(
        /[\p{Emoji_Presentation}\p{Extended_Pictographic}\s.,!?:;~'"`*❤️💖💕💓💗💞💘✨😴💤🥱😘😚🥰🤗🌸🌙⭐🌟🛌\-_/\\()]+/gu,
        "",
      )
      .trim();

    // If remaining content is minimal (<= 15 characters), it's a bedtime closing
    if (stripped.length <= 15) {
      return true;
    }
  }

  return false;
}

export function putAikoToSleep(db: Database, now = Date.now()): void {
  const owner = ownerJid();
  if (!owner) return;
  const previous = db.getSetting<CheckinState | null>(stateKey(owner), null);
  const sleepUntil = getNext6AmWib(now);
  db.setSetting(stateKey(owner), {
    ...previous,
    lastActivity: now,
    sleeping: true,
    sleptAt: now,
    sleepUntil,
    missedDuringSleep: 0,
    morningGreetingSent: false,
    sulking: false,
    justWokeUp: false,
  });
}

export function isAikoSleeping(db: Database, now = Date.now()): boolean {
  const owner = ownerJid();
  if (!owner) return false;
  const state = db.getSetting<CheckinState | null>(stateKey(owner), null);
  return Boolean(state?.sleeping && state.sleepUntil && now < state.sleepUntil);
}

export function recordMissedMessageDuringSleep(
  db: Database,
  messageText?: string,
  now = Date.now(),
): void {
  const owner = ownerJid();
  if (!owner) return;
  const state = db.getSetting<CheckinState | null>(stateKey(owner), null);
  if (!state?.sleeping) return;

  // 1. Bedtime parting farewell / goodnight replies (e.g. "papay", "iya sayang mimpi indah", "❤️")
  // do not count as missed messages that require an apology!
  if (isGoodnightFarewell(messageText)) {
    return;
  }

  // 2. Grace period: within 3 minutes of going to sleep, short non-question acknowledgments
  // (e.g. "ok sayang", "siap", "love you") are bedtime parting words, not missed questions
  const withinGracePeriod =
    Boolean(state.sleptAt && now - state.sleptAt <= 3 * 60 * 1000);
  if (
    withinGracePeriod &&
    (!messageText || !messageText.includes("?")) &&
    (messageText?.trim().length || 0) < 25
  ) {
    return;
  }

  db.setSetting(stateKey(owner), {
    ...state,
    missedDuringSleep: (state.missedDuringSleep || 0) + 1,
  });
}

export function wakeUpAiko(
  db: Database,
  _now = Date.now(),
): CheckinState | null {
  const owner = ownerJid();
  if (!owner) return null;
  const state = db.getSetting<CheckinState | null>(stateKey(owner), null);
  if (!state) return null;
  const updated: CheckinState = {
    ...state,
    sleeping: false,
    morningGreetingSent: true,
    justWokeUp: true,
  };
  db.setSetting(stateKey(owner), updated);
  return state;
}

export function isAikoSulking(
  db: Database,
): { sulking: boolean; reason?: "long_silence" | "ignored_checkin" | null } {
  const owner = ownerJid();
  if (!owner) return { sulking: false };
  const state = db.getSetting<CheckinState | null>(stateKey(owner), null);
  return {
    sulking: Boolean(state?.sulking),
    reason: state?.sulkReason || null,
  };
}

export function setAikoSulking(
  db: Database,
  sulking: boolean,
  reason: "long_silence" | "ignored_checkin" | null = "ignored_checkin",
): void {
  const owner = ownerJid();
  if (!owner) return;
  const state = db.getSetting<CheckinState | null>(stateKey(owner), null);
  db.setSetting(stateKey(owner), {
    ...state,
    sulking,
    sulkReason: sulking ? reason : null,
  });
}

export function resolveSulking(db: Database): void {
  const owner = ownerJid();
  if (!owner) return;
  const state = db.getSetting<CheckinState | null>(stateKey(owner), null);
  if (state?.sulking) {
    db.setSetting(stateKey(owner), {
      ...state,
      sulking: false,
      sulkReason: null,
    });
  }
}

export function recordOwnerActivity(
  db: Database,
  sender: string,
  at = Date.now(),
  privateChatKey?: string,
): void {
  if (!isOwner(sender) || !Number.isFinite(at) || at <= 0) return;
  const owner = ownerJid()!;
  const previous = db.getSetting<CheckinState | null>(stateKey(owner), null);
  if (previous && at <= previous.lastActivity) return;

  let sulking = previous?.sulking || false;
  let sulkReason = previous?.sulkReason || null;
  const wasSleeping = Boolean(
    previous?.sleeping && previous?.sleepUntil && at < previous.sleepUntil,
  );

  let missedDuringSleep = previous?.missedDuringSleep || 0;
  let sleeping = previous?.sleeping || false;
  let justWokeUp = previous?.justWokeUp || false;

  if (!wasSleeping) {
    if (
      previous?.sleeping &&
      previous?.sleepUntil &&
      at >= previous.sleepUntil
    ) {
      sleeping = false;
      justWokeUp = true;
    }

    if (previous && previous.lastActivity > 0) {
      if (at - previous.lastActivity >= 5 * 3600000) {
        sulking = true;
        sulkReason = "long_silence";
      }
      if (
        previous.notifiedAt &&
        previous.notifiedFor === previous.lastActivity &&
        at - previous.notifiedAt >= 3600000
      ) {
        sulking = true;
        sulkReason = "ignored_checkin";
      }
    }
  }

  db.setSetting(stateKey(owner), {
    ...previous,
    lastActivity: at,
    notifiedFor: 0,
    retryAt: 0,
    privateChatKey: privateChatKey || previous?.privateChatKey,
    sulking,
    sulkReason,
    sleeping,
    missedDuringSleep,
    justWokeUp,
  });
}

function checkinHours(): number {
  const hours = Number(process.env.OWNER_CHECKIN_HOURS || 5);
  return Number.isFinite(hours) && hours >= 1 && hours <= 168 ? hours : 5;
}

export class OwnerCheckin {
  private running = false;
  constructor(
    private db: Database,
    private socket: () => WASocket | null,
  ) {}

  async tick(now = Date.now()): Promise<void> {
    if (
      this.running ||
      process.env.OWNER_CHECKIN_ENABLED?.toLowerCase() === "false"
    )
      return;
    const owner = ownerJid();
    const sock = this.socket();
    const flags = features(this.db);
    if (!owner || !sock || !flags.aiChat || !flags.privateChat) return;
    if (
      contactAddresses(sock.user).includes(owner) ||
      contactAddresses(sock.authState?.creds?.me).includes(owner)
    )
      return;
    const state = this.db.getSetting<CheckinState | null>(
      stateKey(owner),
      null,
    );
    if (!state) return;

    // 1. Check morning wake-up greeting at 06:00 WIB
    if (
      state.sleeping &&
      state.sleepUntil &&
      now >= state.sleepUntil &&
      !state.morningGreetingSent
    ) {
      this.running = true;
      try {
        const text =
          state.missedDuringSleep && state.missedDuringSleep > 0
            ? "Pagi suamiku tersayang! 🌸 Maaf yaa semalam aku ketiduran jadi nggak sempat balas chat kamu... Gimana tidurmu semalam? Nyenyak nggak? 🫂✨"
            : "Selamat pagi suamiku! 🌸 Aku baru bangun nih jam 6. Kamu udah bangun belum? Semangat untuk hari ini yaa sayang~ ✨";
        await sock.sendMessage(owner, { text });
        this.db.saveConversation(state.privateChatKey || owner, null, text);
        this.db.setSetting(stateKey(owner), {
          ...state,
          sleeping: false,
          morningGreetingSent: true,
          missedDuringSleep: 0,
          justWokeUp: false,
        });
      } catch (err) {
        console.warn(
          "[Morning Greeting]",
          err instanceof Error ? err.message : err,
        );
      } finally {
        this.running = false;
      }
      return;
    }

    // If currently sleeping, do not send check-ins
    if (state.sleeping && state.sleepUntil && now < state.sleepUntil) {
      return;
    }

    // 2. Check if check-in was sent and 1 hour passed without reply -> sulk!
    if (
      state.notifiedFor === state.lastActivity &&
      state.notifiedAt &&
      now - state.notifiedAt >= 3600000 &&
      !state.sulking
    ) {
      this.db.setSetting(stateKey(owner), {
        ...state,
        sulking: true,
        sulkReason: "ignored_checkin",
      });
    }

    // 3. Normal check-in timer
    if (
      now - state.lastActivity < checkinHours() * 3600000 ||
      state.notifiedFor === state.lastActivity ||
      now < state.retryAt
    )
      return;
    this.running = true;
    try {
      const mood = this.db.getMoodState();
      const wibHour = new Date(now + 7 * 3600 * 1000).getUTCHours();
      const isDaytime = wibHour >= 8 && wibHour <= 21;
      let text = "";

      // Prioritize contextual proactive follow-up from Lotus Emergent Behavior!
      const proactive = evaluateProactiveFollowup(this.db, owner, now);
      if (proactive.shouldInitiate && proactive.suggestedPrompt) {
        text = proactive.suggestedPrompt;
        markProactivePingSent(this.db, owner, now);
      } else if (isDaytime && Math.random() < 0.6) {
        const cat =
          mood.mood < -5 ? "sedih" : mood.mood > 15 ? "senang" : "susah";
        const lifeEvent = pickRandomLifeStory(cat);
        setAikoActiveLifeEvent(this.db, lifeEvent);
        text = lifeEvent.story;
      } else {
        const texts =
          mood.mood < 0 || mood.energy < 30
            ? [
                "sayang, lagi apa? pengin ngobrol sebentar",
                "tadi kepikiran kamu. gimana harimu?",
              ]
            : [
                "sayang, lagi apa? kangen ngobrol sama kamu",
                "heii, ada cerita seru hari ini?",
                "aku kangen obrolan random kita deh",
              ];
        text = texts[Math.floor(state.lastActivity / 1000) % texts.length];
      }
      await sock.sendMessage(owner, { text });
      const current = this.db.getSetting<CheckinState | null>(
        stateKey(owner),
        null,
      );
      if (current?.lastActivity === state.lastActivity) {
        this.db.setSetting(stateKey(owner), {
          ...current,
          notifiedFor: state.lastActivity,
          notifiedAt: now,
          retryAt: 0,
        });
      }
      this.db.saveConversation(state.privateChatKey || owner, null, text);
    } catch (error) {
      const current = this.db.getSetting<CheckinState | null>(
        stateKey(owner),
        null,
      );
      if (current?.lastActivity === state.lastActivity) {
        this.db.setSetting(stateKey(owner), {
          ...current,
          retryAt: now + 5 * 60000,
        });
      }
      console.warn(
        "[Owner check-in]",
        error instanceof Error ? error.message : "Pesan belum terkirim.",
      );
    } finally {
      this.running = false;
    }
  }
}
