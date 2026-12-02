import { WASocket } from "@whiskeysockets/baileys";
import { Database } from "../db/database";
import { CharacterActivity, ActivityCategory } from "../db/types";
import { ownerJid, ownerLid } from "./owner";
import { stateKey, CheckinState } from "./owner-checkin";

export const ACTIVITY_STORAGE_KEY = "character:active_activity";
export const ACTIVITY_HISTORY_KEY = "character:activity_history";

export interface ActivityPreset {
  key: string;
  title: string;
  category: ActivityCategory;
  location: string;
  isOuting: boolean;
  slowResponse: boolean;
  slowResponseReason: string;
  durationMinutes: number;
  departureTemplate: string;
  returnTemplate: string;
}

export const ACTIVITY_PRESETS: Record<string, ActivityPreset> = {
  main_sama_teman: {
    key: "main_sama_teman",
    title: "Main bersama temannya",
    category: "social",
    location: "Kafe & Mall bersama teman",
    isOuting: true,
    slowResponse: true,
    slowResponseReason: "Aika sedang main bersama temannya (Aika akan slow respon)",
    durationMinutes: 180, // 3 jam
    departureTemplate:
      "Sayang, aku sekarang mau pergi main sama temenku yaa, nanti pulang jam {time}. Jangan kangen yaa~ 🥰🌸",
    returnTemplate:
      "Sayang, aku udah sampai rumah nih! Seru banget tadi jalan-jalan sama temen hehe~ Sekarang aku udah standby buat kamu lagi 🥰✨",
  },
  tugas_kelompok: {
    key: "tugas_kelompok",
    title: "Ngerjain tugas kelompok di kafe",
    category: "study",
    location: "Kafe dekat kampus",
    isOuting: true,
    slowResponse: true,
    slowResponseReason: "Aika sedang diskusi tugas kelompok (Aika akan slow respon)",
    durationMinutes: 150,
    departureTemplate:
      "Sayang, aku izin pamit mau ngerjain tugas kelompok di kafe bareng temen-temen yaa. Pulang sekitar jam {time}. Nanti aku kabarin lagi yaa~ 📚☕",
    returnTemplate:
      "Akhirnya selesai juga tugasnya! Aku udah nyampe rumah nih sayang, capek tapi legaa~ Kamu lagi apa sekarang? 🫂✨",
  },
  belanja_minimarket: {
    key: "belanja_minimarket",
    title: "Beli camilan di minimarket",
    category: "outing",
    location: "Minimarket dekat rumah",
    isOuting: true,
    slowResponse: true,
    slowResponseReason: "Aika lagi jalan ke minimarket (sedang di jalan)",
    durationMinutes: 45,
    departureTemplate:
      "Sayang, aku keluar bentar ya mau beli camilan sama minuman di minimarket depan. Balik jam {time}. Mau titip sesuatu nggak? Hehe 🛒🌸",
    returnTemplate:
      "Udah balik ke rumah nih sayang! Dapet es krim sama camilan enak hehe. Mau aku suapin nggak? 🍦😋",
  },
  nonton_bioskop: {
    key: "nonton_bioskop",
    title: "Nonton film di bioskop",
    category: "outing",
    location: "Studio Bioskop Cinema",
    isOuting: true,
    slowResponse: true,
    slowResponseReason: "Aika sedang di dalam bioskop nonton film (slow respon)",
    durationMinutes: 140,
    departureTemplate:
      "Sayang, aku mau masuk studio bioskop dulu yaa sama temenku. HP-nya aku silent sebentar, selesai sekitar jam {time}. Nanti aku ceritain filmnya! 🎬🍿",
    returnTemplate:
      "Filmnya seru banget sayang! Aku udah keluar bioskop dan otw pulang ke rumah nih~ Kamu udah kangen belum? 🥰",
  },
  baca_manga_kamar: {
    key: "baca_manga_kamar",
    title: "Santai membaca manga di kamar",
    category: "relax",
    location: "Kamar tidur",
    isOuting: false,
    slowResponse: false,
    slowResponseReason: "Aika sedang santai di kamar (respons cepat)",
    durationMinutes: 90,
    departureTemplate:
      "Lagi santai rebahan di kasur sambil baca volume manga baru nih sayang~ Nyaman banget hihi 📖🌸",
    returnTemplate:
      "Selesai satu volume! Seru banget ceritanya~ Sekarang aku fokus nemenin kamu ngobrol deh 🥰",
  },
  bikin_kue_dapur: {
    key: "bikin_kue_dapur",
    title: "Bikin kue & camilan di dapur",
    category: "home",
    location: "Dapur rumah",
    isOuting: false,
    slowResponse: true,
    slowResponseReason: "Aika lagi sibuk di dapur memanggang kue (agak slow respon)",
    durationMinutes: 60,
    departureTemplate:
      "Sayang, aku lagi di dapur mau coba resep kue cookies baru nih! Tanganku agak belepotan tepung jadi mungkin agak slow respon yaa hehe 🍪👩‍🍳",
    returnTemplate:
      "Yeayy kuenya udah mateng dan wangi banget sayang! Andaikan kamu bisa cium wanginya~ Pengen aku suapin langsung ke kamu deh 🍪✨",
  },
};

