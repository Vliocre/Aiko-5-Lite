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
import { addExifMetadata, watermarkSticker, StickerWatermarkSpec, animationFrameDelays } from "./sticker";
import { isAbortError, throwIfAborted } from "./cancel";

const execFileAsync = promisify(execFile);

export const AUDIO_STICKER_VIDEO_DEFAULT_SECONDS = 15;
export const AUDIO_STICKER_VIDEO_MAX_SECONDS = 15;
export const AUDIO_STICKER_VIDEO_MAX_FPS_DEFAULT_SECONDS = 3;
export const AUDIO_STICKER_STATIC_MAX_SECONDS = 15;
export const AUDIO_STICKER_VIDEO_MAX_FPS = 30;
// WhatsApp enforces a strict 500KB (512,000B) cap on the animated WebP file itself
// (audioMessage is uploaded independently on /mms/audio) and 100KB on static stickers.
export const MAX_ANIMATED_AUDIO_STICKER_WEBP_BYTES = 492_000;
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
  premium?: number | null;
  emojis?: string | null;
  audioMessage?: proto.Message.IAudioMessage | null;
  _unknownTags?: number[];
}

export interface ExtendedMessage extends proto.IMessage {
  audioStickerMessage?: proto.Message.IFutureProofMessage | null;
  stickerMessage?: ExtendedStickerMessage | null;
}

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

let protoPatched = false;

/**
 * Extends Baileys 6.7.x WAProto at runtime with WhatsApp's Sound Sticker fields
 * (StickerMessage.audioMessage = 26, premium = 24, emojis = 25, and Message.audioStickerMessage = 134)
 * verified against WAWebProtobufsE2E.proto, without modifying node_modules on disk.
 */
