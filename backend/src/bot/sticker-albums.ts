import { jidNormalizedUser, normalizeMessageContent, proto } from "@whiskeysockets/baileys";

export function albumContent(message?: proto.IMessage | null): proto.IMessage | undefined {
  const content = normalizeMessageContent(message);
  if (content?.protocolMessage?.editedMessage) {
    const edited = normalizeMessageContent(content.protocolMessage.editedMessage);
    return edited?.associatedChildMessage?.message
      ? normalizeMessageContent(edited.associatedChildMessage.message)
      : edited;
  }
  return content?.associatedChildMessage?.message
    ? normalizeMessageContent(content.associatedChildMessage.message)
    : content;
}

function albumAssociation(message?: proto.IMessage | null): proto.IMessageAssociation | undefined {
  let layer = message;
  for (let depth = 0; layer && depth < 10; depth++) {
    if (layer.messageContextInfo?.messageAssociation) return layer.messageContextInfo.messageAssociation;
    layer = layer.associatedChildMessage?.message || layer.protocolMessage?.editedMessage ||
      layer.ephemeralMessage?.message || layer.viewOnceMessage?.message ||
      layer.documentWithCaptionMessage?.message || layer.viewOnceMessageV2?.message ||
      layer.viewOnceMessageV2Extension?.message || layer.editedMessage?.message;
  }
  return undefined;
}

interface AlbumEntry {
  chat: string; id: string; sender: string; parent?: string;
  content: proto.IMessage; at: number; sentAt: number;
}

interface AlbumStore {
  getSetting<T>(key: string, fallback: T): T;
  setSetting(key: string, value: unknown): void;
}

const ALBUM_CACHE_KEY = "sticker:albums:v1";

// Keep download descriptors across reconnects; image data is downloaded on demand.
export class StickerAlbums {
  private entries = new Map<string, AlbumEntry>();
  private ownAddresses: Set<string>;

  constructor(private clock = Date.now, private store?: AlbumStore, ownAddresses: string[] = []) {
    this.ownAddresses = new Set(ownAddresses.map(jidNormalizedUser));
    if (!store) return;
    try {
      const saved = store.getSetting<unknown>(ALBUM_CACHE_KEY, []);
      if (!Array.isArray(saved)) return;
      for (const entry of saved.slice(-500)) {
        if (!entry || typeof entry.chat !== "string" || typeof entry.id !== "string" ||
          typeof entry.sender !== "string" || typeof entry.content !== "string" ||
          entry.content.length > 128_000 || !Number.isFinite(entry.at) ||
          !Number.isFinite(entry.sentAt) || entry.at > this.clock() ||
          this.clock() - entry.at >= 30 * 60_000 ||
          (entry.parent !== undefined && typeof entry.parent !== "string")) continue;
        try {
          const content = proto.Message.decode(Buffer.from(entry.content, "base64"));
          if (!content.albumMessage && !content.imageMessage && !content.videoMessage) continue;
          const restored: AlbumEntry = {
            chat: entry.chat, id: entry.id, sender: entry.sender, parent: entry.parent,
            at: entry.at, sentAt: entry.sentAt, content,
          };
          this.entries.set(JSON.stringify([restored.chat, restored.sender, restored.id]), restored);
        } catch {
          // One invalid descriptor must not discard the rest of an album cache.
        }
      }
      if (this.entries.size !== saved.length) this.persist();
    } catch (error) {
      console.warn("[Sticker] Album cache could not be restored:", error instanceof Error ? error.message : "Unknown error");
    }
  }

  private persist() {
    if (!this.store) return;
    try {
      this.store.setSetting(ALBUM_CACHE_KEY, [...this.entries.values()].map(({content, ...entry}) => {
        const descriptor: proto.IMessage = content.albumMessage ? {albumMessage: {...content.albumMessage, contextInfo: undefined}} : {
          ...(content.imageMessage ? {imageMessage: {...content.imageMessage, jpegThumbnail: undefined, contextInfo: undefined}} : {}),
          ...(content.videoMessage ? {videoMessage: {...content.videoMessage, jpegThumbnail: undefined, contextInfo: undefined}} : {}),
        };
        return {...entry, content: Buffer.from(proto.Message.encode(descriptor).finish()).toString("base64")};
      }));
    } catch (error) {
      console.warn("[Sticker] Album cache could not be saved:", error instanceof Error ? error.message : "Unknown error");
    }
  }

