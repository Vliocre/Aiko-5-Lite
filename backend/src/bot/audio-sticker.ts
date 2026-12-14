import {runStickerWorker} from "./sticker-worker-client";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import ffmpeg from "@ffmpeg-installer/ffmpeg";
import sharp from "sharp";
import {
  WAMessage,
  WASocket,
  generateMessageIDV2,
  prepareWAMessageMedia,
  proto,
} from "@whiskeysockets/baileys";
import type { Database } from "../db/database";
import { addExifMetadata, animationFrameDelays, watermarkSticker, StickerWatermarkSpec } from "./sticker";
import { isAbortError, throwIfAborted } from "./cancel";

const execFileAsync = promisify(execFile);

export const AUDIO_STICKER_VIDEO_DEFAULT_SECONDS = 15;
export const AUDIO_STICKER_VIDEO_MAX_SECONDS = 30;
export const AUDIO_STICKER_VIDEO_MAX_FPS_DEFAULT_SECONDS = 3;
export const AUDIO_STICKER_STATIC_MAX_SECONDS = 30;
export const AUDIO_STICKER_VIDEO_MAX_FPS = 30;
// WhatsApp Sound Stickers (audioStickerMessage #134) accept up to 1 MiB (1,048,576 B)
// animated WebP + up to 30s / 1 MB Ogg Opus audio (empirical limit ~1.01 MB; fails >=1.07 MB).
// Keep safe headroom below 1,000,000 B after EXIF metadata; static stickers stay under 100 KB.
export const MAX_ANIMATED_AUDIO_STICKER_WEBP_BYTES = 980_000;
export const MAX_STATIC_AUDIO_STICKER_WEBP_BYTES = 95_000;
const WIRE_PROFILE_SETTING_KEY = "audio_sticker:wire_profile";
const LAST_NATIVE_DUMP_KEY = "audio_sticker:last_native_dump";

export interface AudioStickerWireProfile {
  wrapped134: boolean;
  ptt: boolean;
  audioMimetype: string;
  includeWaveform: boolean;
  learnedFromIncoming: boolean;
  observedAt?: string;
}

const DEFAULT_WIRE_PROFILE: AudioStickerWireProfile = {
  wrapped134: true,
  ptt: false,
  audioMimetype: "audio/ogg; codecs=opus",
  includeWaveform: false,
  learnedFromIncoming: false,
};

export interface ExtendedStickerMessage extends proto.Message.IStickerMessage {
  _unknownTags?: number[];
}

export type ExtendedMessage = proto.IMessage;

export interface DecodedAudioStickerInfo {
  wrapped134: boolean;
  stickerMessage: ExtendedStickerMessage;
  audioMessage: proto.Message.IAudioMessage;
}

export interface PreparedStickerAudio {
  ogg: Buffer;
  seconds: number;
  waveform: Uint8Array;
}

export interface AudioStickerPayload {
  watermark?: StickerWatermarkSpec;
  webp: Buffer;
  isAnimated: boolean;
  audio: PreparedStickerAudio;
  pngThumbnail?: Buffer;
  emojis?: string;
}

interface SentAudioSticker {
  chatId: string;
  messageId: string;
  messageBase64: string;
}
const SENT_AUDIO_STICKERS_KEY = "audio_sticker:sent_messages";

export function rememberSentAudioSticker(db: Database, chatId: string, messageId: string, message: proto.IMessage): void {
  const info = extractAudioStickerInfo(message);
  if (!info) return;
  const saved = db.getSetting<SentAudioSticker[]>(SENT_AUDIO_STICKERS_KEY, []);
  const content: ExtendedMessage = {
    stickerMessage: { ...info.stickerMessage, contextInfo: undefined },
  };
  const record = {
    chatId, messageId,
    messageBase64: Buffer.from(proto.Message.encode(content).finish()).toString("base64"),
  };
  db.setSetting(SENT_AUDIO_STICKERS_KEY, [
    ...saved.filter(item => item.chatId !== chatId || item.messageId !== messageId), record,
  ].slice(-200));
}

export function findSentAudioSticker(db: Database, chatId: string, messageId?: string | null): ExtendedStickerMessage | undefined {
  if (!messageId) return undefined;
  const saved = db.getSetting<SentAudioSticker[]>(SENT_AUDIO_STICKERS_KEY, []);
  const record = saved.find(item => item.chatId === chatId && item.messageId === messageId);
  if (!record) return undefined;
  try {
    return extractAudioStickerInfo(proto.Message.decode(Buffer.from(record.messageBase64, "base64")))?.stickerMessage;
  } catch {
    return undefined;
  }
}

/**
 * Baileys 7.2.2 natively includes WAProto definitions for WhatsApp Sound Stickers
 * (Message.audioStickerMessage = 134, StickerMessage.audioMessage = 26, premium = 24, emojis = 25).
 * Kept as a no-op export for callers that still invoke initialization hooks.
 */
export function installAudioStickerProtoSupport(): void {}

/**
 * Unwraps a raw Baileys IMessage if it carries a WhatsApp Audio Sticker either inside
 * FutureProofMessage field 134 (audioStickerMessage) or directly inside stickerMessage field 26.
 */
export function extractAudioStickerInfo(
  rawMessage?: proto.IMessage | null,
): DecodedAudioStickerInfo | null {
  if (!rawMessage) return null;
  const ext = rawMessage as ExtendedMessage;

  const wrappedInner = ext.audioStickerMessage?.message as ExtendedMessage | undefined;
  if (wrappedInner?.stickerMessage?.audioMessage) {
    return {
      wrapped134: true,
      stickerMessage: wrappedInner.stickerMessage,
      audioMessage: wrappedInner.stickerMessage.audioMessage,
    };
  }

  // Also check inside standard ephemeral/viewOnce wrappers
  const nested =
    (rawMessage.ephemeralMessage?.message as ExtendedMessage | undefined) ||
    (rawMessage.viewOnceMessage?.message as ExtendedMessage | undefined) ||
    (rawMessage.viewOnceMessageV2?.message as ExtendedMessage | undefined);
  if (nested) {
    const nestedFound = extractAudioStickerInfo(nested);
    if (nestedFound) return nestedFound;
  }

  if (ext.stickerMessage?.audioMessage) {
    return {
      wrapped134: false,
      stickerMessage: ext.stickerMessage,
      audioMessage: ext.stickerMessage.audioMessage,
    };
  }

  return null;
}

/**
 * Extracts a StickerMessage even when wrapped inside FutureProofMessage field 134 (audioStickerMessage).
 */