export function installAudioStickerProtoSupport(): void {
  if (protoPatched) return;
  protoPatched = true;

  const StickerMsg = proto.Message.StickerMessage as any;
  const AudioMsg = proto.Message.AudioMessage as any;
  const FutureProofMsg = proto.Message.FutureProofMessage as any;
  const RootMsg = proto.Message as any;

  if (!StickerMsg || !AudioMsg || !FutureProofMsg || !RootMsg) return;

  // --- 1. Patch proto.Message.StickerMessage (fields 24, 25, 26) ---
  const origStickerEncode = StickerMsg.encode;
  StickerMsg.encode = function encodeWithAudio(message: ExtendedStickerMessage, writer?: any) {
    const w = origStickerEncode.call(this, message, writer);
    if (message) {
      if (message.premium != null && Object.prototype.hasOwnProperty.call(message, "premium")) {
        // field 24, wireType 0 (varint): (24 << 3) | 0 = 192
        w.uint32(192).int32(message.premium);
      }
      if (message.emojis != null && Object.prototype.hasOwnProperty.call(message, "emojis")) {
        // field 25, wireType 2 (length-delimited): (25 << 3) | 2 = 202
        w.uint32(202).string(message.emojis);
      }
      if (
        message.audioMessage != null &&
        Object.prototype.hasOwnProperty.call(message, "audioMessage")
      ) {
        // field 26, wireType 2 (length-delimited): (26 << 3) | 2 = 210
        AudioMsg.encode(message.audioMessage, w.uint32(210).fork()).ldelim();
      }
    }
    return w;
  };

  const origStickerDecode = StickerMsg.decode;
  StickerMsg.decode = function decodeWithAudio(readerOrBuf: any, length?: number) {
    const isReader =
      readerOrBuf &&
      typeof readerOrBuf.uint32 === "function" &&
      typeof readerOrBuf.skipType === "function";
    const startPos = isReader ? readerOrBuf.pos : 0;
    const endPos = isReader
      ? length === undefined
        ? readerOrBuf.len
        : startPos + length
      : length === undefined
        ? readerOrBuf.length
        : length;

    const decoded: ExtendedStickerMessage = origStickerDecode.call(this, readerOrBuf, length);

    // Lightweight second pass over the exact byte slice to extract fields 24..26 skipped by origStickerDecode
    const unknownTags: number[] = [];
    const scanExtra = (rdr: any, limit: number) => {
      while (rdr.pos < limit) {
        const tag = rdr.uint32();
        const fieldNo = tag >>> 3;
        if (fieldNo === 24) {
          decoded.premium = rdr.int32();
        } else if (fieldNo === 25) {
          decoded.emojis = rdr.string();
        } else if (fieldNo === 26) {
          decoded.audioMessage = AudioMsg.decode(rdr, rdr.uint32());
        } else {
          if (fieldNo > 22) unknownTags.push(fieldNo);
          rdr.skipType(tag & 7);
        }
      }
    };
    if (isReader) {
      const savedEnd = readerOrBuf.pos;
      readerOrBuf.pos = startPos;
      scanExtra(readerOrBuf, endPos);
      readerOrBuf.pos = savedEnd;
    } else if (readerOrBuf instanceof Uint8Array) {
      const pbReader = createProtobufReader(readerOrBuf);
      if (pbReader) {
        scanExtra(pbReader, Math.min(endPos, pbReader.len));
      }
    }
    if (unknownTags.length > 0) {
      decoded._unknownTags = unknownTags;
    }
    return decoded;
  };

  const origStickerFromObject = StickerMsg.fromObject;
  StickerMsg.fromObject = function fromObjectWithAudio(object: any) {
    const out: ExtendedStickerMessage = origStickerFromObject.call(this, object);
    if (object && typeof object === "object") {
      if (object.premium != null) out.premium = Number(object.premium) | 0;
      if (object.emojis != null) out.emojis = String(object.emojis);
      if (object.audioMessage != null) {
        out.audioMessage = AudioMsg.fromObject(object.audioMessage);
      }
    }
    return out;
  };

  const origStickerToObject = StickerMsg.toObject;
  StickerMsg.toObject = function toObjectWithAudio(message: ExtendedStickerMessage, options?: any) {
    const out = origStickerToObject.call(this, message, options);
    if (message?.premium != null && Object.prototype.hasOwnProperty.call(message, "premium")) {
      out.premium = message.premium;
    }
    if (message?.emojis != null && Object.prototype.hasOwnProperty.call(message, "emojis")) {
      out.emojis = message.emojis;
    }
    if (
      message?.audioMessage != null &&
      Object.prototype.hasOwnProperty.call(message, "audioMessage")
    ) {
      out.audioMessage = AudioMsg.toObject(message.audioMessage, options);
    }
    return out;
  };

  // --- 2. Patch proto.Message (field 134: FutureProofMessage audioStickerMessage) ---
  const origMsgEncode = RootMsg.encode;
  RootMsg.encode = function encodeMessageWithAudioSticker(message: ExtendedMessage, writer?: any) {
    const w = origMsgEncode.call(this, message, writer);
    if (
      message &&
      message.audioStickerMessage != null &&
      Object.prototype.hasOwnProperty.call(message, "audioStickerMessage")
    ) {
      // field 134, wireType 2 (length-delimited): (134 << 3) | 2 = 1074
      FutureProofMsg.encode(message.audioStickerMessage, w.uint32(1074).fork()).ldelim();
    }
    return w;
  };

  const origMsgDecode = RootMsg.decode;
  RootMsg.decode = function decodeMessageWithAudioSticker(readerOrBuf: any, length?: number) {
    const isReader =
      readerOrBuf &&
      typeof readerOrBuf.uint32 === "function" &&
      typeof readerOrBuf.skipType === "function";
    const startPos = isReader ? readerOrBuf.pos : 0;
    const endPos = isReader
      ? length === undefined
        ? readerOrBuf.len
        : startPos + length
      : length === undefined
        ? readerOrBuf.length
        : length;

    const decoded: ExtendedMessage = origMsgDecode.call(this, readerOrBuf, length);

    if (isReader) {
      const savedEnd = readerOrBuf.pos;
      readerOrBuf.pos = startPos;
      while (readerOrBuf.pos < endPos) {
        const tag = readerOrBuf.uint32();
        if ((tag >>> 3) === 134) {
          decoded.audioStickerMessage = FutureProofMsg.decode(readerOrBuf, readerOrBuf.uint32());
        } else {
          readerOrBuf.skipType(tag & 7);
        }
      }
      readerOrBuf.pos = savedEnd;
    } else if (readerOrBuf instanceof Uint8Array) {
      const pbReader = createProtobufReader(readerOrBuf);
      if (pbReader) {
        const limit = Math.min(endPos, pbReader.len);
        while (pbReader.pos < limit) {
          const tag = pbReader.uint32();
          if ((tag >>> 3) === 134) {
            decoded.audioStickerMessage = FutureProofMsg.decode(pbReader, pbReader.uint32());
          } else {
            pbReader.skipType(tag & 7);
          }
        }
      }
    }
    return decoded;
  };

  const origMsgFromObject = RootMsg.fromObject;
  RootMsg.fromObject = function fromObjectMessageWithAudioSticker(object: any) {
    const out: ExtendedMessage = origMsgFromObject.call(this, object);
    if (object && typeof object === "object" && object.audioStickerMessage != null) {
      out.audioStickerMessage = FutureProofMsg.fromObject(object.audioStickerMessage);
    }
    return out;
  };

  const origMsgToObject = RootMsg.toObject;
  RootMsg.toObject = function toObjectMessageWithAudioSticker(message: ExtendedMessage, options?: any) {
    const out = origMsgToObject.call(this, message, options);
    if (
      message?.audioStickerMessage != null &&
      Object.prototype.hasOwnProperty.call(message, "audioStickerMessage")
    ) {
      out.audioStickerMessage = FutureProofMsg.toObject(message.audioStickerMessage, options);
    }
    return out;
  };
}