  private prune() {
    const previousSize = this.entries.size;
    for (const [key, entry] of this.entries) {
      if (this.clock() - entry.at >= 30 * 60_000) this.entries.delete(key);
    }
    while (this.entries.size > 500) this.entries.delete(this.entries.keys().next().value!);
    return previousSize !== this.entries.size;
  }

  remember(message: proto.IWebMessageInfo) {
    if (this.prune()) this.persist();
    const key = message.key;
    const { remoteJid: chat, id } = key || {};
    if (!chat || !id || key?.fromMe) return;
    const content = albumContent(message.message);
    if (!content || !(content.albumMessage || content.imageMessage || content.videoMessage)) return;
    const association = albumAssociation(message.message);
    const parentKey = association?.parentMessageKey;
    if (parentKey?.remoteJid && parentKey.remoteJid !== chat) {
      // In DMs WhatsApp can send the parent's key from the sender's perspective:
      // its remoteJid is our account, with fromMe=true, rather than the peer chat.
      const privateChat = chat.endsWith("@lid") || chat.endsWith("@s.whatsapp.net");
      if (!privateChat || parentKey.fromMe !== true ||
        !this.ownAddresses.has(jidNormalizedUser(parentKey.remoteJid))) return;
    }
    const sender = key?.participant || message.participant || chat;
    this.entries.set(JSON.stringify([chat, sender, id]), {
      chat, id, sender, parent: parentKey?.id || undefined, content, at: this.clock(),
      sentAt: message.messageTimestamp ? Number(message.messageTimestamp) * 1000 : this.clock(),
    });
    this.prune();
    this.persist();
  }

  resolve(chat: string, id?: string | null, quotedHeader?: proto.Message.IAlbumMessage | null) {
    if (this.prune()) this.persist();
    if (!id) return undefined;
    const candidates = [...this.entries.values()].filter(e => e.chat === chat && (e.id === id || e.parent === id));
    if (!candidates.length || new Set(candidates.map(e => e.sender)).size !== 1) return undefined;
    const source = candidates.find(e => e.id === id);
    const parent = source?.parent || (source?.content.albumMessage ? source.id : candidates.find(e => e.parent === id)?.parent);
    if (!parent) return undefined;
    const entries = [...this.entries.values()].filter(e => e.chat === chat && e.sender === candidates[0].sender);
    const headerEntry = entries.find(e => e.id === parent);
    const header = headerEntry?.content.albumMessage || quotedHeader;
    let children = entries.filter(e => e.parent === parent && (e.content.imageMessage || e.content.videoMessage));
    const expected = (header?.expectedImageCount || 0) + (header?.expectedVideoCount || 0);
    // Some clients deliver album photos without a parent association. Only accept
    // a complete, unambiguous burst from the same sender; never grab N recent photos.
    if (headerEntry && expected > children.length) {
      const nearby = entries.filter(e => e.id !== parent &&
        e.sentAt >= headerEntry.sentAt - 2_000 && e.sentAt <= headerEntry.sentAt + 15_000);
      const competingAlbum = entries.some(e => e.id !== parent && e.content.albumMessage &&
        Math.abs(e.sentAt - headerEntry.sentAt) <= 15_000);
      const burst = nearby.filter(e => (!e.parent || e.parent === parent) &&
        (e.content.imageMessage || e.content.videoMessage));
      const images = burst.filter(e => e.content.imageMessage).length;
      const videos = burst.filter(e => e.content.videoMessage).length;
      if (!competingAlbum && images === (header?.expectedImageCount || 0) &&
        videos === (header?.expectedVideoCount || 0)) children = burst;
    }
    return { media: children.map(e => e.content), expected };
  }

  async waitFor(chat: string, id?: string | null, quotedHeader?: proto.Message.IAlbumMessage | null, waitMs = 2_000) {
    const deadline = Date.now() + waitMs;
    let album = this.resolve(chat, id, quotedHeader);
    while ((!album?.media.length || album.expected > album.media.length) && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 50));
      album = this.resolve(chat, id, quotedHeader);
    }
    return album;
  }
}
