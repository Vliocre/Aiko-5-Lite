import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { WASocket } from "@whiskeysockets/baileys";
import { Database } from "../db/database";
import { imageToSticker } from "./sticker";

const DAGET_STICKER_SETTING_KEY = "daget:sticker_path";
const DAGET_STICKER_FILENAME = "daget-sticker.webp";

export interface DagetAssetPreset {
  id: string;
  label: string;
  filePath: string;
}

export function resolveBackendAssetsDir(): string {
  const candidates = [
    path.resolve(__dirname, "../../assets"),
    path.resolve(process.cwd(), "assets"),
    path.resolve(process.cwd(), "backend/assets"),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(dir)) return dir;
  }
  fs.mkdirSync(candidates[0], { recursive: true });
  return candidates[0];
}

export function getDefaultDagetStickerPath(): string {
  return path.join(process.env.DAGET_STICKER_DIR || resolveBackendAssetsDir(), DAGET_STICKER_FILENAME);
}

export function getDagetStickerPath(db: Database): string | null {
  const saved = db.getSetting<string | null>(DAGET_STICKER_SETTING_KEY, null);
  if (saved && fs.existsSync(saved)) return saved;
  const defaultPath = getDefaultDagetStickerPath();
  if (fs.existsSync(defaultPath)) return defaultPath;
  return null;
}

export async function loadDagetStickerBuffer(db: Database): Promise<Buffer | null> {
  const stickerPath = getDagetStickerPath(db);
  if (!stickerPath) return null;
  try {
    const buf = await fsp.readFile(stickerPath);
    return buf.length > 0 ? buf : null;
  } catch {
    return null;
  }
}

export async function saveDagetStickerFromBuffer(
  db: Database,
  rawBuffer: Buffer,
  alreadyWebpSticker = false,
): Promise<{ path: string; sizeBytes: number }> {
  if (!rawBuffer || rawBuffer.length === 0 || rawBuffer.length > 15 * 1024 * 1024) {
    throw new Error("Ukuran stiker harus antara 1 KB sampai 15 MB.");
  }

  // If raw buffer is already a valid RIFF/WEBP sticker (e.g. from WA reply), keep it directly; otherwise convert to 512x512 WebP sticker
  const isRiffWebp =
    rawBuffer.length > 12 &&
    rawBuffer.subarray(0, 4).toString("ascii") === "RIFF" &&
    rawBuffer.subarray(8, 12).toString("ascii") === "WEBP";

  const finalWebp = alreadyWebpSticker && isRiffWebp
    ? rawBuffer
    : await imageToSticker(rawBuffer);

  const outPath = getDefaultDagetStickerPath();
  await fsp.mkdir(path.dirname(outPath), { recursive: true });
  const temp = outPath + "." + randomUUID();
  try {
    await fsp.writeFile(temp, finalWebp);
    await fsp.rename(temp, outPath);
  } finally {
    await fsp.rm(temp, { force: true });
  }
  db.setSetting(DAGET_STICKER_SETTING_KEY, outPath);
  return { path: outPath, sizeBytes: finalWebp.length };
}

export async function clearDagetSticker(db: Database): Promise<void> {
  const current = getDagetStickerPath(db);
  db.deleteSetting(DAGET_STICKER_SETTING_KEY);
  const defaultPath = getDefaultDagetStickerPath();
  if (current && current === defaultPath && fs.existsSync(defaultPath)) {
    await fsp.unlink(defaultPath).catch(() => {});
  }
}

/**
 * Lists built-in Aiko / AIKO.OS image assets that can be selected as the `.daget` sticker.
 */
export function listAvailableAikoStickerAssets(): DagetAssetPreset[] {
  const repoRoot = path.resolve(resolveBackendAssetsDir(), "../..");
  const candidateFiles: Array<{ id: string; label: string; rel: string }> = [
    { id: "aiko-menu", label: "Aiko Menu Banner", rel: "backend/assets/aiko-menu.jpg" },
  ];

  const found: DagetAssetPreset[] = [];
  for (const item of candidateFiles) {
    const abs = path.resolve(repoRoot, item.rel);
    if (fs.existsSync(abs)) {
      found.push({ id: item.id, label: item.label, filePath: abs });
    }
  }
  return found;
}