export function unwrapStickerMessage(
  rawMessage?: proto.IMessage | null,
): ExtendedStickerMessage | undefined {
  if (!rawMessage) return undefined;
  const ext = rawMessage as ExtendedMessage;
  if (ext.audioStickerMessage?.message?.stickerMessage) {
    return ext.audioStickerMessage.message.stickerMessage as ExtendedStickerMessage;
  }
  return ext.stickerMessage || undefined;
}

export function getAudioStickerWireProfile(db?: Database): AudioStickerWireProfile {
  if (!db) return { ...DEFAULT_WIRE_PROFILE };
  const saved = db.getSetting<Partial<AudioStickerWireProfile> | null>(
    WIRE_PROFILE_SETTING_KEY,
    null,
  );
  if (!saved || typeof saved !== "object") return { ...DEFAULT_WIRE_PROFILE };
  return {
    wrapped134:
      typeof saved.wrapped134 === "boolean"
        ? saved.wrapped134
        : DEFAULT_WIRE_PROFILE.wrapped134,
    ptt: typeof saved.ptt === "boolean" ? saved.ptt : DEFAULT_WIRE_PROFILE.ptt,
    audioMimetype:
      typeof saved.audioMimetype === "string" && saved.audioMimetype.trim()
        ? saved.audioMimetype.trim()
        : DEFAULT_WIRE_PROFILE.audioMimetype,
    includeWaveform:
      typeof saved.includeWaveform === "boolean"
        ? saved.includeWaveform
        : DEFAULT_WIRE_PROFILE.includeWaveform,
    learnedFromIncoming: Boolean(saved.learnedFromIncoming),
    observedAt: typeof saved.observedAt === "string" ? saved.observedAt : undefined,
  };
}

/**
 * Self-calibrates the outgoing wire format whenever a real native WhatsApp Audio Sticker
 * arrives from an official WhatsApp client, persisting the exact observed schema to SQLite.
 */
export function observeIncomingAudioSticker(
  db: Database,
  rawMessage?: proto.IMessage | null,
): AudioStickerWireProfile | null {
  const info = extractAudioStickerInfo(rawMessage);
  if (!info) return null;

  const profile: AudioStickerWireProfile = {
    wrapped134: info.wrapped134,
    ptt: Boolean(info.audioMessage.ptt),
    audioMimetype:
      typeof info.audioMessage.mimetype === "string" && info.audioMessage.mimetype.trim()
        ? info.audioMessage.mimetype.trim()
        : DEFAULT_WIRE_PROFILE.audioMimetype,
    includeWaveform: Boolean(info.audioMessage.waveform && info.audioMessage.waveform.length > 0),
    learnedFromIncoming: true,
    observedAt: new Date().toISOString(),
  };

  db.setSetting(WIRE_PROFILE_SETTING_KEY, profile);
  const directPathPrefix = (dp?: string | null) =>
    typeof dp === "string" ? dp.split("/").slice(0, 3).join("/") : null;
  const nativeDump = {
    observedAt: profile.observedAt,
    wrapped134: info.wrapped134,
    sticker: {
      keys: Object.keys(info.stickerMessage || {}),
      mimetype: info.stickerMessage.mimetype ?? null,
      width: info.stickerMessage.width ?? null,
      height: info.stickerMessage.height ?? null,
      isAnimated: info.stickerMessage.isAnimated ?? null,
      isLottie: info.stickerMessage.isLottie ?? null,
      fileLength: Number(info.stickerMessage.fileLength || 0),
      firstFrameLength: info.stickerMessage.firstFrameLength ?? null,
      hasFirstFrameSidecar: Boolean(info.stickerMessage.firstFrameSidecar?.length),
      hasPngThumbnail: Boolean(info.stickerMessage.pngThumbnail?.length),
      pngThumbnailBytes: info.stickerMessage.pngThumbnail?.length ?? 0,
      directPathPrefix: directPathPrefix(info.stickerMessage.directPath),
      urlHost: typeof info.stickerMessage.url === "string" ? info.stickerMessage.url.slice(0, 48) : null,
      premium: info.stickerMessage.premium ?? null,
      emojis: info.stickerMessage.emojis ?? null,
      unknownTags: info.stickerMessage._unknownTags ?? [],
    },
    audio: {
      keys: Object.keys(info.audioMessage || {}),
      mimetype: info.audioMessage.mimetype ?? null,
      fileLength: Number(info.audioMessage.fileLength || 0),
      seconds: info.audioMessage.seconds ?? null,
      ptt: info.audioMessage.ptt ?? null,
      directPathPrefix: directPathPrefix(info.audioMessage.directPath),
      urlHost: typeof info.audioMessage.url === "string" ? info.audioMessage.url.slice(0, 48) : null,
      hasMediaKey: Boolean(info.audioMessage.mediaKey?.length),
      mediaKeyLen: info.audioMessage.mediaKey?.length ?? 0,
      hasFileSha256: Boolean(info.audioMessage.fileSha256?.length),
      hasFileEncSha256: Boolean(info.audioMessage.fileEncSha256?.length),
      hasMediaKeyTimestamp: Boolean(info.audioMessage.mediaKeyTimestamp),
      hasStreamingSidecar: Boolean(info.audioMessage.streamingSidecar?.length),
      streamingSidecarLen: info.audioMessage.streamingSidecar?.length ?? 0,
      hasWaveform: Boolean(info.audioMessage.waveform?.length),
      waveformLen: info.audioMessage.waveform?.length ?? 0,
      backgroundArgb: info.audioMessage.backgroundArgb ?? null,
    },
  };
  db.setSetting(LAST_NATIVE_DUMP_KEY, nativeDump);
  console.log(
    `[AudioSticker] Calibrated from native WhatsApp audio sticker: wrapped134=${profile.wrapped134}, ptt=${profile.ptt}, mime=${profile.audioMimetype}, seconds=${info.audioMessage.seconds ?? "?"}, waveform=${profile.includeWaveform}, audioPath=${nativeDump.audio.directPathPrefix}`,
  );
  return profile;
}

/**
 * Computes a WhatsApp-standard 64-bar amplitude waveform (0..100) and exact duration from raw 16kHz mono PCM.
 */