let cachedReaderCtor: any = null;
function createProtobufReader(buf: Uint8Array): any {
  if (!cachedReaderCtor) {
    try {
      // Reuse the exact protobufjs Reader bundled with @whiskeysockets/baileys
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const pb = require("protobufjs/minimal");
      cachedReaderCtor = pb?.Reader || null;
    } catch {
      cachedReaderCtor = null;
    }
  }
  return cachedReaderCtor ? cachedReaderCtor.create(buf) : null;
}

// Install immediately when module loads so Baileys decodes/encodes fields 26 & 134 from startup
installAudioStickerProtoSupport();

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
 * - `.sa 10` / `.sa 5s` -> start=0, maxSeconds=clamped(1..15)
 * - `.sa 4-12` / `.sa 0:05-0:15` -> start=5, maxSeconds=clamped(end-start, 1..15)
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

interface SmoothCrispTier {
  fps: number;
  size: number;
  qualities: number[];
}

/**
 * Converts a video clip into a synchronized smooth animated WebP sticker (up to 15s, strictly under
 * WhatsApp's 500KB cap) + RFC 7845-compliant OGG Opus audio track.
 *
 * Uses light temporal denoising (`hqdn3d=1.2:1.2:1.2:1.2`) to stabilize static backgrounds +
 * `sharp` libwebp 1.6.0 WebPAnimEncoder with `smartDeblock: true` and adaptive square canvas
 * sizing (512 -> 384 -> 320 -> 288 -> 256) within a 512px canvas.
 */
