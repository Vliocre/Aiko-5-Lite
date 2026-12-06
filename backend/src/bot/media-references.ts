import {jidNormalizedUser, normalizeMessageContent, proto} from "@whiskeysockets/baileys";

const fields = ["imageMessage", "videoMessage", "audioMessage"] as const;
function usable(message?: proto.IMessage | null): boolean {
  return fields.some(field => Boolean(message?.[field]?.mediaKey?.length && (message[field]?.directPath || message[field]?.url)));
}

// Quotes can omit mediaKey; keep only recent download descriptors, never media bytes.
export class MediaReferences {
  private entries = new Map<string,{at:number; content:proto.IMessage}>();
  constructor(private clock = Date.now, private ttlMs = 10*60_000, private maxEntries = 256) {}
  private key(chat:string,id:string) {return JSON.stringify([jidNormalizedUser(chat),id]);}
  private prune() {
    const now = this.clock();
    for (const [key,entry] of this.entries) if (now-entry.at >= this.ttlMs) this.entries.delete(key);
  }
  remember(packet:proto.IWebMessageInfo):void {
    this.prune();
    const chat = packet.key?.remoteJid, id = packet.key?.id;
    const normalized = normalizeMessageContent(packet.message);
    if (normalized && fields.some(field => normalized[field]?.viewOnce)) {
      console.info(`[MediaReferences] view-once received, download key available=${usable(normalized)}`);
    }
    if (!chat || !id || chat === "status@broadcast" || chat.endsWith("@newsletter") || !usable(normalized)) return;
    const content: Record<string,unknown> = {};
    for (const field of fields) {
      const source = normalized?.[field];
      if (!source) continue;
      const descriptor: Record<string,unknown> = {};
      for (const name of ["mediaKey","directPath","url","fileSha256","fileEncSha256","fileLength","mimetype","seconds","ptt","viewOnce"] as const) {
        const value = (source as unknown as Record<string,unknown>)[name];
        if (value != null) descriptor[name] = value;
      }
      content[field] = descriptor;
    }
    const key = this.key(chat,id);
    this.entries.delete(key);
    this.entries.set(key,{at:this.clock(),content:proto.Message.decode(proto.Message.encode(proto.Message.fromObject(content)).finish())});
    while (this.entries.size > this.maxEntries) this.entries.delete(this.entries.keys().next().value!);
  }
  forget(chat:string,id:string):void {this.entries.delete(this.key(chat,id));}
  resolve(chat:string,id:string|undefined|null,quoted?:proto.IMessage|null):proto.IMessage|undefined|null {
    this.prune();
    if (usable(quoted)) return quoted;
    if (!id) return quoted;
    const saved = this.entries.get(this.key(chat,id));
    return saved ? proto.Message.decode(proto.Message.encode(saved.content).finish()) : quoted;
  }
}