function computeWaveformAndSeconds(pcm16le: Buffer, sampleRate: number): {
  seconds: number;
  waveform: Uint8Array;
} {
  const sampleCount = Math.floor(pcm16le.length / 2);
  const seconds = Math.max(1, Math.round(sampleCount / sampleRate));
  const bars = 64;
  const waveform = new Uint8Array(bars);
  if (sampleCount === 0) return { seconds, waveform };

  const rawLevels = new Float64Array(bars);
  let maxLevel = 0;
  for (let i = 0; i < bars; i++) {
    const start = Math.floor((i * sampleCount) / bars);
    const end = Math.max(start + 1, Math.floor(((i + 1) * sampleCount) / bars));
    let sumSq = 0;
    for (let s = start; s < end && s < sampleCount; s++) {
      const val = pcm16le.readInt16LE(s * 2) / 32768;
      sumSq += val * val;
    }
    const rms = Math.sqrt(sumSq / Math.max(1, end - start));
    rawLevels[i] = rms;
    if (rms > maxLevel) maxLevel = rms;
  }

  const scale = maxLevel > 1e-4 ? 100 / maxLevel : 0;
  for (let i = 0; i < bars; i++) {
    waveform[i] = Math.min(100, Math.max(0, Math.round(rawLevels[i] * scale)));
  }
  return { seconds, waveform };
}

export interface AudioStickerVideoClipOptions {
  startSeconds?: number;
  maxSeconds?: number;
  maxQuality?: boolean;
}

function parseTimestampToken(raw: string): number | null {
  const token = raw.trim().toLowerCase().replace(/s$/, "");
  if (!token) return null;
  if (/^\d+(?:\.\d+)?$/.test(token)) {
    const val = Number(token);
    return Number.isFinite(val) && val >= 0 ? val : null;
  }
  const mmss = token.match(/^(\d+):(\d{1,2}(?:\.\d+)?)$/);
  if (mmss) {
    const mins = Number(mmss[1]);
    const secs = Number(mmss[2]);
    if (Number.isFinite(mins) && Number.isFinite(secs) && secs < 60) {
      return mins * 60 + secs;
    }
  }
  return null;
}

/**
 * Parses optional video clip arguments for `.sa` on videos:
 * - `.sa 10` / `.sa 25s` -> start=0, maxSeconds=clamped(1..30)
 * - `.sa 4-25` / `.sa 0:05-0:30` -> start=5, maxSeconds=clamped(end-start, 1..30)
 * - `.sa max` prioritizes frame rate for a short clip within the sticker size budget.
 */
export function parseAudioStickerVideoClipArg(
  rawArg: string,
): AudioStickerVideoClipOptions | null {
  const trimmed = rawArg.trim();
  if (!trimmed) return null;

  const tokens = trimmed.split(/\s+/);
  let maxQuality = false;
  const remainingTokens: string[] = [];
  for (const tok of tokens) {
    if (/^(?:max|ori|hd)$/i.test(tok)) {
      maxQuality = true;
    } else {
      remainingTokens.push(tok);
    }
  }

  const timeSpec = remainingTokens.join(" ").trim();
  if (!timeSpec) {
    return maxQuality ? { maxQuality: true } : null;
  }

  const rangeMatch = timeSpec.match(/^([0-9:.]+s?)\s*(?:-|sampai|to)\s*([0-9:.]+s?)$/i);
  if (rangeMatch) {
    const start = parseTimestampToken(rangeMatch[1]);
    const end = parseTimestampToken(rangeMatch[2]);
    if (start !== null && end !== null && end > start) {
      return {
        startSeconds: start,
        maxSeconds: Math.min(AUDIO_STICKER_VIDEO_MAX_SECONDS, Math.max(1, end - start)),
        ...(maxQuality ? { maxQuality: true } : {}),
      };
    }
    return maxQuality ? { maxQuality: true } : null;
  }

  const single = parseTimestampToken(timeSpec);
  if (single !== null && single > 0) {
    return {
      startSeconds: 0,
      maxSeconds: Math.min(AUDIO_STICKER_VIDEO_MAX_SECONDS, Math.max(1, single)),
      ...(maxQuality ? { maxQuality: true } : {}),
    };
  }
  return maxQuality ? { maxQuality: true } : null;
}

/**
 * Transcodes any video or audio buffer into a WhatsApp-compliant mono 48kHz OGG Opus audio clip
 * trimmed to maxSeconds, along with duration and 64-byte waveform.
 */
