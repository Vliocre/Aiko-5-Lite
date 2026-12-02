import { Contact, WASocket, jidNormalizedUser } from "@whiskeysockets/baileys";
import { Database } from "../db/database";
import { fetchMemberAvatarBuffer } from "./group-profile-card";
import { isReadableUsername, renderGroupMembershipCard } from "./group-welcome-card";
import { contactAddresses, extractLidPhonePairs } from "./identity";

export const DEFAULT_WELCOME_MESSAGE =
  "Selamat datang @{name} di {group}! Semoga betah dan saling sapa ya~ 🌸";

export const DEFAULT_LEAVE_MESSAGE =
  "Sampai jumpa @{name}, terima kasih sudah pernah bergabung di {group}~ 🌸";

export function isWelcomeEnabled(_db: Database, _groupId: string): boolean {
  return true;
}

export function setWelcomeEnabled(
  db: Database,
  groupId: string,
  _enabled: boolean,
): void {
  db.setSetting("welcome:" + groupId, true);
}

export function getWelcomeMessage(db: Database, groupId: string): string {
  return db.getSetting<string>("welcome-msg:" + groupId, DEFAULT_WELCOME_MESSAGE);
}

export function setWelcomeMessage(
  db: Database,
  groupId: string,
  message: string,
): void {
  db.setSetting("welcome-msg:" + groupId, message.trim());
}

export function getLeaveMessage(db: Database, groupId: string): string {
  return db.getSetting<string>("leave-msg:" + groupId, DEFAULT_LEAVE_MESSAGE);
}

export function setLeaveMessage(
  db: Database,
  groupId: string,
  message: string,
): void {
  db.setSetting("leave-msg:" + groupId, message.trim());
}

type SyncContactEntry = Partial<Contact> & {
  phoneNumber?: string | null;
};

/**
 * Persists WhatsApp contact display names & LID-phone mappings from Baileys contact sync events
 * (`messaging-history.set`, `contacts.upsert`, `contacts.update`) so Welcome/Leave cards display
 * real usernames instead of raw LID/phone numbers.
 */
export function rememberWhatsAppContacts(
  db: Database,
  contacts?: SyncContactEntry[] | null,
): void {
  if (!Array.isArray(contacts)) return;
  for (const pair of extractLidPhonePairs(contacts as any)) {
    db.saveLidPhoneAlias(pair.lid, pair.phoneJid);
  }
  for (const c of contacts) {
    const bestName = [c?.name, c?.notify, c?.verifiedName].find((n) => isReadableUsername(n));
    if (!bestName) continue;
    for (const addr of contactAddresses(c as any)) {
      db.saveContactDisplayName(addr, bestName);
    }
  }
}

/**
 * Populates `whatsapp_contacts` from existing local history and performs a one-time
 * Baileys `critical_unblock_low` app-state snapshot sync so every saved WhatsApp contact
 * (name + LID + phone JID) is available immediately for Welcome & Member Left cards.
 */
export async function syncSavedWhatsAppContacts(
  sock: WASocket,
  db: Database,
): Promise<void> {
  try {
    db.backfillContactDisplayNamesFromHistory();
  } catch {
    // non-critical local backfill
  }

  if (db.getSetting<boolean>("whatsapp_contacts:app_state_synced_v1", false)) {
    return;
  }
  const resyncFn = (sock as unknown as {
    resyncAppState?: (collections: string[], isInitialSync: boolean) => Promise<void>;
  }).resyncAppState;
  const keysStore = sock.authState?.keys;
  if (typeof resyncFn !== "function" || !keysStore || typeof keysStore.set !== "function") {
    return;
  }

  try {
    await keysStore.set({
      "app-state-sync-version": { critical_unblock_low: null },
    } as any);
    await resyncFn(["critical_unblock_low"], true);
    db.setSetting("whatsapp_contacts:app_state_synced_v1", true);
    console.log("[Welcome] Synced saved WhatsApp contacts from app state.");
  } catch (err) {
    console.warn(
      "[Welcome] Could not resync saved contacts from app state:",
      err instanceof Error ? err.message : err,
    );
  }
}

function normalizeParticipantId(entry: string | { id?: string }): string {
  if (typeof entry === "string") return entry;
  return typeof entry?.id === "string" ? entry.id : "";
}

type GroupMetaParticipant = Partial<Contact> & {
  phoneNumber?: string | null;
};