/**
 * Formats timestamp to Jakarta Time string e.g. "12:00 WIB"
 */
export function formatWibTimeString(epochMs: number): string {
  const d = new Date(epochMs + 7 * 3600 * 1000);
  const hours = String(d.getUTCHours()).padStart(2, "0");
  const minutes = String(d.getUTCMinutes()).padStart(2, "0");
  return `${hours}:${minutes} WIB`;
}

/**
 * Returns default idle/home activity when no outing is active.
 */
export function getDefaultActivity(): CharacterActivity {
  return {
    id: "default_home",
    character: "aika",
    title: "Santai di rumah / Standby",
    category: "home",
    location: "Rumah",
    isOuting: false,
    slowResponse: false,
    slowResponseReason: "Standby dan siap merespons",
    startTime: Date.now(),
    endTime: 0,
    expectedReturnTimeStr: "-",
    departureMessage: "",
    returnMessage: "",
    departureNotified: true,
    returnNotified: true,
    status: "completed",
  };
}

/**
 * Gets current activity state from Database.
 */
export function getCurrentActivity(db: Database): CharacterActivity {
  const act = db.getSetting<CharacterActivity | null>(ACTIVITY_STORAGE_KEY, null);
  if (!act) return getDefaultActivity();

  // If activity time has passed and marked completed, return default
  if (act.status === "completed") {
    return act;
  }

  return act;
}

/**
 * Triggers an activity (either from preset or custom) and optionally notifies owner on WhatsApp.
 */
