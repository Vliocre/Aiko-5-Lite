import { suspendWarnMember } from "./group-suspension";
import { proto, WASocket } from "@whiskeysockets/baileys";
import { Database } from "../db/database";
import { maxWarnings } from "./group-commands";

export type AntiLinkMode = "warn" | "delete" | "kick";

export function containsLink(text: string): boolean {
  if (!text) return false;
  const linkRegex =
    /(?:https?:\/\/|www\.)[^\s]+|chat\.whatsapp\.com\/[A-Za-z0-9_-]+|wa\.me\/(?:\+?[0-9]+)/i;
  return linkRegex.test(text);
}

export function isAntiLinkEnabled(db: Database, groupId: string): boolean {
  return db.getSetting<boolean>("antilink:" + groupId, false);
}

export function setAntiLinkEnabled(
  db: Database,
  groupId: string,
  enabled: boolean,
): void {
  db.setSetting("antilink:" + groupId, enabled);
}

export function getAntiLinkMode(db: Database, groupId: string): AntiLinkMode {
  return db.getSetting<AntiLinkMode>("antilink-mode:" + groupId, "warn");
}

export function setAntiLinkMode(
  db: Database,
  groupId: string,
  mode: AntiLinkMode,
): void {
  db.setSetting("antilink-mode:" + groupId, mode);
}

export interface AntiLinkResult {
  handled: boolean;
  action: "none" | "deleted" | "warned" | "kicked" | "allowed";
}

/**
 * Grants 1 or more temporary link-posting passes to a group member.
 */
export function grantLinkPass(
  db: Database,
  groupId: string,
  userId: string,
  count = 1,
): number {
  const key = `linkpass:${groupId}:${userId}`;
  const current = db.getSetting<number>(key, 0);
  const updated = current + count;
  db.setSetting(key, updated);
  return updated;
}

/**
 * Gets remaining link passes for a group member.
 */
export function getLinkPasses(
  db: Database,
  groupId: string,
  userId: string,
): number {
  return db.getSetting<number>(`linkpass:${groupId}:${userId}`, 0);
}

/**
 * Consumes 1 link pass for a group member. Returns true if a pass was used.
 */
export function consumeLinkPass(
  db: Database,
  groupId: string,
  userId: string,
): boolean {
  const key = `linkpass:${groupId}:${userId}`;
  const current = db.getSetting<number>(key, 0);
  if (current <= 0) return false;
  if (current <= 1) {
    db.deleteSetting(key);
  } else {
    db.setSetting(key, current - 1);
  }
  return true;
}

/**
 * Revokes all link passes for a group member.
 */
export function revokeLinkPass(
  db: Database,
  groupId: string,
  userId: string,
): void {
  db.deleteSetting(`linkpass:${groupId}:${userId}`);
}

/**
 * Checks and handles anti-link enforcement in group messages.
 */
export async function processAntiLink(
  sock: WASocket,
  db: Database,
  chatId: string,
  senderId: string,
  messageText: string,
  messageKey: proto.IMessageKey,
  isSenderAdmin: boolean,
  isBotAdmin: boolean,
): Promise<AntiLinkResult> {
  if (!isAntiLinkEnabled(db, chatId)) {
    return { handled: false, action: "none" };
  }

  if (!containsLink(messageText)) {
    return { handled: false, action: "none" };
  }

  // Admins and owners are exempt from anti-link
  if (isSenderAdmin) {
    return { handled: false, action: "none" };
  }

  const cleanPhone = senderId.split("@")[0];

  // Check if member was granted a one-time link pass by an admin
  if (consumeLinkPass(db, chatId, senderId)) {
    return { handled: true, action: "allowed" };
  }

  const mode = getAntiLinkMode(db, chatId);

  // 1. Delete message if bot is admin
  if (isBotAdmin && messageKey) {
    try {
      await sock.sendMessage(chatId, { delete: messageKey });
    } catch (err) {
      console.warn("[AntiLink] Could not delete message:", err);
    }
  }

  // 2. Direct kick mode
  if (mode === "kick") {
    if (isBotAdmin) {
      try {
        await sock.groupParticipantsUpdate(chatId, [senderId], "remove");
        await sock.sendMessage(chatId, {
          text: `🚫 @${cleanPhone} dikeluarkan dari grup karena mengirim link terlarang!`,
          mentions: [senderId],
        });
        return { handled: true, action: "kicked" };
      } catch (err) {
        console.error("[AntiLink] Kick failed:", err);
      }
    }
    // Fallback to warn if kick failed or bot not admin
  }

  // 3. Delete only mode
  if (mode === "delete") {
    await sock.sendMessage(chatId, {
      text: `⚠️ Pesan dari @${cleanPhone} dihapus karena berisi tautan terlarang.`,
      mentions: [senderId],
    });
    return { handled: true, action: "deleted" };
  }

  // 4. Default: Warn mode
  const warnCount = db.incrementWarn(senderId, chatId);
  const max = maxWarnings(db, chatId);

  if (warnCount >= max && isBotAdmin) {
    try {
      await suspendWarnMember(sock, db, chatId, senderId);
      await sock.sendMessage(chatId, {
        text: `🚫 @${cleanPhone} telah mencapai batas maksimal peringatan (${max}/${max}) karena mengirim tautan terlarang dan dikeluarkan dari grup.`,
        mentions: [senderId],
      });
      return { handled: true, action: "kicked" };
    } catch (err) {
      console.error("[AntiLink] Auto-kick failed:", err);
    }
  }

  await sock.sendMessage(chatId, {
    text: `⚠️ *Peringatan Tautan Terlarang!*
@${cleanPhone} dilarang mengirim tautan di grup ini!
Peringatan: *${warnCount}/${max}* · Penalti EXP: *-15 poin* (Auto-kick saat mencapai ${max})`,
    mentions: [senderId],
  });

  return { handled: true, action: "warned" };
}