export function validateDagetLinks(rawLinks: string[]): string[] {
  const cleaned = rawLinks
    .flatMap((entry) => String(entry || "").split(/[\r\n,]+/))
    .map((s) => s.trim())
    .filter(Boolean);

  const valid: string[] = [];
  for (const candidate of cleaned) {
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol === "https:") {
        valid.push(parsed.toString());
      }
    } catch {
      // ignore invalid url
    }
  }
  return valid;
}

/**
 * Handles the `.daget` command in WhatsApp groups (allowed for both regular members and admins):
 * 1. Atomically claims a slot in SQLite (anti-race-condition, 1 claim per person per campaign).
 * 2. Sends the DANA Kaget link via Private Message (DM) first; rolls back slot if DM delivery fails.
 * 3. Announces successful claim `(slot/max)` in the group and sends the configured `.daget` sticker.
 */
export async function handleDagetClaimCommand(
  sock: WASocket,
  db: Database,
  input: {
    chatId: string;
    senderId: string;
    verifiedSender: string;
    senderName: string;
    replyOptions?: { quoted: any };
  },
): Promise<{ status: string; slotNumber?: number; maxSlots?: number }> {
  const claimKey = input.verifiedSender || input.senderId;
  const attempt = db.claimDagetSlot(input.chatId, claimKey, input.senderName);

  if (attempt.status === "none") {
    await sock.sendMessage(
      input.chatId,
      { text: "Maaf, dana kaget belum tersedia." },
      input.replyOptions,
    );
    return { status: "none" };
  }

  if (attempt.status === "exhausted") {
    await sock.sendMessage(
      input.chatId,
      {
        text: `Maaf, kuota ${attempt.title} sesi ini sudah habis (${attempt.maxSlots}/${attempt.maxSlots}). Tunggu sesi berikutnya ya.`,
      },
      input.replyOptions,
    );
    return { status: "exhausted" };
  }

  if (attempt.status === "already_claimed") {
    await sock.sendMessage(
      input.chatId,
      {
        text: `Kamu sudah pernah klaim ${attempt.title} di sesi ini ya (slot ${attempt.slotNumber}/${attempt.maxSlots}).`,
      },
      input.replyOptions,
    );
    return { status: "already_claimed" };
  }

  // Send link via Private Message (DM) FIRST so a failed DM rolls back the slot cleanly
  const dmJid = input.verifiedSender.includes("@") ? input.verifiedSender : input.senderId;
  try {
    await sock.sendMessage(dmJid, {
      text: [
        `*${attempt.title} Berhasil Diklaim (${attempt.slotNumber}/${attempt.maxSlots})*`,
        "",
        "Ini link Dana Kaget kamu:",
        attempt.link,
        "",
        "Langsung dibuka ya sebelum kuota dari DANA-nya habis.",
      ].join("\n"),
    });
  } catch (dmErr) {
    console.warn("[Daget] DM failed, rolling back slot:", dmErr);
    db.rollbackDagetClaim(attempt.campaignId, claimKey);
    await sock.sendMessage(
      input.chatId,
      {
        text: "Gagal mengirim link ke chat pribadimu (slot belum terpakai). Coba chat pribadi nomor Aiko dulu sekali lalu ketik `.daget` lagi ya.",
      },
      input.replyOptions,
    );
    return { status: "dm_failed" };
  }

  const mentionJid = input.senderId.includes("@") ? input.senderId : dmJid;
  const mentionTag = `@${mentionJid.split("@")[0]}`;
  const isLastSlot = attempt.slotNumber >= attempt.maxSlots;

  await sock.sendMessage(
    input.chatId,
    {
      text: `Dana kaget berhasil diklaim oleh ${mentionTag} (${attempt.slotNumber}/${attempt.maxSlots})! Link sudah dikirim ke chat pribadi ya.${
        isLastSlot ? "\nSlot dana kaget sesi ini sudah habis." : ""
      }`,
      mentions: [mentionJid],
    },
    input.replyOptions,
  );

  // Send custom configured `.daget` sticker in the group
  const stickerBuf = await loadDagetStickerBuffer(db);
  if (stickerBuf) {
    try {
      await sock.sendMessage(input.chatId, { sticker: stickerBuf });
    } catch (err) {
      console.warn("[Daget] Sticker send failed:", err);
    }
  }

  return {
    status: "claimed",
    slotNumber: attempt.slotNumber,
    maxSlots: attempt.maxSlots,
  };
}