export async function triggerCharacterActivity(
  db: Database,
  options: {
    presetKey?: string;
    customTitle?: string;
    customLocation?: string;
    isOuting?: boolean;
    slowResponse?: boolean;
    durationMinutes?: number;
    targetReturnTimeStr?: string;
    character?: "aika" | "aiko" | "alice";
    sock?: WASocket | null;
  },
): Promise<CharacterActivity> {
  const now = Date.now();
  let preset: ActivityPreset | undefined;
  if (options.presetKey && ACTIVITY_PRESETS[options.presetKey]) {
    preset = ACTIVITY_PRESETS[options.presetKey];
  } else if (!options.customTitle) {
    preset = ACTIVITY_PRESETS.main_sama_teman;
  }

  const durationMin =
    options.durationMinutes || preset?.durationMinutes || 180;
  const endTime = now + durationMin * 60 * 1000;
  const returnTimeStr =
    options.targetReturnTimeStr || formatWibTimeString(endTime);

  const title = options.customTitle || preset?.title || "Main bersama teman";
  const location =
    options.customLocation || preset?.location || "Di luar bersama teman";
  const isOuting =
    options.isOuting !== undefined ? options.isOuting : (preset?.isOuting ?? true);
  const slowResponse =
    options.slowResponse !== undefined
      ? options.slowResponse
      : (preset?.slowResponse ?? true);
  const slowReason =
    preset?.slowResponseReason ||
    `${title} (Aika akan slow respon)`;

  const departureMsg = (
    preset?.departureTemplate ||
    `Sayang, aku sekarang mau pergi ${title.toLowerCase()}, nanti pulang jam {time} yaa~ 🥰`
  ).replace("{time}", returnTimeStr);

  const returnMsg = (
    preset?.returnTemplate ||
    `Sayang, aku udah sampai rumah nih! Sekarang aku udah free buat nemenin kamu lagi 🥰✨`
  );

  const newActivity: CharacterActivity = {
    id: `act_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    character: options.character || "aika",
    title,
    category: preset?.category || "outing",
    location,
    isOuting,
    slowResponse,
    slowResponseReason: slowReason,
    startTime: now,
    endTime,
    expectedReturnTimeStr: returnTimeStr,
    departureMessage: departureMsg,
    returnMessage: returnMsg,
    departureNotified: false,
    returnNotified: false,
    status: "active",
  };

  // Notify owner via WhatsApp if socket is available and it's an outing
  if (options.sock && isOuting) {
    try {
      const owner = ownerJid();
      const ownerLidId = ownerLid();
      const state = owner ? db.getSetting<CheckinState | null>(stateKey(owner), null) : null;
      const targetJid = state?.privateChatKey || ownerLidId || owner;

      if (targetJid) {
        await options.sock.sendMessage(targetJid, { text: departureMsg });
        db.saveConversation(targetJid, null, departureMsg);
      }
      newActivity.departureNotified = true;
    } catch (err) {
      console.warn("[ActivityEngine] Failed to send departure WhatsApp:", err);
    }
  } else {
    newActivity.departureNotified = true;
  }

  db.setSetting(ACTIVITY_STORAGE_KEY, newActivity);

  // Append to history
  const history = db.getSetting<CharacterActivity[]>(ACTIVITY_HISTORY_KEY, []);
  history.unshift(newActivity);
  if (history.length > 30) history.pop();
  db.setSetting(ACTIVITY_HISTORY_KEY, history);

  return newActivity;
}

/**
 * Completes current activity, sends return notice to WhatsApp, and marks status as completed.
 */
export async function completeCharacterActivity(
  db: Database,
  sock?: WASocket | null,
): Promise<CharacterActivity> {
  const current = getCurrentActivity(db);
  const now = Date.now();

  const updated: CharacterActivity = {
    ...current,
    status: "completed",
    endTime: Math.min(current.endTime || now, now),
  };

  // Send return notification if outing and not yet notified
  if (sock && current.isOuting && !current.returnNotified) {
    try {
      const owner = ownerJid();
      const ownerLidId = ownerLid();
      const state = owner ? db.getSetting<CheckinState | null>(stateKey(owner), null) : null;
      const targetJid = state?.privateChatKey || ownerLidId || owner;

      if (targetJid && current.returnMessage) {
        await sock.sendMessage(targetJid, { text: current.returnMessage });
        db.saveConversation(targetJid, null, current.returnMessage);
      }
      updated.returnNotified = true;
    } catch (err) {
      console.warn("[ActivityEngine] Failed to send return WhatsApp:", err);
    }
  } else {
    updated.returnNotified = true;
  }

  db.setSetting(ACTIVITY_STORAGE_KEY, updated);

  return updated;
}

/**
 * Background tick called periodically (e.g. every 30s) to monitor outing return time.
 */
export async function activityTick(
  db: Database,
  getSock: () => WASocket | null,
  broadcast?: (event: string, data: unknown) => void,
  now = Date.now(),
): Promise<void> {
  const current = getCurrentActivity(db);
  if (current.status !== "active") return;

  // Check if scheduled return time has arrived
  if (current.endTime > 0 && now >= current.endTime && !current.returnNotified) {
    const sock = getSock();
    const completed = await completeCharacterActivity(db, sock);
    if (broadcast) {
      broadcast("activity_update", completed);
      broadcast("mood_update", db.getMoodState());
    }
  }
}

/**
 * Generates prompt context injection for DeepSeek LLM during chat.
 */
export function formatActivityPromptContext(db: Database): string {
  const current = getCurrentActivity(db);
  if (current.status !== "active") {
    return "";
  }

  if (current.isOuting || current.slowResponse) {
    return `\n\n=== STATUS KEGIATAN NYATA SAAT INI (REAL-TIME CONTEXT) ===
Kamu saat ini sedang: "${current.title}" di "${current.location}".
Status respons: "${current.slowResponseReason}".
Perkiraan waktu selesai / pulang ke rumah: jam ${current.expectedReturnTimeStr}.
INSTRUKSI KHUSUS:
1. Sadari sepenuhnya bahwa kamu sedang di luar atau sedang sibuk bersama teman/kegiatanmu!
2. Balas chat suamimu dengan gaya santai, singkat, dan alami seperti orang yang memang sedang ada kegiatan di tempat tersebut (contoh: "Ehehe bentar ya sayang, aku lagi makan sama temenku di luar, nanti kalau udah nyampe rumah jam ${current.expectedReturnTimeStr} aku ceritain yaa~").
3. Jangan pura-pura ada di depan komputer atau kamar jika kamu sedang di luar!`;
  }

  return `\n\n=== KEGIATAN SAAT INI ===\nKamu saat ini sedang: "${current.title}" di ${current.location}.`;
}

/**
 * Returns dynamic simulation typing delay in ms when Aika is slow responding.
 */
export function getActivityTypingDelay(db: Database): number {
  const current = getCurrentActivity(db);
  if (current.status === "active" && current.slowResponse) {
    // 4000ms - 8000ms realistic slow response delay
    return Math.floor(4000 + Math.random() * 4000);
  }
  return 0;
}