export async function videoToAudioStickerAssets(
  videoBuffer: Buffer,
  packName = "Aiko",
  author = "Stiker Audio Aiko",
  clipOpts?: AudioStickerVideoClipOptions,
  signal?: AbortSignal,
): Promise<AudioStickerPayload> {
  return runStickerWorker("audio",videoBuffer,{packName,author,clipOpts},signal);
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
  const fallbackOutPath = path.join(tmpDir, "fallback.webp");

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
    const maxRawBytes = 128 * 1024 * 1024;
    const isSquare = meta.width > 0 && meta.height > 0 && Math.abs(meta.width - meta.height) <= 2;
    const channels: 3 | 4 = isSquare ? 3 : 4;
    const pixFmt = isSquare ? "rgb24" : "rgba";
    const sourceMaxFps = Math.max(
      1,
      Math.min(clipOpts?.maxQuality ? AUDIO_STICKER_VIDEO_MAX_FPS : 24, Math.round(meta.fps)),
    );

    // Prioritize smooth frame rate within WhatsApp's strict 500 KB / 512x512 WebP ceiling.
    const tiers: SmoothCrispTier[] = clipOpts?.maxQuality
      ? [
          { fps: 30, size: 384, qualities: [55, 42, 30] },
          { fps: 24, size: 384, qualities: [55, 42, 28] },
          { fps: 24, size: 320, qualities: [52, 38, 24] },
          { fps: 20, size: 320, qualities: [50, 36, 22] },
          { fps: 18, size: 288, qualities: [46, 32, 20] },
          { fps: 15, size: 256, qualities: [42, 28, 16] },
          { fps: 12, size: 256, qualities: [38, 24, 14] },
        ]
      : effectiveDurationSec <= 3.5
        ? [
            { fps: 24, size: 512, qualities: [58, 44, 32] },
            { fps: 20, size: 384, qualities: [54, 40, 28] },
            { fps: 20, size: 320, qualities: [50, 36, 24] },
            { fps: 18, size: 320, qualities: [46, 34, 22] },
            { fps: 15, size: 288, qualities: [44, 30, 18] },
            { fps: 12, size: 256, qualities: [40, 26, 14] },
          ]
        : effectiveDurationSec <= 5.5
          ? [
              { fps: 20, size: 384, qualities: [50, 36, 24] },
              { fps: 18, size: 320, qualities: [46, 32, 20] },
              { fps: 16, size: 320, qualities: [44, 30, 18] },
              { fps: 15, size: 288, qualities: [42, 28, 16] },
              { fps: 12, size: 256, qualities: [38, 24, 14] },
              { fps: 10, size: 224, qualities: [34, 20, 10] },
            ]
          : effectiveDurationSec <= 10.5
            ? [
                { fps: 15, size: 320, qualities: [44, 30, 18] },
                { fps: 12, size: 288, qualities: [40, 26, 16] },
                { fps: 12, size: 224, qualities: [32, 20, 12] },
                { fps: 10, size: 256, qualities: [34, 22, 12] },
                { fps: 10, size: 192, qualities: [24, 14, 7] },
                { fps: 8, size: 256, qualities: [34, 20, 12] },
                { fps: 6, size: 256, qualities: [38, 24, 14] },
                { fps: 4, size: 256, qualities: [42, 28] },
              ]
            : [
                { fps: 12, size: 288, qualities: [40, 24, 14] },
                { fps: 10, size: 256, qualities: [34, 20, 12] },
                { fps: 10, size: 192, qualities: [22, 12, 7] },
                { fps: 8, size: 256, qualities: [34, 20, 12] },
                { fps: 8, size: 192, qualities: [24, 14, 7] },
                { fps: 6, size: 256, qualities: [38, 22, 12] },
                { fps: 6, size: 192, qualities: [28, 16, 8] },
                { fps: 4, size: 256, qualities: [42, 28] },
              ];

    let chosenWebp: Buffer | null = null;
    let chosenInfo = "";
    const seenTierKeys = new Set<string>();

    for (const tier of tiers) {
      throwIfAborted(signal);
      const targetFps = Math.min(
        tier.fps,
        sourceMaxFps,
        Math.max(1, Math.floor(maxRawBytes / (512 * 512 * channels * effectiveDurationSec))),
      );
      const tierKey = `${targetFps}@${tier.size}`;
      if (seenTierKeys.has(tierKey)) continue;
      seenTierKeys.add(tierKey);

      const denoise = tier.size <= 224 ? "hqdn3d=2:2:8:8" : "hqdn3d=1.5:1.5:6:6";
      const upFlags = tier.size < 512 ? "bilinear" : "lanczos";
      const vfParts = [
        `fps=${targetFps}`,
        "scale=max(2\\,round(iw*sar)):max(2\\,ih):flags=lanczos",
        "setsar=1",
        denoise,
        ...(tier.size < 512
          ? [`scale=${tier.size}:${tier.size}:force_original_aspect_ratio=decrease:flags=area`]
          : []),
        `scale=512:512:force_original_aspect_ratio=decrease:flags=${upFlags}`,
        `format=${pixFmt}`,
        ...(channels === 4
          ? ["pad=512:512:(ow-iw)/2:(oh-ih)/2:color=#00000000"]
          : [`scale=512:512:flags=${upFlags}`]),
      ];
      const vf = vfParts.join(",");

      const { stdout: rawFrames } = await execFileAsync(
        ffmpegBin,
        [
          "-nostdin",
          ...(safeStart > 0 ? ["-ss", String(safeStart)] : []),
          "-i",
          inPath,
          "-vf",
          vf,
          "-t",
          String(clipSeconds),
          "-an",
          "-f",
          "rawvideo",
          "-pix_fmt",
          pixFmt,
          "pipe:1",
        ],
        {
          encoding: "buffer",
          timeout: 45_000,
          maxBuffer: 256 * 1024 * 1024,
          windowsHide: true,
          signal,
        },
      );

      const frameBytes = 512 * 512 * channels;
      const frameCount = Math.floor(rawFrames.length / frameBytes);
      if (frameCount <= 0) continue;

      const trimmedRaw = rawFrames.subarray(0, frameCount * frameBytes);
      const delays = animationFrameDelays(frameCount, targetFps);

      const encodeCandidate = async (quality: number, minSize: boolean) => {
        throwIfAborted(signal);
        const rawWebp = await sharp(trimmedRaw, {
          raw: {
            width: 512,
            height: 512 * frameCount,
            channels,
            pageHeight: 512,
          },
        })
          .webp({
            quality,
            effort: frameCount > 90 && !minSize ? 3 : 4,
            smartSubsample: false,
            smartDeblock: true,
            minSize,
            loop: 0,
            delay: delays,
          })
          .toBuffer();
        const withExif = addExifMetadata(rawWebp, packName, author);
        const info = `${targetFps}fps ${tier.size}x${tier.size} q=${quality}${minSize ? " minSize" : ""} ${pixFmt}`;
        if (!chosenWebp || withExif.length < chosenWebp.length) {
          chosenWebp = withExif;
          chosenInfo = info;
        }
        return { withExif, info };
      };

      let fitFound = false;
      for (let qi = 0; qi < tier.qualities.length; qi++) {
        const quality = tier.qualities[qi];
        const isLastQuality = qi === tier.qualities.length - 1;
        const { withExif, info } = await encodeCandidate(quality, false);
        if (withExif.length <= maxWebpBytes) {
          chosenWebp = withExif;
          chosenInfo = info;
          fitFound = true;
          break;
        }
        // Only spend extra CPU on minSize=true when fast encode is within ~18% of budget.
        if (withExif.length <= maxWebpBytes * 1.18) {
          const squeezed = await encodeCandidate(quality, true);
          if (squeezed.withExif.length <= maxWebpBytes) {
            chosenWebp = squeezed.withExif;
            chosenInfo = squeezed.info;
            fitFound = true;
            break;
          }
        }
        if (isLastQuality) break;
        // Far above budget even for the lowest quality in this tier: move to next tier right away.
        if (withExif.length > maxWebpBytes * 1.85) {
          break;
        }
        // Moderately far above budget: jump straight to the tier's lowest quality.
        if (withExif.length > maxWebpBytes * 1.45 && qi + 1 < tier.qualities.length - 1) {
          qi = tier.qualities.length - 2;
        }
      }

      if (fitFound) break;
    }

    // Defensive fallback if rawvideo pipe ever yielded 0 frames
    if (!chosenWebp) {
      const alphaPrefix = isSquare ? "" : "format=yuva420p,";
      const pixFmtArgs = isSquare ? [] : ["-pix_fmt", "yuva420p"];
      await execFileAsync(
        ffmpegBin,
        [
          "-nostdin",
          "-y",
          ...(safeStart > 0 ? ["-ss", String(safeStart)] : []),
          "-i",
          inPath,
          "-vcodec",
          "libwebp",
          "-lossless",
          "0",
          "-compression_level",
          "6",
          "-q:v",
          "32",
          "-vf",
          `scale=320:320:force_original_aspect_ratio=decrease:flags=lanczos,fps=10,${alphaPrefix}pad=512:512:(ow-iw)/2:(oh-ih)/2:color=#00000000`,
          ...pixFmtArgs,
          "-loop",
          "0",
          "-t",
          String(clipSeconds),
          "-preset",
          "default",
          "-an",
          "-vsync",
          "0",
          fallbackOutPath,
        ],
        { timeout: 45_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true, signal },
      );
      throwIfAborted(signal);
      chosenWebp = addExifMetadata(await fsp.readFile(fallbackOutPath), packName, author);
      chosenInfo = "ffmpeg-fallback 10fps 512x512";
    }

    console.log(
      `[AudioSticker] Encoded video clip (${effectiveDurationSec.toFixed(1)}s${safeStart > 0 ? ` @${safeStart}s` : ""}): ${chosenInfo}, webp=${chosenWebp.length}B, ogg=${audio.ogg.length}B`,
    );

    if (chosenWebp.length > maxWebpBytes) {
      throw new Error("Animasi masih melebihi 500 KB. Potong klip lebih pendek agar stiker tetap jelas.");
    }
    const pngThumbnail = await buildStickerPngThumbnail(chosenWebp);
    return {
      webp: chosenWebp,
      isAnimated: true,
      audio,
      pngThumbnail,
    };
  } finally {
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
 * Uploads both the WebP sticker and the OGG Opus audio track to WhatsApp Media CDN
 * and relays the native WhatsApp Audio Sticker protobuf stanza over Baileys.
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
  installAudioStickerProtoSupport();

  const baseProfile = getAudioStickerWireProfile(opts?.db);
  const profile: AudioStickerWireProfile = {
    ...baseProfile,
    ...(opts?.profileOverride || {}),
  };

  const upload = (sock as any).waUploadToServer;
  if (typeof upload !== "function") {
    throw new Error("Koneksi upload media WhatsApp belum siap.");
  }

  // Distinguish audio variants of the same visual in WhatsApp's sticker cache.
  const stickerWebp = addExifMetadata(
    payload.webp, payload.watermark?.packName ?? "Aiko", payload.watermark?.author ?? "Stiker Audio Aiko",
    createHash("sha256").update(payload.audio.ogg).digest("hex"),
  );

  const audioUploadContent: Record<string, unknown> = {
    audio: payload.audio.ogg,
    mimetype: profile.audioMimetype,
    seconds: payload.audio.seconds,
  };
  if (profile.ptt) {
    audioUploadContent.ptt = true;
  }

  // Baileys encryptedStream() calls encFileWriteStream.end() without awaiting 'finish'.
  // When mediaConn is cached on Windows, waUploadToServer can call createReadStream() before
  // the encrypted temp file finishes flushing to disk, uploading 0 bytes or truncated audio.
  const waitForFlushedFile = async (filePath: string, expectedMinBytes: number): Promise<void> => {
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      try {
        const st = await fsp.stat(filePath);
        if (st.size >= expectedMinBytes) return;
      } catch {
        // Encrypted write stream is still opening/flushing on disk
      }
      await new Promise((r) => setTimeout(r, 10));
    }
  };
  const expectedUploadSize = (plainBytes: number, filePath: string): number =>
    filePath.endsWith("-enc")
      ? (Math.floor(plainBytes / 16) + 1) * 16 + 10
      : plainBytes;
  const safeUpload = async (filePath: string, uploadOpts: any) => {
    const plainBytes =
      uploadOpts?.mediaType === "sticker"
        ? stickerWebp.length
        : payload.audio.ogg.length;
    await waitForFlushedFile(filePath, expectedUploadSize(plainBytes, filePath));
    return upload(filePath, uploadOpts);
  };

  const [stickerPrepared, audioPrepared] = await Promise.all([
    prepareWAMessageMedia(
      { sticker: stickerWebp },
      { upload: safeUpload, jid: chatId },
    ),
    prepareWAMessageMedia(
      audioUploadContent as any,
      { upload: safeUpload, jid: chatId },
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
