import { WASocket, jidNormalizedUser } from "@whiskeysockets/baileys";

export interface AddressableContact {
  id?: string | null;
  jid?: string | null;
  lid?: string | null;
  phoneNumber?: string | null;
}

export function contactAddresses(contact?: AddressableContact): string[] {
  return [contact?.id, contact?.jid, contact?.lid, contact?.phoneNumber]
    .filter((id): id is string => Boolean(id))
    .map((id) => jidNormalizedUser(id))
    .filter(Boolean);
}

/**
 * Extracts verified (lid -> @s.whatsapp.net) identity pairs from Baileys group participants.
 */
export function extractLidPhonePairs(
  participants?: Array<AddressableContact>,
): Array<{ lid: string; phoneJid: string }> {
  if (!Array.isArray(participants)) return [];
  const pairs: Array<{ lid: string; phoneJid: string }> = [];
  for (const p of participants) {
    const addrs = contactAddresses(p);
    const lid = addrs.find((a) => a.endsWith("@lid"));
    const phoneJid = addrs.find((a) => a.endsWith("@s.whatsapp.net"));
    if (lid && phoneJid) {
      pairs.push({ lid, phoneJid });
    }
  }
  return pairs;
}

export async function botAddresses(
  sock: WASocket,
  groupId: string,
  candidates: string[] = [],
): Promise<Set<string>> {
  const addresses = new Set([
    ...contactAddresses(sock.user),
    ...contactAddresses(sock.authState?.creds?.me),
  ]);
  if (
    !candidates.length ||
    candidates.some((id) => addresses.has(jidNormalizedUser(id)))
  )
    return addresses;
  // Older sessions may have only a phone ID. Resolve its paired LID from metadata.
  try {
    const metadata = await sock.groupMetadata(groupId);
    const ownParticipant = metadata.participants.find((participant) =>
      contactAddresses(participant).some((id) => addresses.has(id)),
    );
    contactAddresses(ownParticipant).forEach((id) => addresses.add(id));
  } catch {
    // Known account identities remain usable when metadata is unavailable.
  }
  return addresses;
}