export async function transcodeToStickerOpus(
  inputBuffer: Buffer,
  maxSeconds: number,
  inputExt: string = "bin",
  emptyStreamErrorMessage = "File ini tidak memiliki track audio yang bisa diambil.",
  startSeconds = 0,
  signal?: AbortSignal,
): Promise<PreparedStickerAudio> {
  throwIfAborted(signal);
  if (!Buffer.isBuffer(inputBuffer) || inputBuffer.length === 0) {
    throw new Error("Data audio/video kosong.");
  }

  const ffmpegBin = process.env.FFMPEG_PATH || ffmpeg.path;
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "aiko-sa-audio-"));
  const safeExt = inputExt.replace(/[^a-z0-9]/gi, "") || "bin";
  const inPath = path.join(tmpDir, `in.${safeExt}`);
  const oggPath = path.join(tmpDir, "out.ogg");
  const pcmPath = path.join(tmpDir, "out.pcm");
  const safeStart = Number.isFinite(startSeconds) && startSeconds > 0 ? startSeconds : 0;

  try {
    await fsp.writeFile(inPath, inputBuffer);
    throwIfAborted(signal);

    try {
      await execFileAsync(
        ffmpegBin,
        [
          "-nostdin",
          "-y",
          ...(safeStart > 0 ? ["-ss", String(safeStart)] : []),
          "-i",
          inPath,
          "-vn",
          "-t",
          String(maxSeconds),
          "-map_metadata",
          "-1",
          "-af",
          "aresample=48000,aformat=channel_layouts=mono,alimiter=limit=0.89:level=false:attack=1:release=50,asetpts=N/SR/TB",
          "-ac",
          "1",
          "-ar",
          "48000",
          "-c:a",
          "libopus",
          "-b:a",
          "96k",
          "-vbr",
          "on",
          "-compression_level",
          "10",
          "-application",
          "audio",
          "-frame_duration",
          "20",
          "-f",
          "ogg",
          oggPath,
        ],
        { timeout: 30_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true, signal },
      );
    } catch (err) {
      if (signal?.aborted || isAbortError(err)) throw err;
      const detail = String((err as any)?.stderr || (err as Error)?.message || "");
      if (/does not contain any stream|matches no streams|Stream map/i.test(detail)) {
        throw new Error(emptyStreamErrorMessage);
      }
      throw new Error(`Gagal memproses audio stiker: ${(err as Error).message}`);
    }

    throwIfAborted(signal);
    const ogg = await fsp.readFile(oggPath);
    if (
      ogg.length < 32 ||
      ogg.subarray(0, 4).toString("ascii") !== "OggS" ||
      !ogg.includes(Buffer.from("OpusHead"))
    ) {
      throw new Error(emptyStreamErrorMessage);
    }

    // Decode the trimmed OGG Opus to 16kHz mono PCM for exact duration + 64-bar waveform
    await execFileAsync(
      ffmpegBin,
      [
        "-nostdin",
        "-y",
        "-i",
        oggPath,
        "-ac",
        "1",
        "-ar",
        "16000",
        "-f",
        "s16le",
        pcmPath,
      ],
      { timeout: 15_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true, signal },
    );

    const pcm = await fsp.readFile(pcmPath);
    const { seconds, waveform } = computeWaveformAndSeconds(pcm, 16000);
    return {
      ogg,
      seconds: Math.min(Math.ceil(maxSeconds), Math.max(1, Math.round(seconds))),
      waveform,
    };
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Checks whether a WebP buffer carries an ANIM chunk (animated WebP).
 */
export function isAnimatedWebp(buf: Buffer): boolean {
  if (
    !Buffer.isBuffer(buf) ||
    buf.length < 16 ||
    buf.toString("ascii", 0, 4) !== "RIFF" ||
    buf.toString("ascii", 8, 12) !== "WEBP"
  ) {
    return false;
  }
  return buf.includes(Buffer.from("ANIM"));
}

async function buildStickerPngThumbnail(webpBuffer: Buffer): Promise<Buffer | undefined> {
  try {
    const thumb = await sharp(webpBuffer, { animated: false, page: 0 })
      .resize(96, 96, { fit: "inside" })
      .png({ compressionLevel: 9, palette: true })
      .toBuffer();
    return thumb.length > 0 && thumb.length <= 24_000 ? thumb : undefined;
  } catch {
    return undefined;
  }
}

async function compressImageToStaticSticker(
  imageBuffer: Buffer,
  packName: string,
  author: string,
): Promise<Buffer> {
  const qualities = [85, 75, 65, 55, 45];
  for (const quality of qualities) {
    const raw = await sharp(imageBuffer)
      .resize(512, 512, {
        fit: "contain",
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      })
      .webp({ quality, effort: 5 })
      .toBuffer();
    const withExif = await addExifMetadata(raw, packName, author);
    if (withExif.length <= MAX_STATIC_AUDIO_STICKER_WEBP_BYTES) {
      return withExif;
    }
  }
  throw new Error("Gambar stiker melebihi 100 KB. Coba gambar yang lebih sederhana.");
}

interface ProbedVideoMeta {
  durationSec: number | null;
  width: number;
  height: number;
  fps: number;
}

async function probeVideoMetadata(
  ffmpegBin: string,
  inPath: string,
): Promise<ProbedVideoMeta> {
  let stderr = "";
  try {
    await execFileAsync(ffmpegBin, ["-hide_banner", "-i", inPath], {
      timeout: 10_000,
      maxBuffer: 2 * 1024 * 1024,
      windowsHide: true,
    });
  } catch (err) {
    stderr = String((err as any)?.stderr || "");
  }

  let durationSec: number | null = null;
  const durMatch = stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  if (durMatch) {
    durationSec = Number(durMatch[1]) * 3600 + Number(durMatch[2]) * 60 + Number(durMatch[3]);
  }

  let width = 0;
  let height = 0;
  let fps = 30;
  const vidLine = stderr.split(/\r?\n/).find((l) => /Stream\s+#\d+:\d+.*Video:/.test(l)) || "";
  const dimMatch = vidLine.match(/,\s*(\d{2,5})x(\d{2,5})\b/);
  if (dimMatch) {
    width = Number(dimMatch[1]);
    height = Number(dimMatch[2]);
  }
  const fpsMatch = vidLine.match(/,\s*(\d+(?:\.\d+)?)\s*(?:fps|tbr)\b/);
  if (fpsMatch) {
    const parsed = Number(fpsMatch[1]);
    if (Number.isFinite(parsed) && parsed >= 5 && parsed <= 120) {
      fps = parsed;
    }
  }

  return { durationSec, width, height, fps };
}

interface AudioStickerLadderStep {
  fps: number;
  detail: number;
  quality: number;
}

// Cap raw decoded frame buffers for in-worker sharp (libwebp 1.6.0) WebPAnimEncoder so worker RSS
// stays safely bounded (~450 MB peak) while covering all normal <=16.5s clips at 15-20fps.
// Larger raw buffers (e.g. 24fps@15s or 30s clips) stream through FFmpeg's independent-frame
// `libwebp` encoder (never FFmpeg 4.1 `libwebp_anim`, whose minimize_size=0 delta mode causes
// dark-scene pixel-block glitches).
const MAX_SHARP_RAW_BYTES = 240 * 1024 * 1024;

/**
 * Converts a video clip into a synchronized HD 512x512 animated WebP sticker (up to 30s, strictly
 * under WhatsApp's 1 MiB sound-sticker WebP limit) + RFC 7845-compliant OGG Opus audio track.
 *
 * Uses sharp's modern libwebp WebPAnimEncoder (smartDeblock + minSize + balanced default preset)
 * whenever the decoded frame stack fits safely in worker memory, eliminating dark-scene pixel
 * glitches while maximizing FPS and sharpness; streams oversized long clips through FFmpeg libwebp.
 */
export async function videoToAudioStickerAssets(
  videoBuffer: Buffer,
  packName = "Aiko",
  author = "Stiker Audio Aiko",
  clipOpts?: AudioStickerVideoClipOptions,
  signal?: AbortSignal,
): Promise<AudioStickerPayload> {
  return runStickerWorker("audio", videoBuffer, { packName, author, clipOpts }, signal);
}

export async function encodeVideoAudioSticker(
  videoBuffer: Buffer,
  packName = "Aiko",
  author = "Stiker Audio Aiko",
  clipOpts?: AudioStickerVideoClipOptions,
  signal?: AbortSignal,
): Promise<AudioStickerPayload> {
  throwIfAborted(signal);
  const ffmpegBin = process.env.FFMPEG_PATH || ffmpeg.path;
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "aiko-sa-vid-"));
  const inPath = path.join(tmpDir, "in.mp4");
  const outPath = path.join(tmpDir, "out.webp");
  const rawPath = path.join(tmpDir, "frames.raw");

  let cachedRaw: { key: string; rawFrames: Buffer; frameCount: number; channels: 3 | 4 } | null = null;

  try {
    await fsp.writeFile(inPath, videoBuffer);
    throwIfAborted(signal);
    const meta = await probeVideoMetadata(ffmpegBin, inPath);
    throwIfAborted(signal);

    const requestedStart =
      clipOpts?.startSeconds && Number.isFinite(clipOpts.startSeconds) && clipOpts.startSeconds > 0
        ? clipOpts.startSeconds
        : 0;
    const safeStart =
      meta.durationSec !== null && requestedStart >= Math.max(0, meta.durationSec - 0.5)
        ? 0
        : requestedStart;

    let clipSeconds: number;
    const defaultCap = clipOpts?.maxQuality
      ? AUDIO_STICKER_VIDEO_MAX_FPS_DEFAULT_SECONDS
      : AUDIO_STICKER_VIDEO_DEFAULT_SECONDS;
    if (clipOpts?.maxSeconds && Number.isFinite(clipOpts.maxSeconds) && clipOpts.maxSeconds > 0) {
      clipSeconds = Math.min(AUDIO_STICKER_VIDEO_MAX_SECONDS, Math.max(1, clipOpts.maxSeconds));
    } else if (meta.durationSec !== null) {
      const remaining = Math.max(1, meta.durationSec - safeStart);
      clipSeconds = Math.min(defaultCap, remaining);
    } else {
      clipSeconds = defaultCap;
    }
    const effectiveDurationSec =
      meta.durationSec !== null
        ? Math.min(clipSeconds, Math.max(1, meta.durationSec - safeStart))
        : clipSeconds;

    const audio = await transcodeToStickerOpus(
      videoBuffer,
      clipSeconds,
      "mp4",
      "Videonya nggak ada suaranya nih. Kalau mau bikin stiker tanpa suara pakai *.s*, atau balas audio dengan *.sa* lalu balas foto/stiker dengan *.sa* ya!",
      safeStart,
      signal,
    );

    const maxWebpBytes = MAX_ANIMATED_AUDIO_STICKER_WEBP_BYTES;
    const isSquare = meta.width > 0 && meta.height > 0 && Math.abs(meta.width - meta.height) <= 2;
    const sourceMaxFps = Math.max(
      1,
      Math.min(clipOpts?.maxQuality ? AUDIO_STICKER_VIDEO_MAX_FPS : 24, Math.round(meta.fps)),
    );

    // Smoothness + clean-quality ladder within WhatsApp's 1 MiB sound-sticker cap:
    // keep primary rungs at clean VP8 quality (>=26 with smartDeblock + minSize) so dark cinematic
    // scenes never collapse into macroblock glitches; anime/cinematic 15s clips reach 15-24fps 512px
    // while dense rapid-cut live-action montages hold clean 12-15fps HD without artifacts.
    const rawLadder: AudioStickerLadderStep[] = clipOpts?.maxQuality
      ? [
          { fps: 30, detail: 512, quality: 72 },
          { fps: 24, detail: 512, quality: 68 },
          { fps: 24, detail: 512, quality: 52 },
          { fps: 24, detail: 448, quality: 40 },
          { fps: 20, detail: 512, quality: 52 },
          { fps: 20, detail: 512, quality: 38 },
          { fps: 18, detail: 512, quality: 40 },
          { fps: 15, detail: 512, quality: 42 },
          { fps: 15, detail: 448, quality: 32 },
          { fps: 12, detail: 512, quality: 34 },
          { fps: 12, detail: 448, quality: 28 },
          { fps: 10, detail: 448, quality: 30 },
          { fps: 8, detail: 384, quality: 28 },
          { fps: 6, detail: 320, quality: 24 },
        ]
      : effectiveDurationSec <= 6.5
        ? [
            { fps: 24, detail: 512, quality: 72 },
            { fps: 24, detail: 512, quality: 56 },
            { fps: 20, detail: 512, quality: 60 },
            { fps: 20, detail: 512, quality: 46 },
            { fps: 18, detail: 512, quality: 48 },
            { fps: 15, detail: 512, quality: 52 },
            { fps: 15, detail: 448, quality: 38 },
            { fps: 12, detail: 448, quality: 36 },
            { fps: 10, detail: 384, quality: 30 },
          ]
        : effectiveDurationSec <= 10.5
          ? [
              { fps: 24, detail: 512, quality: 60 },
              { fps: 24, detail: 512, quality: 44 },
              { fps: 20, detail: 512, quality: 50 },
              { fps: 20, detail: 448, quality: 38 },
              { fps: 18, detail: 512, quality: 44 },
              { fps: 18, detail: 448, quality: 34 },
              { fps: 15, detail: 512, quality: 46 },
              { fps: 15, detail: 448, quality: 34 },
              { fps: 12, detail: 512, quality: 38 },
              { fps: 12, detail: 448, quality: 30 },
              { fps: 10, detail: 448, quality: 30 },
              { fps: 8, detail: 384, quality: 26 },
            ]
          : effectiveDurationSec <= 16.5
            ? [
                { fps: 24, detail: 512, quality: 52 },
                { fps: 24, detail: 512, quality: 38 },
                { fps: 20, detail: 512, quality: 46 },
                { fps: 20, detail: 512, quality: 36 },
                { fps: 18, detail: 512, quality: 42 },
                { fps: 18, detail: 512, quality: 34 },
                { fps: 15, detail: 512, quality: 44 },
                { fps: 15, detail: 512, quality: 34 },
                { fps: 15, detail: 448, quality: 30 },
                { fps: 15, detail: 384, quality: 26 },
                { fps: 12, detail: 512, quality: 34 },
                { fps: 12, detail: 448, quality: 30 },
                { fps: 12, detail: 384, quality: 26 },
                { fps: 10, detail: 448, quality: 32 },
                { fps: 10, detail: 384, quality: 26 },
                { fps: 8, detail: 384, quality: 26 },
                { fps: 6, detail: 320, quality: 22 },
                { fps: 4, detail: 256, quality: 18 },
              ]
            : [
                { fps: 15, detail: 512, quality: 40 },
                { fps: 15, detail: 448, quality: 30 },
                { fps: 12, detail: 512, quality: 38 },
                { fps: 12, detail: 448, quality: 30 },
                { fps: 10, detail: 512, quality: 38 },
                { fps: 10, detail: 448, quality: 30 },
                { fps: 9, detail: 448, quality: 30 },
                { fps: 8, detail: 448, quality: 30 },
                { fps: 8, detail: 384, quality: 26 },
                { fps: 6, detail: 384, quality: 26 },
                { fps: 5, detail: 320, quality: 22 },
                { fps: 4, detail: 256, quality: 18 },
                { fps: 4, detail: 192, quality: 14 },
              ];

    const ladder: AudioStickerLadderStep[] = [];
    const seenKeys = new Set<string>();
    for (const step of rawLadder) {
      const clampedFps = Math.min(step.fps, sourceMaxFps);
      const key = `${clampedFps}@${step.detail}@${step.quality}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      ladder.push({ ...step, fps: clampedFps });
    }

    const buildScaleFilters = (step: AudioStickerLadderStep, outputPixFmt: string) =>
      isSquare
        ? [
            `fps=${step.fps}`,
            "scale=max(2\\,round(iw*sar)):max(2\\,ih):flags=lanczos",
            "setsar=1",
            ...(step.detail < 512
              ? [
                  `scale=${step.detail}:${step.detail}:flags=area`,
                  "scale=512:512:flags=bilinear",
                ]
              : ["scale=512:512:flags=lanczos"]),
            `format=${outputPixFmt}`,
          ]
        : [
            `fps=${step.fps}`,
            "scale=max(2\\,round(iw*sar)):max(2\\,ih):flags=lanczos",
            "setsar=1",
            ...(step.detail < 512
              ? [
                  `scale=${step.detail}:${step.detail}:force_original_aspect_ratio=decrease:flags=area`,
                  "scale=512:512:force_original_aspect_ratio=decrease:flags=bilinear",
                ]
              : ["scale=512:512:force_original_aspect_ratio=decrease:flags=lanczos"]),
            "format=rgba",
            "pad=512:512:(ow-iw)/2:(oh-ih)/2:color=black@0",
            `format=${outputPixFmt}`,
          ];

    const loadRawFramesForStep = async (step: AudioStickerLadderStep) => {
      const channels: 3 | 4 = isSquare ? 3 : 4;
      const key = `${step.fps}@${step.detail}@${channels}`;
      if (cachedRaw && cachedRaw.key === key) {
        return cachedRaw;
      }
      // Release previous raw frame stack before allocating the next one so peak worker RSS stays bounded.
      cachedRaw = null;
      await fsp.rm(rawPath, { force: true }).catch(() => {});
      const pixFmt = channels === 3 ? "rgb24" : "rgba";
      await execFileAsync(
        ffmpegBin,
        [
          "-nostdin",
          "-loglevel",
          "error",
          "-y",
          ...(safeStart > 0 ? ["-ss", safeStart.toFixed(3)] : []),
          "-i",
          inPath,
          "-t",
          clipSeconds.toFixed(3),
          "-an",
          "-vf",
          buildScaleFilters(step, pixFmt).join(","),
          "-f",
          "rawvideo",
          "-pix_fmt",
          pixFmt,
          rawPath,
        ],
        { timeout: 60_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true, signal },
      );
      throwIfAborted(signal);
      const rawBuf = await fsp.readFile(rawPath);
      await fsp.rm(rawPath, { force: true }).catch(() => {});
      const frameBytes = 512 * 512 * channels;
      const frameCount = Math.floor(rawBuf.length / frameBytes);
      if (frameCount <= 0) {
        throw new Error("Video tidak memiliki frame yang dapat dikonversi.");
      }
      cachedRaw = {
        key,
        rawFrames: rawBuf.subarray(0, frameCount * frameBytes),
        frameCount,
        channels,
      };
      return cachedRaw;
    };

    const encodeSharpBuffer = async (
      rawObj: { rawFrames: Buffer; frameCount: number; channels: 3 | 4 },
      delays: number[],
      quality: number,
      effort: number,
      minSize: boolean,
    ): Promise<Buffer> => {
      throwIfAborted(signal);
      let rawWebp = await sharp(rawObj.rawFrames, {
        raw: {
          width: 512,
          height: 512 * rawObj.frameCount,
          channels: rawObj.channels,
          pageHeight: 512,
        },
      })
        .webp({
          quality,
          alphaQuality: rawObj.channels === 4 ? 90 : undefined,
          effort,
          smartDeblock: quality < 80,
          minSize,
          preset: "default",
          loop: 0,
          delay: delays,
        })
        .toBuffer();

      // WebPAnimEncoder collapses 100%-identical frames (e.g. solid-color synthetic clips) into a
      // static single-frame WebP; nudge 1 opaque pixel LSB in-place on frame 1 so multi-frame clips
      // stay genuine animated WebP containers without duplicating the raw buffer.
      if (rawObj.frameCount > 1 && !isAnimatedWebp(rawWebp)) {
        const frameBytes = 512 * 512 * rawObj.channels;
        for (let p = 0; p < frameBytes; p += rawObj.channels) {
          if (rawObj.channels === 3 || rawObj.rawFrames[frameBytes + p + 3] > 0) {
            const cur = rawObj.rawFrames[frameBytes + p + 2];
            rawObj.rawFrames[frameBytes + p + 2] = cur === 255 ? 254 : cur + 1;
            break;
          }
        }
        rawWebp = await sharp(rawObj.rawFrames, {
          raw: {
            width: 512,
            height: 512 * rawObj.frameCount,
            channels: rawObj.channels,
            pageHeight: 512,
          },
        })
          .webp({
            lossless: true,
            effort: 2,
            minSize: false,
            loop: 0,
            delay: delays,
          })
          .toBuffer();
      }

      return addExifMetadata(rawWebp, packName, author);
    };

    const encodeRung = async (step: AudioStickerLadderStep) => {
      throwIfAborted(signal);
      const channels: 3 | 4 = isSquare ? 3 : 4;
      const estimatedFrames = Math.max(1, Math.ceil(effectiveDurationSec * step.fps) + 2);
      const estimatedRawBytes = estimatedFrames * 512 * 512 * channels;

      if (estimatedRawBytes <= MAX_SHARP_RAW_BYTES) {
        const rawObj = await loadRawFramesForStep(step);
        const delays = animationFrameDelays(rawObj.frameCount, step.fps);

        // Quick probe (effort=2, minSize=false) filters clearly oversized tiers in ~3-4s.
        const probeWithExif = await encodeSharpBuffer(rawObj, delays, step.quality, 2, false);
        const modeTag = channels === 3 ? "rgb" : "rgba";
        if (probeWithExif.length <= maxWebpBytes && step.quality >= 58) {
          return {
            withExif: probeWithExif,
            info: `${step.fps}fps ${step.detail}px q=${step.quality} sharp-default-db ${modeTag}`,
          };
        }
        // Finalize with minSize=true whenever the probe is within squeeze reach (<=1.14x budget)
        // or at medium/low quality (<58), eliminating minimize_size=0 sub-frame blending speckles
        // and cutting 4-12% size for cleaner frames.
        if (probeWithExif.length <= maxWebpBytes * 1.14) {
          const minWithExif = await encodeSharpBuffer(rawObj, delays, step.quality, 3, true);
          if (minWithExif.length <= maxWebpBytes || minWithExif.length <= probeWithExif.length) {
            return {
              withExif: minWithExif,
              info: `${step.fps}fps ${step.detail}px q=${step.quality} sharp-min-db ${modeTag}`,
            };
          }
        }
        return {
          withExif: probeWithExif,
          info: `${step.fps}fps ${step.detail}px q=${step.quality} sharp-probe ${modeTag}`,
        };
      }

      // Streaming fallback for oversized raw stacks (e.g. 24fps@15s or 30s clips):
      // use FFmpeg's independent-frame `libwebp` + balanced `default` preset (never `libwebp_anim`
      // and never `picture` preset) so dark scenes stay glitch-free with minimal worker RAM.
      cachedRaw = null;
      await fsp.rm(outPath, { force: true }).catch(() => {});
      const pixFmt = isSquare ? "yuv420p" : "yuva420p";
      await execFileAsync(
        ffmpegBin,
        [
          "-nostdin",
          "-loglevel",
          "error",
          "-y",
          ...(safeStart > 0 ? ["-ss", safeStart.toFixed(3)] : []),
          "-i",
          inPath,
          "-t",
          clipSeconds.toFixed(3),
          "-an",
          "-vf",
          buildScaleFilters(step, pixFmt).join(","),
          "-c:v",
          "libwebp",
          "-lossless",
          "0",
          "-preset",
          "default",
          "-compression_level",
          "4",
          "-quality",
          String(step.quality),
          "-loop",
          "0",
          "-f",
          "webp",
          outPath,
        ],
        { timeout: 60_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true, signal },
      );
      throwIfAborted(signal);
      const rawWebp = await fsp.readFile(outPath);
      const withExif = addExifMetadata(rawWebp, packName, author);
      const info = `${step.fps}fps ${step.detail}px q=${step.quality} ffmpeg-libwebp-default ${pixFmt}`;
      return { withExif, info };
    };

    const evaluated = new Map<number, { withExif: Buffer; info: string }>();
    let bestFittingIdx: number | null = null;
    let smallestOverall: { withExif: Buffer; info: string } | null = null;

    const runIdx = async (idx: number) => {
      if (evaluated.has(idx)) {
        return evaluated.get(idx)!;
      }
      const res = await encodeRung(ladder[idx]);
      evaluated.set(idx, res);
      if (!smallestOverall || res.withExif.length < smallestOverall.withExif.length) {
        smallestOverall = res;
      }
      if (res.withExif.length <= maxWebpBytes && (bestFittingIdx === null || idx < bestFittingIdx)) {
        bestFittingIdx = idx;
      }
      return res;
    };

    let idx = 0;
    let prevFailedIdx = -1;
    while (idx < ladder.length) {
      const res = await runIdx(idx);
      if (res.withExif.length <= maxWebpBytes) {
        // If we skipped higher-quality rungs, climb back into the gap to pick the sharpest fit.
        if (idx - prevFailedIdx > 1) {
          for (let probeIdx = idx - 1; probeIdx > prevFailedIdx; probeIdx--) {
            const probeRes = await runIdx(probeIdx);
            if (probeRes.withExif.length > maxWebpBytes) break;
          }
        }
        break;
      }
      prevFailedIdx = idx;
      if (idx === ladder.length - 1) break;
      const ratio = res.withExif.length / maxWebpBytes;
      const jump = ratio > 1.65 ? 3 : ratio > 1.28 ? 2 : 1;
      idx = Math.min(ladder.length - 1, idx + jump);
    }

    cachedRaw = null;
    const chosen =
      bestFittingIdx !== null ? evaluated.get(bestFittingIdx)! : smallestOverall;
    if (!chosen) {
      throw new Error("Gagal mengonversi video menjadi stiker animasi.");
    }

    console.log(
      `[AudioSticker] Encoded video clip (${effectiveDurationSec.toFixed(1)}s${safeStart > 0 ? ` @${safeStart}s` : ""}): ${chosen.info}, webp=${chosen.withExif.length}B, ogg=${audio.ogg.length}B`,
    );

    if (chosen.withExif.length > maxWebpBytes) {
      throw new Error("Animasi masih melebihi 1 MB. Potong klip lebih pendek agar stiker tetap tajam dan lancar.");
    }
    const pngThumbnail = await buildStickerPngThumbnail(chosen.withExif);
    return {
      webp: chosen.withExif,
      isAnimated: true,
      audio,
      pngThumbnail,
    };
  } finally {
    cachedRaw = null;
    await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Prepares a static image or existing WebP sticker paired with an OGG Opus audio buffer (<= 15s),
 * guaranteeing output stays strictly below WhatsApp's sticker size limits.
 */
export async function visualAndAudioToStickerAssets(
  visualBuffer: Buffer,
  isExistingWebp: boolean,
  audio: PreparedStickerAudio,
  packName = "Aiko",
  author = "Stiker Audio Aiko",
): Promise<AudioStickerPayload> {
  let webp: Buffer;
  if (isExistingWebp) {
    webp = await watermarkSticker(visualBuffer, packName, author);
    const animated = isAnimatedWebp(webp);
    if (!animated && webp.length > MAX_STATIC_AUDIO_STICKER_WEBP_BYTES) {
      const pngFirst = await sharp(webp, { animated: false, page: 0 }).png().toBuffer();
      webp = await compressImageToStaticSticker(pngFirst, packName, author);
    }
  } else {
    webp = await compressImageToStaticSticker(visualBuffer, packName, author);
  }

  const pngThumbnail = await buildStickerPngThumbnail(webp);
  return {
    webp,
    isAnimated: isAnimatedWebp(webp),
    audio,
    pngThumbnail,
  };
}

/**
 * Builds the raw protobuf Message object for a WhatsApp Native Audio Sticker from uploaded media structs.
 */
export function buildAudioStickerProtoMessage(
  stickerMsg: proto.Message.IStickerMessage,
  audioMsg: proto.Message.IAudioMessage,
  profile: AudioStickerWireProfile,
  opts?: {
    isAnimated?: boolean;
    seconds?: number;
    waveform?: Uint8Array;
    pngThumbnail?: Buffer;
    emojis?: string;
    quoted?: WAMessage;
  },
): ExtendedMessage {
  // Match exact native WhatsApp Android AudioMessage schema inside audioStickerMessage:
  // omit ptt & waveform unless explicitly enabled by observed profile, and include contextInfo: {}.
  const cleanAudioBase: proto.Message.IAudioMessage = { ...audioMsg };
  if (!profile.ptt) {
    delete cleanAudioBase.ptt;
  }
  if (!profile.includeWaveform) {
    delete cleanAudioBase.waveform;
  }

  const enrichedAudio: proto.Message.IAudioMessage = {
    ...cleanAudioBase,
    mimetype: profile.audioMimetype,
    seconds: opts?.seconds ?? audioMsg.seconds ?? 1,
    contextInfo: cleanAudioBase.contextInfo || {},
    ...(profile.ptt ? { ptt: true } : {}),
    ...(profile.includeWaveform && opts?.waveform ? { waveform: opts.waveform } : {}),
  };

  const contextInfo: proto.IContextInfo = opts?.quoted?.key?.id
    ? {
        stanzaId: opts.quoted.key.id,
        participant: opts.quoted.key.participant || opts.quoted.key.remoteJid || undefined,
        quotedMessage: opts.quoted.message || undefined,
      }
    : {};

  // Match exact native WhatsApp Android StickerMessage fields observed in real audio stickers
  const enrichedSticker: ExtendedStickerMessage = {
    ...stickerMsg,
    mimetype: "image/webp",
    width: 512,
    height: 512,
    isAnimated: Boolean(opts?.isAnimated),
    isAvatar: false,
    isAiSticker: false,
    isLottie: false,
    premium: 0,
    stickerSentTs: Date.now(),
    contextInfo,
    ...(opts?.emojis ? { emojis: opts.emojis } : {}),
    audioMessage: enrichedAudio,
  };
  delete enrichedSticker.pngThumbnail;

  if (profile.wrapped134) {
    return {
      audioStickerMessage: {
        message: {
          stickerMessage: enrichedSticker,
        } as proto.IMessage,
      },
    };
  }

  return {
    stickerMessage: enrichedSticker,
  };
}

/**
 * Sends a WhatsApp Sound Sticker using Baileys 7.2.2's native `{ sticker, sound }` API
 * (wrapped in `audioStickerMessage` with `<enc mediatype="sticker">`), falling back to
 * low-level `prepareWAMessageMedia` + `relayMessage` only for explicit non-default wire overrides
 * (`direct26`, `ptt`, `waveform`, `emojis`) or low-level socket mocks.
 */
export async function sendAudioSticker(
  sock: WASocket,
  chatId: string,
  payload: AudioStickerPayload,
  opts?: {
    quoted?: WAMessage;
    db?: Database;
    profileOverride?: Partial<AudioStickerWireProfile>;
  },
): Promise<string> {
  const baseProfile = getAudioStickerWireProfile(opts?.db);
  const profile: AudioStickerWireProfile = {
    ...baseProfile,
    ...(opts?.profileOverride || {}),
  };

  // Distinguish audio variants of the same visual in WhatsApp's sticker cache.
  const stickerWebp = addExifMetadata(
    payload.webp, payload.watermark?.packName ?? "Aiko", payload.watermark?.author ?? "Stiker Audio Aiko",
    createHash("sha256").update(payload.audio.ogg).digest("hex"),
  );

  const hasCustomWireOverride = Boolean(
    opts?.profileOverride &&
      (opts.profileOverride.wrapped134 === false ||
        opts.profileOverride.ptt ||
        opts.profileOverride.includeWaveform),
  );
  const useNativeBaileysSend =
    profile.wrapped134 &&
    !hasCustomWireOverride &&
    !payload.emojis &&
    typeof sock.sendMessage === "function";

  if (useNativeBaileysSend) {
    console.log(
      `[AudioSticker] Sending .sa (native Baileys 7.2.2): webp=${payload.webp.length}B, audio=${payload.audio.ogg.length}B ${payload.audio.seconds}s, animated=${payload.isAnimated}`,
    );
    const sent = await sock.sendMessage(
      chatId,
      {
        sticker: stickerWebp,
        sound: payload.audio.ogg,
        isAnimated: payload.isAnimated,
        width: 512,
        height: 512,
      },
      opts?.quoted ? { quoted: opts.quoted } : undefined,
    );
    const msgId = sent?.key?.id || generateMessageIDV2(sock.user?.id);
    if (opts?.db && sent?.message) {
      rememberSentAudioSticker(opts.db, chatId, msgId, sent.message);
    }
    return msgId;
  }

  const upload = (sock as any).waUploadToServer;
  if (typeof upload !== "function") {
    throw new Error("Koneksi upload media WhatsApp belum siap.");
  }

  const audioUploadContent: Record<string, unknown> = {
    audio: payload.audio.ogg,
    mimetype: profile.audioMimetype,
    seconds: payload.audio.seconds,
  };
  if (profile.ptt) {
    audioUploadContent.ptt = true;
  }

  const [stickerPrepared, audioPrepared] = await Promise.all([
    prepareWAMessageMedia(
      { sticker: stickerWebp },
      { upload, jid: chatId },
    ),
    prepareWAMessageMedia(
      audioUploadContent as any,
      { upload, jid: chatId },
    ),
  ]);

  if (!stickerPrepared.stickerMessage || !audioPrepared.audioMessage) {
    throw new Error("Gagal mengunggah media stiker atau audio ke server WhatsApp.");
  }

  const waMessage = buildAudioStickerProtoMessage(
    stickerPrepared.stickerMessage,
    audioPrepared.audioMessage,
    profile,
    {
      isAnimated: payload.isAnimated,
      seconds: payload.audio.seconds,
      waveform: payload.audio.waveform,
      pngThumbnail: payload.pngThumbnail,
      emojis: payload.emojis,
      quoted: opts?.quoted,
    },
  );

  const msgId = generateMessageIDV2(sock.user?.id);
  const sPrefix = typeof stickerPrepared.stickerMessage.directPath === "string"
    ? stickerPrepared.stickerMessage.directPath.split("/").slice(0, 3).join("/")
    : null;
  const aPrefix = typeof audioPrepared.audioMessage.directPath === "string"
    ? audioPrepared.audioMessage.directPath.split("/").slice(0, 3).join("/")
    : null;
  console.log(
    `[AudioSticker] Sending .sa (${profile.wrapped134 ? "wrapped134" : "direct26"}): webp=${payload.webp.length}B (${sPrefix}), audio=${payload.audio.ogg.length}B ${payload.audio.seconds}s (${aPrefix}), animated=${payload.isAnimated}`,
  );
  await sock.relayMessage(chatId, waMessage as proto.IMessage, {
    messageId: msgId,
  });
  if (opts?.db) rememberSentAudioSticker(opts.db, chatId, msgId, waMessage);
  return msgId;
}

export function setAudioStickerWireMode(
  db: Database,
  wrapped134: boolean,
): AudioStickerWireProfile {
  const current = getAudioStickerWireProfile(db);
  const next: AudioStickerWireProfile = {
    ...current,
    wrapped134,
  };
  db.setSetting(WIRE_PROFILE_SETTING_KEY, next);
  return next;
}