function resolveParticipantIdentity(
  db: Database,
  groupId: string,
  participantJid: string,
  metaParticipants?: GroupMetaParticipant[],
): { mentionTag: string; cardName: string | null; phoneJid: string | null; candidateJids: string[] } {
  const normalized = jidNormalizedUser(participantJid);
  const metaHit = Array.isArray(metaParticipants)
    ? metaParticipants.find((p) => contactAddresses(p as any).includes(normalized))
    : undefined;

  const metaAddrs = metaHit ? contactAddresses(metaHit as any) : [];
  const phoneFromMeta = metaAddrs.find((a) => a.endsWith("@s.whatsapp.net"));
  const resolvedPhone =
    phoneFromMeta ||
    (normalized.endsWith("@lid")
      ? db.resolveLidPhoneAlias(normalized) || undefined
      : normalized.endsWith("@s.whatsapp.net")
        ? normalized
        : undefined);

  // Put @s.whatsapp.net phone JID FIRST so Baileys profilePictureUrl succeeds reliably even when event passed @lid
  const candidateJids = Array.from(
    new Set([resolvedPhone, ...metaAddrs, normalized, participantJid].filter((v): v is string => Boolean(v))),
  );

  // Resolve username across user_profiles, synced whatsapp_contacts, cross-group activity, and group metadata
  const dbUsername = db.findKnownDisplayName(candidateJids, groupId);
  const metaUsername = metaHit
    ? [metaHit.name, metaHit.notify, metaHit.verifiedName].find((n) => isReadableUsername(n)) || null
    : null;
  const resolvedUsername = (dbUsername && isReadableUsername(dbUsername) ? dbUsername : null) || metaUsername;

  return {
    mentionTag: participantJid.split("@")[0] || (resolvedPhone || normalized).split("@")[0],
    cardName: resolvedUsername,
    phoneJid: resolvedPhone || null,
    candidateJids,
  };
}

/**
 * Handles group-participants.update event from Baileys:
 * ALWAYS sends Sakura Pixel-Art Welcome (`add`) and Member Left (`remove`/`leave`) cards automatically
 * with zero on/off switch required.
 */
export async function handleGroupParticipantsUpdate(
  sock: WASocket,
  db: Database,
  update: {
    id: string;
    participants: Array<string | { id?: string }>;
    action: string;
  },
): Promise<boolean> {
  const { id: groupId, participants, action } = update;
  const isWelcome = action === "add";
  const isLeave = action === "remove" || action === "leave";

  if ((!isWelcome && !isLeave) || !participants.length) {
    return false;
  }

  try {
    let groupName = db.getGroupSettings(groupId)?.name || "Lincoln Family S4";
    let metaParticipants: GroupMetaParticipant[] | undefined;
    let memberCount: number | null = db.getGroupSettings(groupId)?.memberCount || null;
    try {
      const meta = await sock.groupMetadata(groupId);
      if (meta?.subject) groupName = meta.subject;
      if (Array.isArray(meta?.participants)) {
        metaParticipants = meta.participants as GroupMetaParticipant[];
        memberCount = metaParticipants.length;
        // Persist freshly discovered LID -> Phone pairs & contact names right away
        rememberWhatsAppContacts(db, metaParticipants);
        db.updateGroupSettings(groupId, { name: groupName, memberCount });
      }
    } catch {
      // Fallback to stored group name & count if metadata lookup fails
    }

    const template = isWelcome ? getWelcomeMessage(db, groupId) : getLeaveMessage(db, groupId);

    for (const rawParticipant of participants) {
      const participant = normalizeParticipantId(rawParticipant);
      if (!participant) continue;

      const { mentionTag, cardName, phoneJid, candidateJids } = resolveParticipantIdentity(
        db,
        groupId,
        participant,
        metaParticipants,
      );

      const text = template
        .replace(/\{name\}/g, mentionTag)
        .replace(/\{group\}/g, groupName);

      try {
        const avatarBuffer = await fetchMemberAvatarBuffer(sock, candidateJids);
        const cardPng = await renderGroupMembershipCard({
          kind: isWelcome ? "welcome" : "leave",
          groupName,
          memberName: cardName,
          memberPhoneJid: phoneJid,
          memberCount,
          avatarBuffer,
        });
        await sock.sendMessage(groupId, {
          image: cardPng,
          caption: text,
          mentions: [participant],
        });
      } catch (cardErr) {
        console.warn(
          `[Welcome] Visual ${action} card failed in ${groupId}, falling back to text:`,
          cardErr instanceof Error ? cardErr.message : cardErr,
        );
        await sock.sendMessage(groupId, {
          text,
          mentions: [participant],
        });
      }
    }

    return true;
  } catch (error) {
    console.error(
      `[Welcome] Failed to send ${action} notice in ${groupId}:`,
      error instanceof Error ? error.message : error,
    );
    return false;
  }
}
