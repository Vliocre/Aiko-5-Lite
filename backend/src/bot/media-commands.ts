import { proto } from "@whiskeysockets/baileys";
import { instagramLink, downloadInstagram } from "./instagram";
import { convertVideoBufferToMp3, normalizeVideoForWhatsApp } from "./tiktok";
import { throwIfAborted } from "./cancel";
import { downloadSocialMedia, socialMediaLink } from "./social-media";

export class MediaCommandError extends Error {}

export type MediaCommand = "igm" | "rvo" | "mp3" | "yt" | "ytm" | "pin" | "fb" | "fbm";
type SourceMedia = proto.Message.IImageMessage | proto.Message.IVideoMessage | proto.Message.IAudioMessage | proto.Message.IDocumentMessage;
export type DownloadMedia = (source: SourceMedia, type: "image" | "video" | "audio" | "document", maxBytes: number, signal?: AbortSignal) => Promise<Buffer>;
export type MediaRequest =
  | { command: "mp3" | "rvo"; source: SourceMedia; kind: "image" | "video" | "audio" | "document" }
  | { command: "igm" | "yt" | "ytm" | "pin" | "fb" | "fbm"; url: URL };
export interface MediaCommandServices {
  download: DownloadMedia;
  instagram: typeof downloadInstagram;
  convert: typeof convertVideoBufferToMp3;
  normalize: typeof normalizeVideoForWhatsApp;
  social: typeof downloadSocialMedia;
}
export const defaultMediaServices = {
  instagram: downloadInstagram, convert: convertVideoBufferToMp3,
  normalize: normalizeVideoForWhatsApp, social: downloadSocialMedia,
};
const MAX_BYTES = 128 * 1024 * 1024;

export function prepareMediaRequest(command: MediaCommand, args: string[], direct: proto.IMessage, quoted?: proto.IMessage | null): MediaRequest {
  if (command === "mp3" || command === "rvo") {
    const source = quoted || direct;
    if (command === "rvo" && source.imageMessage) return {command, source: source.imageMessage, kind: "image"};
    if (source.videoMessage) return {command, source: source.videoMessage, kind: "video"};
    if (command === "rvo" && source.audioMessage) return {command, source: source.audioMessage, kind: "audio"};
    if (command === "mp3" && source.documentMessage &&
      (/^video\//i.test(source.documentMessage.mimetype || "") || /\.(mp4|mov|mkv|webm|avi)$/i.test(source.documentMessage.fileName || ""))) {
      return {command, source: source.documentMessage, kind: "document"};
    }
    throw new Error(command === "mp3" ? "Balas video atau dokumen video dengan .mp3." : "Balas pesan sekali lihat dengan .rvo. Media harus masih tersedia untuk diunduh bot.");
  }
  const url = args.length === 1 && (command === "igm" ? instagramLink(args[0]) : socialMediaLink(command, args[0]));
  if (!url) throw new Error(`Kirim .${command} diikuti satu tautan ${command === "igm" ? "Instagram" : command.startsWith("yt") ? "YouTube" : command === "pin" ? "Pinterest" : "Facebook"} publik.`);
  return {command, url};
}

export async function runMediaRequest(
  request: MediaRequest,
  services: MediaCommandServices,
  send: (content: Record<string, unknown>) => Promise<void>,
  signal: AbortSignal,
): Promise<void> {
  async function sendMp3(buffer: Buffer, name: string) {
    const mp3 = await services.convert(buffer, {signal});
    throwIfAborted(signal);
    if (mp3.length > MAX_BYTES) throw new Error("Hasil MP3 melebihi 128 MB. Pilih video lebih pendek.");
    await send(mp3.length > 16 * 1024 * 1024
      ? {document: mp3, mimetype: "audio/mpeg", fileName: name}
      : {audio: mp3, mimetype: "audio/mpeg", fileName: name, ptt: false});
  }
  throwIfAborted(signal);
  if ("source" in request) {
    if (request.command === "rvo" && !request.source.mediaKey?.length) {
      throw new MediaCommandError("Kunci media tidak ada di kutipan dan data aslinya belum tersimpan di bot. Kirim ulang media sekali lihat, lalu balas pesan barunya dengan .rvo. Jika WhatsApp tidak mengirimkan kunci medianya ke bot, media tidak bisa diunduh.");
    }
    const buffer = await services.download(request.source, request.kind, MAX_BYTES, signal);
    throwIfAborted(signal);
    if (request.command === "mp3") {
      await sendMp3(buffer, "Aiko-video.mp3");
    } else {
      const audio = request.source as proto.Message.IAudioMessage;
      const content: Record<string, unknown> = {[request.kind]: buffer};
      if (request.kind === "audio") { content.mimetype = audio.mimetype || "audio/ogg; codecs=opus"; content.ptt = Boolean(audio.ptt); }
      if (request.kind === "video") content.mimetype = (request.source as proto.Message.IVideoMessage).mimetype || "video/mp4";
      await send(content);
    }
    return;
  }
  if (request.command === "igm") {
    const videos = (await services.instagram(request.url, {signal})).filter(item => item.kind === "video");
    if (!videos.length) throw new Error("Postingan Instagram itu tidak memiliki video atau audio yang bisa dijadikan MP3.");
    for (const item of videos) await sendMp3(item.buffer, item.fileName.replace(/\.mp4$/i, "") + ".mp3");
    return;
  }
  const items = await services.social(request.url, request.command, {signal, maxBytes: MAX_BYTES});
  if (!items.length) throw new Error("Tidak ada media yang bisa diunduh.");
  for (const item of items) {
    throwIfAborted(signal);
    if (request.command === "ytm" || request.command === "fbm") {
      await sendMp3(item.buffer, item.fileName.replace(/\.[^.]+$/, "") + ".mp3");
    } else if (item.kind === "image") {
      await send({image: item.buffer, mimetype: "image/jpeg"});
    } else {
      const video = await services.normalize(item.buffer, {signal});
      throwIfAborted(signal);
      await send(video.length > 48 * 1024 * 1024
        ? {document: video, mimetype: "video/mp4", fileName: item.fileName}
        : {video, mimetype: "video/mp4"});
    }
  }
}
