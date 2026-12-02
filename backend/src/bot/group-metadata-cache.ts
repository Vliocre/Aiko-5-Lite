import type { GroupMetadata, WASocket } from "@whiskeysockets/baileys";

export function isMetadataRateLimit(error: unknown): boolean {
  const value = error as { data?: unknown; message?: string; output?: { statusCode?: number } } | null;
  return value?.data === 429 || value?.output?.statusCode === 429 || value?.message === "rate-overlimit";
}

export function cacheGroupMetadata(sock: WASocket, clock = Date.now) {
  type Entry = { value?: GroupMetadata; expires: number; pending?: Promise<GroupMetadata> };
  const entries = new Map<string, Entry>();
  const fetch = sock.groupMetadata.bind(sock);
  let blockedUntil = 0;
  let blockedError: unknown;
  sock.groupMetadata = async groupId => {
    const cached = entries.get(groupId);
    if (cached?.value && cached.expires > clock()) return cached.value;
    if (cached?.pending) return cached.pending;
    if (clock() < blockedUntil) throw blockedError;
    const entry: Entry = { expires: 0 };
    entries.set(groupId, entry);
    if (entries.size > 500) entries.delete(entries.keys().next().value!);
    entry.pending = (async () => {
      try {
        const metadata = await fetch(groupId);
        if (entries.get(groupId) === entry) {
          entry.value = metadata;
          entry.expires = clock() + 60_000;
        }
        return metadata;
      } catch (error) {
        if (isMetadataRateLimit(error)) {
          blockedError = error;
          blockedUntil = clock() + 60_000;
          console.warn("[WhatsApp] Data grup dibatasi sementara. Menunggu 60 detik sebelum mencoba lagi.");
        }
        if (entries.get(groupId) === entry) entries.delete(groupId);
        throw error;
      } finally {
        entry.pending = undefined;
      }
    })();
    return entry.pending;
  };
  sock.ev.on("group-participants.update", ({ id }) => { entries.delete(id); });
  sock.ev.on("groups.update", updates => {
    for (const update of updates) if (update.id) entries.delete(update.id);
  });
}
