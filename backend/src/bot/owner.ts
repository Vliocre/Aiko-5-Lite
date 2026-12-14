import { WASocket, jidNormalizedUser } from "@whiskeysockets/baileys";
import type { Database } from "../db/database";
import { contactAddresses, extractLidPhonePairs } from "./identity";

const allowedPhoneLookups = new WeakMap<WASocket, {
  configuration: string;
  expiresAt: number;
  result: Promise<Map<string, string>>;
}>();

export function ownerJid(value = process.env.OWNER_NUMBER || ""): string | undefined {
  const input = value.trim().replace(/@s\.whatsapp\.net$/, "");
  if (!/^\+?[\d\s()-]+$/.test(input)) return;
  let number = input.replace(/\D/g, "");
  if (number.startsWith("08")) number = "62" + number.slice(1);
  if (!/^[1-9]\d{7,14}$/.test(number)) return;
  return number + "@s.whatsapp.net";
}

export function ownerLid(value = process.env.OWNER_LID || ""): string | undefined {
  const input = value.trim();
  if (!input) return;
  if (input.endsWith("@lid")) return jidNormalizedUser(input);
  if (/^\d{10,25}$/.test(input)) return `${input}@lid`;
  return undefined;
}

export function isOwner(userId: string): boolean {
  if (!userId) return false;
  const normalized = jidNormalizedUser(userId);
  const configuredNumber = ownerJid();
  if (configuredNumber && normalized === configuredNumber) return true;
  const configuredLid = ownerLid();
  if (configuredLid && normalized === configuredLid) return true;
  return false;
}

export function isOwnerOnlyMode(db?: { getSetting: <T>(key: string, fallback: T) => T }): boolean {
  if (process.env.OWNER_ONLY_MODE === "true") return true;
  if (process.env.OWNER_ONLY_MODE === "false") return false;
  if (db && typeof db.getSetting === "function") {
    const setting = db.getSetting<boolean | null>("features:owner_only", null);
    if (setting !== null) return Boolean(setting);
  }
  const isTest =
    process.env.NODE_ENV === "test" ||
    process.env.AIKO_FAST_TEST === "1" ||
    process.execArgv.includes("--test") ||
    process.argv.some((a) => a.includes("test"));
  if (isTest) return false;
  return true;
}

export function isAllowedChatSender(userId: string): boolean {
  if (isOwner(userId)) return true;
  if (!userId) return false;
  const sender = jidNormalizedUser(userId);
  return (process.env.ALLOWED_CHAT_NUMBERS || "").split(",").some(number => {
    const allowed = ownerJid(number);
    return allowed !== undefined && sender === allowed;
  });
}

async function allowedPhoneForLid(sock: WASocket, sender: string): Promise<string | undefined> {
  const phones = [...new Set((process.env.ALLOWED_CHAT_NUMBERS || "")
    .split(",").map(number => ownerJid(number)).filter((phone): phone is string => Boolean(phone)))];
  const lidMapping = sock.signalRepository?.lidMapping;
  const hasLidStore = typeof lidMapping?.getLIDsForPNs === "function";
  const hasOnWhatsApp = typeof sock.onWhatsApp === "function";
  if (!phones.length || (!hasLidStore && !hasOnWhatsApp)) return;
  const configuration = phones.join(",");
  let lookup = allowedPhoneLookups.get(sock);
  if (!lookup || lookup.configuration !== configuration || lookup.expiresAt <= Date.now()) {
    const result = (async () => {
      const mapping = new Map<string, string>();
      try {
        // Baileys v7 resolves PN -> LID pairs through signalRepository.lidMapping.
        if (hasLidStore) {
          for (const pair of (await lidMapping.getLIDsForPNs(phones)) || []) {
            const phone = jidNormalizedUser(pair.pn);
            const lid = ownerLid(pair.lid);
            if (phones.includes(phone) && lid) mapping.set(lid, phone);
          }
        }
        // Fallback for older mocks/sockets where onWhatsApp still returns a server LID pair.
        if (!mapping.size && hasOnWhatsApp) {
          for (const contact of (await sock.onWhatsApp(...phones)) || []) {
            const phone = jidNormalizedUser(contact.jid);
            const rawLid = (contact as { lid?: unknown }).lid;
            const lid = typeof rawLid === "string" ? ownerLid(rawLid) : undefined;
            if (contact.exists === true && phones.includes(phone) && lid) mapping.set(lid, phone);
          }
        }
      } catch {
        // A failed lookup must not authorize an unknown sender.
      }
      return mapping;
    })();
    lookup = { configuration, expiresAt: Date.now() + 60_000, result };
    allowedPhoneLookups.set(sock, lookup);
  }
  return (await lookup.result).get(sender);
}

export async function senderPhone(
  sock: WASocket,
  senderId: string,
  groupId?: string,
  serverPhone?: string | null,
  db?: Database,
): Promise<string> {
  const sender = jidNormalizedUser(senderId);
  if (sender.endsWith("@s.whatsapp.net")) return sender;
  if (!sender.endsWith("@lid")) return sender;

  const rememberAlias = (phone: string): string => {
    if (db && phone.endsWith("@s.whatsapp.net")) {
      try {
        db.saveLidPhoneAlias(sender, phone);
        db.mergeAllLidDuplicatesForAlias(sender, phone);
      } catch {
        // non-critical alias persistence
      }
    }
    return phone;
  };

  if (serverPhone) {
    const phone = jidNormalizedUser(serverPhone);
    if (phone.endsWith("@s.whatsapp.net")) return rememberAlias(phone);
  }
  const configuredLid = ownerLid();
  const configuredPhone = ownerJid();
  if (configuredLid && configuredPhone && sender === configuredLid) {
    return rememberAlias(configuredPhone);
  }
  // Fast local alias cache lookup (avoids repeated groupMetadata calls & prevents LID/phone splits)
  if (db) {
    const cached = db.resolveLidPhoneAlias(sender);
    if (cached && cached.endsWith("@s.whatsapp.net")) {
      try {
        db.mergeAllLidDuplicatesForAlias(sender, cached);
      } catch {
        // ignore
      }
      return cached;
    }
  }
  if (groupId) {
    try {
      const metadata = await sock.groupMetadata(groupId);
      if (db && Array.isArray(metadata?.participants)) {
        for (const pair of extractLidPhonePairs(metadata.participants as any)) {
          db.saveLidPhoneAlias(pair.lid, pair.phoneJid);
          db.mergeAllLidDuplicatesForAlias(pair.lid, pair.phoneJid);
        }
      }
      const participant = metadata.participants.find(p => contactAddresses(p as any).includes(sender));
      const phone = contactAddresses(participant as any).find(id => id.endsWith("@s.whatsapp.net"));
      if (phone) return rememberAlias(phone);
    } catch {
      // Unresolved identity must never acquire owner privileges.
    }
  }
  const allowed = await allowedPhoneForLid(sock, sender);
  if (allowed) return rememberAlias(allowed);
  return sender;
}
