import { jidNormalizedUser, normalizeMessageContent, downloadContentFromMessage, WASocket } from "@whiskeysockets/baileys";
import { WAConnection } from "./connection";
import { ownerJid } from "./owner";
import { normalizeVideoForWhatsApp, TIKTOK_MP4_MAX_BYTES } from "./tiktok";

// Run on the account holder's computer. Only their own outgoing command can post.
const chat = ownerJid(process.argv[2] || "");
if (!chat) throw new Error("Jalankan npm run sw -- <nomor WhatsApp Aiko>.");
const connection = new WAConnection("auth_info_baileys_personal_sw");
const seen = new Set<string>();
let busy = false;
connection.eventEmitter.on("connected", (socket: WASocket) => {
  const botAddresses = new Set([chat]);
  void socket.onWhatsApp(chat).then(results => {
    for (const result of results || []) {
      if (result.exists && jidNormalizedUser(result.jid) === chat && typeof result.lid === "string") {
        botAddresses.add(jidNormalizedUser(result.lid));
      }
    }
  }).catch(() => {});
  console.log("Siap. Balas MP4 di chat Aiko dengan .sw diikuti nomor penonton, dipisahkan koma.");
  socket.ev.on("messages.upsert", async ({ type, messages }) => {
    if (type !== "notify") return;
    for (const m of messages) {
      const peer = m.key.remoteJid;
      const key = m.key as typeof m.key & { remoteJidAlt?: string };
      if (!m.key.fromMe || !peer || !m.key.id || seen.has(m.key.id)) continue;
      const text = normalizeMessageContent(m.message)?.extendedTextMessage;
      const match = /^\.sw\s+([+\d, ()-]+)$/i.exec(text?.text?.trim() || "");
      if (!match || ![peer, key.remoteJidAlt].some(jid => jid && botAddresses.has(jidNormalizedUser(jid)))) continue;
      const numbers = match[1].split(",").map(value => ownerJid(value.trim()));
      const quoted = normalizeMessageContent(text?.contextInfo?.quotedMessage);
      const doc = quoted?.documentMessage;
      const media = doc || quoted?.videoMessage;
      if (numbers.some(n => !n) || !media || busy) {
        console.log("Periksa nomor penonton, balas dokumen MP4, dan tunggu proses sebelumnya selesai.");
        continue;
      }
      seen.add(m.key.id);
      if (seen.size > 1024) seen.delete(seen.values().next().value!);
      busy = true;
      try {
        if (Number(media.fileLength || 0) > TIKTOK_MP4_MAX_BYTES) throw new Error("Maksimal 64 MB.");
        const stream = await downloadContentFromMessage(media, doc ? "document" : "video");
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of stream) {
          size += chunk.length;
          if (size > TIKTOK_MP4_MAX_BYTES) throw new Error("Maksimal 64 MB.");
          chunks.push(chunk);
        }
        const video = await normalizeVideoForWhatsApp(Buffer.concat(chunks));
        const viewers = [...new Set(numbers.filter((n): n is string => !!n))];
        await socket.sendMessage("status@broadcast", { video, mimetype: "video/mp4" }, { broadcast: true, statusJidList: viewers });
        console.log("Status terkirim. Jumlah penonton yang dipilih:", viewers.length);
      } catch (error) {
        console.error("Unggah Status gagal:", error instanceof Error ? error.message : "Coba lagi.");
      } finally {
        busy = false;
      }
    }
  });
});
void connection.connect().catch(console.error);
