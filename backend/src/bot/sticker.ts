import {runStickerWorker} from "./sticker-worker-client";
import {throwIfAborted} from "./cancel";
import sharp, { type Metadata, type OutputInfo, type WebpOptions } from "sharp";
import ffmpeg from "fluent-ffmpeg";
import ffmpegInstaller from "@ffmpeg-installer/ffmpeg";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import os from "os";

const execFileAsync = promisify(execFile);
const ffmpegPath = () => process.env.FFMPEG_PATH || ffmpegInstaller.path;

ffmpeg.setFfmpegPath(ffmpegPath());

/** Strict WhatsApp animated sticker ceiling (500 KB hard limit; keep 5 KB safety headroom). */
export const MAX_ANIMATED_STICKER_BYTES = 495 * 1024;
export const MAX_STICKER_SECONDS = 15;
/** Decoded raw frame memory ceiling inside the isolated sticker worker. */
const MAX_RAW_ANIMATION_BYTES = 128 * 1024 * 1024;
const MIN_ANIMATED_FRAME_DELAY_MS = 10;

export function animationFrameDelays(frameCount: number, fps: number): number[] {
  return Array.from({ length: frameCount }, (_, index) =>
    Math.round((index + 1) * 1000 / fps) - Math.round(index * 1000 / fps),
  );
}

export interface AnimatedFramePlan {
  indices: number[];
  delays: number[];
}

export function thinFramePlan(
  indices: number[],
  delays: number[],
  targetCount: number,
): AnimatedFramePlan {
  if (targetCount >= indices.length || indices.length <= 1) {
    return { indices: [...indices], delays: [...delays] };
  }
  const safeTarget = Math.max(1, Math.floor(targetCount));
  const keptIndices: number[] = [];
  const keptDelays: number[] = [];
  let lastBucket = -1;
  for (let i = 0; i < indices.length; i++) {
    const bucket = Math.floor((i * safeTarget) / indices.length);
    if (bucket !== lastBucket) {
      keptIndices.push(indices[i]);
      keptDelays.push(delays[i]);
      lastBucket = bucket;
    } else {
      keptDelays[keptDelays.length - 1] += delays[i];
    }
  }
  return { indices: keptIndices, delays: keptDelays };
}

export function buildGifFramePlan(
  rawDelays: number[] | undefined,
  pageCount: number,
  maxDurationMs: number,
  maxFrames: number,
): AnimatedFramePlan {
  const safePages = Math.max(0, Math.floor(pageCount));
  if (safePages === 0) return { indices: [], delays: [] };

  const indices: number[] = [];
  const delays: number[] = [];
  let elapsedMs = 0;
  for (let i = 0; i < safePages; i++) {
    if (elapsedMs >= maxDurationMs) break;
    const raw = rawDelays?.[i];
    const normalized =
      typeof raw === "number" && Number.isFinite(raw) && raw > 0
        ? Math.max(MIN_ANIMATED_FRAME_DELAY_MS, Math.round(raw))
        : 100;
    if (elapsedMs + normalized <= maxDurationMs) {
      indices.push(i);
      delays.push(normalized);
      elapsedMs += normalized;
    } else {
      const remaining = Math.max(MIN_ANIMATED_FRAME_DELAY_MS, Math.round(maxDurationMs - elapsedMs));
      indices.push(i);
      delays.push(remaining);
      elapsedMs = maxDurationMs;
      break;
    }
  }
  if (indices.length > maxFrames) {
    return thinFramePlan(indices, delays, maxFrames);
  }
  return { indices, delays };
}

export function ptsTimesToFrameDelays(
  ptsTimes: number[],
  frameCount: number,
  fallbackDurationSec?: number,
  fallbackFps = 30,
): number[] {
  if (frameCount <= 0) return [];
  if (frameCount === 1) return [100];
  if (ptsTimes.length < frameCount) {
    const safeFps = Number.isFinite(fallbackFps) && fallbackFps > 0 ? fallbackFps : 30;
    return animationFrameDelays(frameCount, safeFps).map((d) =>
      Math.max(MIN_ANIMATED_FRAME_DELAY_MS, d),
    );
  }

  const base = ptsTimes[0];
  const delays: number[] = [];
  let assignedMs = 0;
  for (let i = 0; i < frameCount - 1; i++) {
    const targetMs = Math.round((ptsTimes[i + 1] - base) * 1000);
    const delay = Math.max(MIN_ANIMATED_FRAME_DELAY_MS, targetMs - assignedMs);
    delays.push(delay);
    assignedMs += delay;
  }

  const sorted = [...delays].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] || Math.round(1000 / Math.max(1, fallbackFps));
  let lastDelay = median;
  if (fallbackDurationSec && Number.isFinite(fallbackDurationSec) && fallbackDurationSec > 0) {
    const remaining = Math.round(fallbackDurationSec * 1000) - assignedMs;
    if (remaining >= MIN_ANIMATED_FRAME_DELAY_MS && remaining <= Math.max(median * 4, 15_000)) {
      lastDelay = remaining;
    }
  }
  delays.push(Math.max(MIN_ANIMATED_FRAME_DELAY_MS, lastDelay));
  return delays;
}

export function isGifBuffer(buffer: Buffer): boolean {
  if (!Buffer.isBuffer(buffer) || buffer.length < 6) return false;
  const sig = buffer.toString("ascii", 0, 6);
  return sig === "GIF87a" || sig === "GIF89a";
}

export function isAnimatedWebpBuffer(buffer: Buffer): boolean {
  if (
    !Buffer.isBuffer(buffer) ||
    buffer.length < 21 ||
    buffer.toString("ascii", 0, 4) !== "RIFF" ||
    buffer.toString("ascii", 8, 12) !== "WEBP"
  ) {
    return false;
  }
  if (buffer.toString("ascii", 12, 16) === "VP8X" && (buffer.readUInt8(20) & 0x02) !== 0) {
    return true;
  }
  return buffer.includes(Buffer.from("ANIM"));
}

export interface StickerWatermarkSpec {
  packName: string;
  author: string;
}

/**
 * Parses `.wm` argument text into WhatsApp sticker pack name & publisher (author).
 * Examples:
 * - "kira" -> { packName: "kira", author: "" }
 * - "kira | Aiko" -> { packName: "kira", author: "Aiko" }
 */
export function parseStickerWatermark(rawInput: string): StickerWatermarkSpec | null {
  const cleaned = rawInput.replace(/\s+/g, " ").trim();
  if (!cleaned) return null;

  const pipeIdx = cleaned.indexOf("|");
  let packName: string;
  let author: string;

  if (pipeIdx >= 0) {
    const left = cleaned.slice(0, pipeIdx).trim();
    const right = cleaned.slice(pipeIdx + 1).trim();
    packName = left || right;
    author = right;
  } else {
    packName = cleaned;
    author = "";
  }

  packName = packName.slice(0, 60).trim();
  author = author.slice(0, 60).trim();
  if (!packName) return null;
  return { packName, author };
}

/**
 * Adds or cleanly replaces WhatsApp sticker EXIF metadata (Pack name & Author)
 * in a WebP buffer (preserving static & animated frames without re-encoding).
 */
export function addExifMetadata(
  webpBuffer: Buffer,
  packName: string = "Aiko",
  author: string = "Stiker Aiko",
  audioSha256?: string,
): Buffer {
  try {
    const isDefaultPack =
      (packName === "Aiko" && author === "Stiker Aiko") ||
      (packName === "Anime Waifu" && author === "AIKO.OS");
    const packId = isDefaultPack
      ? "com.aiko.os.waifupack"
      : `com.aiko.os.wm.${crypto
          .createHash("sha1")
          .update(`${packName}|${author}`)
          .digest("hex")
          .slice(0, 12)}`;

    const json = {
      "sticker-pack-id": audioSha256 ? `${packId}.audio.${audioSha256}` : packId,
      "sticker-pack-name": packName,
      "sticker-pack-publisher": author,
      emojis: ["🌸", "💖"],
    };

    const jsonBuffer = Buffer.from(JSON.stringify(json), "utf-8");
    const exifAttr = Buffer.from([
      0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x41, 0x57,
      0x07, 0x00, 0x00, 0x00, 0x00, 0x00, 0x16, 0x00, 0x00, 0x00,
    ]);
    exifAttr.writeUInt32LE(jsonBuffer.length, 14);

    const exifPayload = Buffer.concat([exifAttr, jsonBuffer]);
    const exifChunkLength = exifPayload.length;
    const padding =
      exifChunkLength % 2 !== 0 ? Buffer.from([0x00]) : Buffer.alloc(0);

    const exifChunkHeader = Buffer.alloc(8);
    exifChunkHeader.write("EXIF", 0, 4, "ascii");
    exifChunkHeader.writeUInt32LE(exifChunkLength, 4);

    const exifChunk = Buffer.concat([exifChunkHeader, exifPayload, padding]);

    // Validate WebP RIFF header
    if (
      webpBuffer.length < 12 ||
      webpBuffer.toString("ascii", 0, 4) !== "RIFF" ||
      webpBuffer.toString("ascii", 8, 12) !== "WEBP"
    ) {
      return webpBuffer;
    }

    // Parse RIFF chunks and strip any previous EXIF chunks so new watermark always takes effect
    let vp8xChunk: Buffer | null = null;
    const otherChunks: Buffer[] = [];
    let hasAlphaSignal = false;
    let hasAnimSignal = false;
    let offset = 12;

    while (offset + 8 <= webpBuffer.length) {
      const fourCC = webpBuffer.toString("ascii", offset, offset + 4);
      const chunkSize = webpBuffer.readUInt32LE(offset + 4);
      const paddedSize = chunkSize + (chunkSize % 2);
      const chunkEnd = offset + 8 + paddedSize;
      if (chunkEnd > webpBuffer.length) {
        // Truncated/non-standard trailing chunk: preserve remainder safely
        otherChunks.push(webpBuffer.subarray(offset));
        break;
      }

      if (fourCC === "EXIF") {
        // Strip old EXIF metadata so replaced watermark is the sole EXIF chunk
      } else if (fourCC === "VP8X" && chunkSize === 10 && !vp8xChunk) {
        const copy = Buffer.from(webpBuffer.subarray(offset, chunkEnd));
        copy.writeUInt8(copy.readUInt8(8) | 0x08, 8); // Set EXIF flag bit
        vp8xChunk = copy;
      } else {
        if (fourCC === "ALPH" || fourCC === "VP8L") hasAlphaSignal = true;
        if (fourCC === "ANIM") hasAnimSignal = true;
        otherChunks.push(webpBuffer.subarray(offset, chunkEnd));
      }

      offset = chunkEnd;
    }

    if (!vp8xChunk) {
      // Construct VP8X extended header (canvas 512x512 = 511 in 24-bit LE)
      vp8xChunk = Buffer.alloc(18);
      vp8xChunk.write("VP8X", 0, 4, "ascii");
      vp8xChunk.writeUInt32LE(10, 4);
      vp8xChunk.writeUInt8(
        0x08 | (hasAlphaSignal ? 0x10 : 0x00) | (hasAnimSignal ? 0x02 : 0x00),
        8,
      );
      vp8xChunk.writeUInt8(255, 12);
      vp8xChunk.writeUInt8(1, 13);
      vp8xChunk.writeUInt8(0, 14);
      vp8xChunk.writeUInt8(255, 15);
      vp8xChunk.writeUInt8(1, 16);
      vp8xChunk.writeUInt8(0, 17);
    }

    const riffHeader = Buffer.from(webpBuffer.subarray(0, 12));
    const combined = Buffer.concat([riffHeader, vp8xChunk, ...otherChunks, exifChunk]);
    combined.writeUInt32LE(combined.length - 8, 4);
    return combined;
  } catch (error) {
    console.error("[Sticker] Failed to inject EXIF metadata:", error);
    return webpBuffer;
  }
}

/**
 * Converts image buffer (JPEG, PNG, etc.) to WhatsApp WebP sticker (512x512)
 */
export async function imageToSticker(
  imageBuffer: Buffer,
  packName: string = "Aiko",
  author: string = "Stiker Aiko",
): Promise<Buffer> {
  try {
    const webpBuffer = await sharp(imageBuffer)
      .resize(512, 512, {
        fit: "contain",
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      })
      .webp({ quality: 80, effort: 4 })
      .toBuffer();

    return addExifMetadata(webpBuffer, packName, author);
  } catch (error) {
    console.error("[Sticker] imageToSticker conversion failed:", error);
    throw new Error(
      `Failed to convert image to sticker: ${(error as Error).message}`,
    );
  }
}

/**
 * Replaces EXIF pack name & author watermark on an existing WebP sticker (static or animated),
 * preserving animation frames and transparency without re-encoding.
 */
export async function watermarkSticker(
  stickerBuffer: Buffer,
  packName: string,
  author: string,
): Promise<Buffer> {
  if (!Buffer.isBuffer(stickerBuffer) || stickerBuffer.length === 0) {
    throw new Error("Data stiker kosong atau tidak valid.");
  }
  const isWebp =
    stickerBuffer.length >= 12 &&
    stickerBuffer.toString("ascii", 0, 4) === "RIFF" &&
    stickerBuffer.toString("ascii", 8, 12) === "WEBP";
  if (isWebp) {
    return addExifMetadata(stickerBuffer, packName, author);
  }
  return imageToSticker(stickerBuffer, packName, author);
}

/**
 * Converts a WhatsApp WebP sticker buffer (static or animated first frame) to PNG.
 * Uses sharp first for speed and alpha preservation, falling back to ffmpeg if needed.
 */
export async function stickerToPng(stickerBuffer: Buffer): Promise<Buffer> {
  if (!Buffer.isBuffer(stickerBuffer) || stickerBuffer.length === 0) {
    throw new Error("Data stiker kosong atau tidak valid.");
  }

  try {
    const pngBuffer = await sharp(stickerBuffer, { animated: false, page: 0 })
      .png({ compressionLevel: 6 })
      .toBuffer();
    if (pngBuffer.length > 0) return pngBuffer;
  } catch (sharpErr) {
    console.warn(
      "[Sticker] sharp stickerToPng failed, trying ffmpeg fallback:",
      sharpErr instanceof Error ? sharpErr.message : sharpErr,
    );
  }

  const randomId = `${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
  const tempInPath = path.join(os.tmpdir(), `aiko_toimg_in_${randomId}.webp`);
  const tempOutPath = path.join(os.tmpdir(), `aiko_toimg_out_${randomId}.png`);

  try {
    await fs.promises.writeFile(tempInPath, stickerBuffer);

    await new Promise<void>((resolve, reject) => {
      ffmpeg(tempInPath)
        .inputOptions(["-y"])
        .outputOptions(["-vframes 1", "-vcodec png"])
        .toFormat("image2")
        .save(tempOutPath)
        .on("end", () => resolve())
        .on("error", (err) => reject(err));
    });

    const pngFallback = await fs.promises.readFile(tempOutPath);
    if (pngFallback.length === 0) {
      throw new Error("Hasil konversi PNG kosong.");
    }
    return pngFallback;
  } catch (error) {
    console.error("[Sticker] stickerToPng conversion failed:", error);
    throw new Error(
      `Failed to convert sticker to PNG: ${(error as Error).message}`,
    );
  } finally {
    try {
      if (fs.existsSync(tempInPath)) await fs.promises.unlink(tempInPath);
      if (fs.existsSync(tempOutPath)) await fs.promises.unlink(tempOutPath);
    } catch (cleanupErr) {
      console.warn("[Sticker] Temporary file cleanup warning:", cleanupErr);
    }
  }
}

function detectAnimatedInputExtension(buffer: Buffer): string {
  if (isGifBuffer(buffer)) return ".gif";
  if (
    buffer.length >= 12 &&
    buffer.toString("ascii", 0, 4) === "RIFF" &&
    buffer.toString("ascii", 8, 12) === "WEBP"
  ) {
    return ".webp";
  }
  if (
    buffer.length >= 4 &&
    buffer[0] === 0x1a &&
    buffer[1] === 0x45 &&
    buffer[2] === 0xdf &&
    buffer[3] === 0xa3
  ) {
    return ".webm";
  }
  return ".mp4";
}

/**
 * Converts a short video or animated GIF buffer (GIF87a/GIF89a, Tenor/Giphy MP4 GIF, WebM, WebP)
 * to a WhatsApp-compliant 512x512 transparent animated WebP sticker strictly under 500 KB.
 */
export async function videoToSticker(
  videoBuffer: Buffer,
  packName = "Anime Waifu",
  author = "AIKO.OS",
  maxSeconds = MAX_STICKER_SECONDS,
  signal?: AbortSignal,
): Promise<Buffer> {
  return runStickerWorker("video",videoBuffer,{packName,author,maxSeconds},signal);
}

interface ProbedAnimatedVideoMeta {
  durationSec: number | null;
  width: number;
  height: number;
  displayWidth: number;
  fps: number | null;
}

async function probeAnimatedVideoMetadata(
  ffmpegBin: string,
  inPath: string,
  signal?: AbortSignal,
): Promise<ProbedAnimatedVideoMeta> {
  throwIfAborted(signal);
  let stderr = "";
  try {
    const res = await execFileAsync(ffmpegBin, ["-hide_banner", "-i", inPath], {
      timeout: 10_000,
      maxBuffer: 2 * 1024 * 1024,
      windowsHide: true,
      signal,
    });
    stderr = String(res.stderr || "");
  } catch (err) {
    throwIfAborted(signal);
    stderr = String((err as { stderr?: string | Buffer })?.stderr || "");
  }

  let durationSec: number | null = null;
  const durMatch = stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  if (durMatch) {
    const parsed = Number(durMatch[1]) * 3600 + Number(durMatch[2]) * 60 + Number(durMatch[3]);
    if (Number.isFinite(parsed) && parsed > 0) {
      durationSec = parsed;
    }
  }

  let width = 0;
  let height = 0;
  let displayWidth = 0;
  let fps: number | null = null;
  const vidLine = stderr.split(/\r?\n/).find((line) => /Stream\s+#\d+:\d+.*Video:/.test(line)) || "";
  const dimMatch = vidLine.match(/,\s*(\d{2,5})x(\d{2,5})\b/);
  if (dimMatch) {
    width = Number(dimMatch[1]);
    height = Number(dimMatch[2]);
    displayWidth = width;
    const sarMatch = vidLine.match(/\bSAR\s+(\d+):(\d+)\b/);
    if (sarMatch) {
      const sarNum = Number(sarMatch[1]);
      const sarDen = Number(sarMatch[2]);
      if (sarNum > 0 && sarDen > 0) {
        displayWidth = Math.max(2, Math.round((width * sarNum) / sarDen));
      }
    }
  }
  const fpsMatch =
    vidLine.match(/,\s*(\d+(?:\.\d+)?)\s*fps\b/) ||
    vidLine.match(/,\s*(\d+(?:\.\d+)?)\s*tbr\b/);
  if (fpsMatch) {
    const parsed = Number(fpsMatch[1]);
    if (Number.isFinite(parsed) && parsed >= 0.5 && parsed <= 120) {
      fps = parsed;
    }
  }

  return { durationSec, width, height, displayWidth, fps };
}

async function encodeSingleFrameSticker(
  rawFrame: Buffer,
  channels: 3 | 4,
  packName: string,
  author: string,
  tryLossless: boolean,
): Promise<Buffer> {
  const staticSoftCap = 100 * 1024;
  if (tryLossless) {
    const lossless = addExifMetadata(
      await sharp(rawFrame, { raw: { width: 512, height: 512, channels } })
        .webp({ lossless: true, effort: 4 })
        .toBuffer(),
      packName,
      author,
    );
    if (lossless.length <= staticSoftCap) return lossless;
  }
  for (const quality of [92, 80]) {
    const webp = addExifMetadata(
      await sharp(rawFrame, { raw: { width: 512, height: 512, channels } })
        .webp({ quality, effort: 4 })
        .toBuffer(),
      packName,
      author,
    );
    if (webp.length <= staticSoftCap || quality === 80) return webp;
  }
  // Unreachable because the loop returns on quality === 80
  throw new Error("Gagal encode frame tunggal stiker.");
}

async function encodeRawFramesToFitBudget(
  rawBuf: Buffer,
  frameCount: number,
  channels: 3 | 4,
  delays: number[],
  packName: string,
  author: string,
  options: {
    tryLossless: boolean;
    maxQuality: number;
    minQuality: number;
    effort?: number;
    allowMinSize?: boolean;
    signal?: AbortSignal;
  },
): Promise<{ sticker: Buffer | null; smallest: Buffer | null }> {
  const frameBytes = 512 * 512 * channels;
  const effort = options.effort ?? (frameCount > 60 ? 3 : 4);
  let smallest: Buffer | null = null;
  let nudgedRaw: Buffer | null = null;

  const trackSmallest = (candidate: Buffer) => {
    if (!smallest || candidate.length < smallest.length) {
      smallest = candidate;
    }
  };

  const ensureAnimated = async (webp: Buffer): Promise<Buffer> => {
    if (frameCount <= 1 || isAnimatedWebpBuffer(webp)) return webp;
    // libwebp's WebPAnimEncoder collapses 100%-identical frames (e.g. solid-color clips)
    // into a single static frame; nudge 1 opaque pixel LSB on frame 1 so multi-frame videos
    // stay genuine animated WebP containers without any visible change.
    if (!nudgedRaw) {
      nudgedRaw = Buffer.from(rawBuf);
      const frame1Offset = frameBytes;
      for (let p = 0; p < frameBytes; p += channels) {
        if (channels === 3 || nudgedRaw[frame1Offset + p + 3] > 0) {
          const cur = nudgedRaw[frame1Offset + p + 2];
          nudgedRaw[frame1Offset + p + 2] = cur === 255 ? 254 : cur + 1;
          break;
        }
      }
    }
    return sharp(nudgedRaw, {
      raw: {
        width: 512,
        height: 512 * frameCount,
        channels,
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
  };

  const encodeWith = async (webpOpts: WebpOptions): Promise<Buffer> => {
    throwIfAborted(options.signal);
    let rawWebp: Buffer = await sharp(rawBuf, {
      raw: {
        width: 512,
        height: 512 * frameCount,
        channels,
        pageHeight: 512,
      },
    })
      .webp({
        minSize: false,
        ...webpOpts,
        loop: 0,
        delay: delays,
      })
      .toBuffer();
    rawWebp = await ensureAnimated(rawWebp);
    const withExif = addExifMetadata(rawWebp, packName, author);
    trackSmallest(withExif);
    return withExif;
  };

  if (options.tryLossless) {
    const fastLossless = await encodeWith({
      lossless: true,
      effort: frameCount <= 16 ? 4 : 1,
    });
    if (fastLossless.length <= MAX_ANIMATED_STICKER_BYTES) {
      return { sticker: fastLossless, smallest };
    }
    if (frameCount > 16 && fastLossless.length <= MAX_ANIMATED_STICKER_BYTES * 1.18) {
      const tightLossless = await encodeWith({
        lossless: true,
        effort: 5,
      });
      if (tightLossless.length <= MAX_ANIMATED_STICKER_BYTES) {
        return { sticker: tightLossless, smallest };
      }
    }
  }

  const encodeLossy = (quality: number, minSize = false) =>
    encodeWith({
      quality,
      effort: minSize ? 4 : effort,
      smartDeblock: quality < 75,
      minSize,
    });

  const qMax = Math.max(options.minQuality, Math.min(98, options.maxQuality));
  const qMin = Math.max(6, Math.min(qMax, options.minQuality));
  const qProbe = Math.max(qMin, Math.min(qMax, 90));

  const trySqueeze = async (candidate: Buffer, quality: number): Promise<Buffer | null> => {
    if (!options.allowMinSize) return null;
    if (candidate.length > MAX_ANIMATED_STICKER_BYTES * 1.18) return null;
    const squeezed = await encodeLossy(quality, true);
    return squeezed.length <= MAX_ANIMATED_STICKER_BYTES ? squeezed : null;
  };

  const probeSticker = await encodeLossy(qProbe);
  if (probeSticker.length <= MAX_ANIMATED_STICKER_BYTES) {
    if (qMax > qProbe && probeSticker.length <= MAX_ANIMATED_STICKER_BYTES * 0.78) {
      const topSticker = await encodeLossy(qMax);
      if (topSticker.length <= MAX_ANIMATED_STICKER_BYTES) {
        return { sticker: topSticker, smallest };
      }
    }
    return { sticker: probeSticker, smallest };
  }

  if (qProbe === qMin) {
    const squeezed = await trySqueeze(probeSticker, qProbe);
    return { sticker: squeezed, smallest };
  }

  const ratio = probeSticker.length / MAX_ANIMATED_STICKER_BYTES;
  if (ratio > 2.6) {
    const minSticker = await encodeLossy(qMin);
    if (minSticker.length > MAX_ANIMATED_STICKER_BYTES) {
      const squeezed = await trySqueeze(minSticker, qMin);
      return { sticker: squeezed, smallest };
    }
    if (minSticker.length <= MAX_ANIMATED_STICKER_BYTES * 0.82 && qProbe - qMin >= 16) {
      const midQ = Math.round((qMin + qProbe) / 2);
      const midSticker = await encodeLossy(midQ);
      if (midSticker.length <= MAX_ANIMATED_STICKER_BYTES) {
        return { sticker: midSticker, smallest };
      }
    }
    return { sticker: minSticker, smallest };
  }

  const stepDown = ratio <= 1.25 ? 12 : ratio <= 1.65 ? 22 : 34;
  const qNext = Math.max(qMin, qProbe - stepDown);
  const nextSticker = await encodeLossy(qNext);
  if (nextSticker.length <= MAX_ANIMATED_STICKER_BYTES) {
    if (nextSticker.length <= MAX_ANIMATED_STICKER_BYTES * 0.84 && qProbe - qNext >= 10) {
      const refQ = Math.round((qNext + qProbe) / 2);
      const refSticker = await encodeLossy(refQ);
      if (refSticker.length <= MAX_ANIMATED_STICKER_BYTES) {
        return { sticker: refSticker, smallest };
      }
    }
    return { sticker: nextSticker, smallest };
  }

  if (qNext > qMin && !(nextSticker.length > MAX_ANIMATED_STICKER_BYTES * 1.45 && qNext - qMin <= 16)) {
    const minSticker = await encodeLossy(qMin);
    if (minSticker.length <= MAX_ANIMATED_STICKER_BYTES) {
      if (minSticker.length <= MAX_ANIMATED_STICKER_BYTES * 0.84 && qNext - qMin >= 14) {
        const refQ = Math.round((qMin + qNext) / 2);
        const refSticker = await encodeLossy(refQ);
        if (refSticker.length <= MAX_ANIMATED_STICKER_BYTES) {
          return { sticker: refSticker, smallest };
        }
      }
      return { sticker: minSticker, smallest };
    }
    const squeezed = await trySqueeze(minSticker, qMin);
    if (squeezed) return { sticker: squeezed, smallest };
  } else {
    const squeezed = await trySqueeze(nextSticker, qNext);
    if (squeezed) return { sticker: squeezed, smallest };
  }

  return { sticker: null, smallest };
}

async function encodeNativeAnimatedImageSticker(
  inputBuffer: Buffer,
  packName: string,
  author: string,
  clipSeconds: number,
  signal?: AbortSignal,
): Promise<{ sticker: Buffer | null; smallest: Buffer | null } | null> {
  throwIfAborted(signal);
  let meta: Metadata;
  try {
    meta = await sharp(inputBuffer, { animated: true }).metadata();
  } catch {
    return null;
  }

  const pageCount = meta.pages || 1;
  const srcW = meta.width || 0;
  const srcH = meta.pageHeight || meta.height || 0;
  if (srcW <= 0 || srcH <= 0) return null;

  const maxDurationMs = Math.round(clipSeconds * 1000);

  // Zero-reencode fast path for animated WebP inputs that already satisfy WhatsApp's spec.
  if (isAnimatedWebpBuffer(inputBuffer) && pageCount > 1 && srcW === 512 && srcH === 512) {
    const fullDelays = Array.from({ length: pageCount }, (_, i) => {
      const raw = meta.delay?.[i];
      return typeof raw === "number" && Number.isFinite(raw) && raw > 0
        ? Math.max(MIN_ANIMATED_FRAME_DELAY_MS, Math.round(raw))
        : 100;
    });
    const totalMs = fullDelays.reduce((sum, d) => sum + d, 0);
    if (totalMs <= maxDurationMs + 50) {
      const direct = addExifMetadata(inputBuffer, packName, author);
      if (direct.length <= MAX_ANIMATED_STICKER_BYTES) {
        return { sticker: direct, smallest: direct };
      }
    }
  }

  if (pageCount <= 1) {
    const rawSingle = await sharp(inputBuffer, { animated: false, page: 0 })
      .resize(512, 512, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .ensureAlpha()
      .raw()
      .toBuffer();
    const sticker = await encodeSingleFrameSticker(rawSingle, 4, packName, author, true);
    return { sticker, smallest: sticker };
  }

  const maxRgbaFrames = Math.max(2, Math.floor(MAX_RAW_ANIMATION_BYTES / (512 * 512 * 4)));
  const basePlan = buildGifFramePlan(meta.delay, pageCount, maxDurationMs, maxRgbaFrames);
  if (basePlan.indices.length === 0) return null;

  const pagesToLoad = basePlan.indices[basePlan.indices.length - 1] + 1;
  const decodedInputBytes = srcW * srcH * 4 * pagesToLoad;
  if (decodedInputBytes > MAX_RAW_ANIMATION_BYTES) {
    // Very high-resolution multi-frame GIF/WebP: let FFmpeg stream-scale in bounded memory.
    return null;
  }

  throwIfAborted(signal);
  let decodedAll: { data: Buffer; info: OutputInfo };
  try {
    decodedAll = await sharp(inputBuffer, { animated: true, pages: pagesToLoad })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
  } catch {
    return null;
  }

  const decodedW = decodedAll.info.width;
  const decodedH = srcH;
  const decodedPages = Math.floor(decodedAll.info.height / decodedH);
  if (decodedW <= 0 || decodedH <= 0 || decodedPages <= basePlan.indices[basePlan.indices.length - 1]) {
    return null;
  }
  const srcFrameBytes = decodedW * decodedH * 4;

  const buildStackedFrames = async (plan: AnimatedFramePlan, innerSize: number): Promise<Buffer> => {
    const isContiguousFull =
      plan.indices.length === decodedPages &&
      plan.indices[0] === 0 &&
      plan.indices[plan.indices.length - 1] === decodedPages - 1;
    if (innerSize === 512 && decodedW === 512 && decodedH === 512 && isContiguousFull) {
      return decodedAll.data.subarray(0, decodedPages * srcFrameBytes);
    }

    const frames: Buffer[] = [];
    for (const idx of plan.indices) {
      throwIfAborted(signal);
      const slice = decodedAll.data.subarray(idx * srcFrameBytes, (idx + 1) * srcFrameBytes);
      if (innerSize === 512 && decodedW === 512 && decodedH === 512) {
        frames.push(slice);
      } else if (innerSize >= 512 || Math.max(decodedW, decodedH) <= innerSize) {
        frames.push(
          await sharp(slice, { raw: { width: decodedW, height: decodedH, channels: 4 } })
            .resize(512, 512, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } })
            .raw()
            .toBuffer(),
        );
      } else {
        const softened = await sharp(slice, { raw: { width: decodedW, height: decodedH, channels: 4 } })
          .resize(innerSize, innerSize, { fit: "inside" })
          .raw()
          .toBuffer({ resolveWithObject: true });
        frames.push(
          await sharp(softened.data, {
            raw: { width: softened.info.width, height: softened.info.height, channels: 4 },
          })
            .resize(512, 512, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } })
            .raw()
            .toBuffer(),
        );
      }
    }
    return Buffer.concat(frames);
  };

  if (basePlan.indices.length === 1) {
    const rawSingle = await buildStackedFrames(basePlan, 512);
    const sticker = await encodeSingleFrameSticker(rawSingle, 4, packName, author, true);
    return { sticker, smallest: sticker };
  }

  const totalDurationSec = Math.max(
    0.1,
    basePlan.delays.reduce((sum, d) => sum + d, 0) / 1000,
  );
  const nativeFps = basePlan.indices.length / totalDurationSec;
  const maxSrcDim = Math.max(decodedW, decodedH);

  const plansToTry: Array<{
    plan: AnimatedFramePlan;
    innerSize: number;
    tryLossless: boolean;
    maxQuality: number;
    minQuality: number;
    maxPrevOvershoot?: number;
  }> = [
    {
      plan: basePlan,
      innerSize: 512,
      tryLossless: basePlan.indices.length <= 90,
      maxQuality: 96,
      minQuality: 44,
    },
  ];

  if (maxSrcDim > 384) {
    plansToTry.push({ plan: basePlan, innerSize: 384, tryLossless: false, maxQuality: 68, minQuality: 38, maxPrevOvershoot: 1.32 });
  }
  if (maxSrcDim > 320) {
    plansToTry.push({ plan: basePlan, innerSize: 320, tryLossless: false, maxQuality: 62, minQuality: 36, maxPrevOvershoot: 1.52 });
  }

  const fallbackSteps: Array<{ fps: number; innerSize: number; maxQuality: number; minQuality: number }> = [
    { fps: 20, innerSize: 384, maxQuality: 74, minQuality: 38 },
    { fps: 15, innerSize: 384, maxQuality: 68, minQuality: 36 },
    { fps: 12, innerSize: 320, maxQuality: 60, minQuality: 34 },
    { fps: 10, innerSize: 320, maxQuality: 54, minQuality: 32 },
    { fps: 8, innerSize: 288, maxQuality: 48, minQuality: 30 },
    { fps: 6, innerSize: 256, maxQuality: 44, minQuality: 28 },
    { fps: 4, innerSize: 256, maxQuality: 42, minQuality: 26 },
  ];

  const seenKeys = new Set<string>(
    plansToTry.map((entry) => `${entry.plan.indices.length}@${Math.min(entry.innerSize, maxSrcDim)}`),
  );
  for (const step of fallbackSteps) {
    const targetFrames = Math.max(2, Math.round(totalDurationSec * step.fps));
    const effectiveInner = Math.min(step.innerSize, maxSrcDim);
    const plan =
      targetFrames < basePlan.indices.length && step.fps < nativeFps * 0.95
        ? thinFramePlan(basePlan.indices, basePlan.delays, targetFrames)
        : basePlan;
    const key = `${plan.indices.length}@${effectiveInner}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    plansToTry.push({
      plan,
      innerSize: step.innerSize,
      tryLossless: false,
      maxQuality: step.maxQuality,
      minQuality: step.minQuality,
    });
  }

  let smallest: Buffer | null = null;
  let lastNativeSmallestBytes: number | null = null;
  for (const entry of plansToTry) {
    throwIfAborted(signal);
    if (
      entry.maxPrevOvershoot !== undefined &&
      lastNativeSmallestBytes !== null &&
      lastNativeSmallestBytes > MAX_ANIMATED_STICKER_BYTES * entry.maxPrevOvershoot
    ) {
      continue;
    }
    const stacked = await buildStackedFrames(entry.plan, entry.innerSize);
    const res = await encodeRawFramesToFitBudget(
      stacked,
      entry.plan.indices.length,
      4,
      entry.plan.delays,
      packName,
      author,
      {
        tryLossless: entry.tryLossless,
        maxQuality: entry.maxQuality,
        minQuality: entry.minQuality,
        signal,
      },
    );
    if (res.smallest) {
      if (entry.plan === basePlan) {
        lastNativeSmallestBytes = res.smallest.length;
      }
      if (!smallest || res.smallest.length < smallest.length) {
        smallest = res.smallest;
      }
    }
    if (res.sticker) {
      return { sticker: res.sticker, smallest };
    }
  }

  return { sticker: null, smallest };
}

async function extractFfmpegVideoFrames(
  tempInPath: string,
  clipSeconds: number,
  innerSize: number,
  channels: 3 | 4,
  options: {
    fps: number | null;
    maxFrames?: number;
    includeShowinfo?: boolean;
    denoise?: string;
    smoothScale?: boolean;
    signal?: AbortSignal;
  },
): Promise<{ rawFrames: Buffer; frameCount: number; ptsTimes: number[] }> {
  const pixFmt = channels === 3 ? "rgb24" : "rgba";
  const downFlags = options.smoothScale && innerSize < 512 ? "area" : "lanczos";
  const upFlags = options.smoothScale && innerSize < 512 ? "bilinear" : "lanczos";
  const vfParts = [
    ...(options.fps !== null ? [`fps=${options.fps}`] : []),
    "scale=max(2\\,round(iw*sar)):max(2\\,ih):flags=lanczos",
    "setsar=1",
    ...(options.denoise ? [options.denoise] : []),
    ...(innerSize < 512
      ? [`scale=${innerSize}:${innerSize}:force_original_aspect_ratio=decrease:flags=${downFlags}`]
      : []),
    `scale=512:512:force_original_aspect_ratio=decrease:flags=${upFlags}`,
    `format=${pixFmt}`,
    ...(channels === 4
      ? ["pad=512:512:(ow-iw)/2:(oh-ih)/2:color=#00000000"]
      : [`scale=512:512:flags=${upFlags}`]),
    ...(options.includeShowinfo ? ["showinfo"] : []),
  ];

  const args = [
    "-nostdin",
    "-y",
    "-i",
    tempInPath,
    "-t",
    String(clipSeconds),
    "-an",
    ...(options.fps === null ? ["-vsync", "0"] : []),
    ...(options.maxFrames ? ["-frames:v", String(options.maxFrames)] : []),
    "-vf",
    vfParts.join(","),
    "-f",
    "rawvideo",
    "-pix_fmt",
    pixFmt,
    "pipe:1",
  ];

  const { stdout, stderr } = await execFileAsync(ffmpegPath(), args, {
    encoding: "buffer",
    timeout: 45_000,
    signal: options.signal,
    maxBuffer: 256 * 1024 * 1024,
    windowsHide: true,
  });

  const frameBytes = 512 * 512 * channels;
  const frameCount = Math.floor(stdout.length / frameBytes);
  const ptsTimes: number[] = [];
  if (options.includeShowinfo && stderr && stderr.length > 0) {
    const stderrText = stderr.toString("utf8");
    for (const match of stderrText.matchAll(/pts_time:\s*(-?[0-9]+(?:\.[0-9]+)?(?:e[+-]?[0-9]+)?)/gi)) {
      const value = Number(match[1]);
      if (Number.isFinite(value)) ptsTimes.push(value);
    }
  }
  return {
    rawFrames: stdout.subarray(0, frameCount * frameBytes),
    frameCount,
    ptsTimes,
  };
}

export async function encodeVideoSticker(
  videoBuffer: Buffer,
  packName: string = "Anime Waifu",
  author: string = "AIKO.OS",
  maxSeconds = MAX_STICKER_SECONDS,
  signal?: AbortSignal,
): Promise<Buffer> {
  throwIfAborted(signal);
  if (!Buffer.isBuffer(videoBuffer) || videoBuffer.length === 0) {
    throw new Error("Buffer video/GIF kosong.");
  }

  const clipSeconds = Number.isFinite(maxSeconds) ? Math.min(MAX_STICKER_SECONDS, Math.max(1, maxSeconds)) : MAX_STICKER_SECONDS;
  const randomId = `${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
  const ext = detectAnimatedInputExtension(videoBuffer);
  const tempInPath = path.join(os.tmpdir(), `aiko_in_${randomId}${ext}`);

  try {
    let bestSticker: Buffer | null = null;

    // Preserve 100% original GIF / animated WebP frames and per-frame delays directly via sharp.
    if (isGifBuffer(videoBuffer) || isAnimatedWebpBuffer(videoBuffer)) {
      const nativeResult = await encodeNativeAnimatedImageSticker(
        videoBuffer,
        packName,
        author,
        clipSeconds,
        signal,
      );
      if (nativeResult?.sticker) {
        return nativeResult.sticker;
      }
      if (nativeResult?.smallest) {
        bestSticker = nativeResult.smallest;
      }
      // If native path decoded the GIF cleanly and exhausted all quality/size/FPS tiers,
      // avoid re-running FFmpeg unnecessarily; only fall back to FFmpeg when nativeResult === null.
      if (nativeResult !== null) {
        if (bestSticker && bestSticker.length > 0) {
          throw new Error("Stiker masih melebihi 500 KB. Gunakan klip lebih pendek agar gambar tetap jelas.");
        }
        throw new Error("Tidak ada frame video/GIF yang bisa dibaca.");
      }
    }

    await fs.promises.writeFile(tempInPath, videoBuffer);
    const meta = await probeAnimatedVideoMetadata(ffmpegPath(), tempInPath, signal);
    const effectiveDurationSec =
      meta.durationSec !== null ? Math.min(clipSeconds, Math.max(0.1, meta.durationSec)) : clipSeconds;
    const isSquareOpaque =
      ext === ".mp4" && meta.displayWidth > 0 && meta.height > 0 && meta.displayWidth === meta.height;
    const channels: 3 | 4 = isSquareOpaque ? 3 : 4;
    const frameBytes = 512 * 512 * channels;
    const maxRawFrames = Math.max(2, Math.floor(MAX_RAW_ANIMATION_BYTES / frameBytes));
    const sourceFps = meta.fps ?? 30;
    const maxSrcDim = Math.max(meta.displayWidth, meta.height) || 512;

    let nativePassthroughEffectiveFps: number | null = null;
    let nativeMinInnerTried: number | null = null;

    // Stage 1: Native passthrough (-vsync 0 + showinfo) — preserves 100% original frames & exact VFR/CFR timing.
    const estimatedNativeFrames = Math.ceil(effectiveDurationSec * sourceFps);
    if (estimatedNativeFrames <= maxRawFrames) {
      const nativeInnerSteps: Array<{
        innerSize: number;
        maxQuality: number;
        minQuality: number;
        maxPrevOvershoot: number;
      }> = [
        { innerSize: 512, maxQuality: 96, minQuality: 44, maxPrevOvershoot: Infinity },
        ...(maxSrcDim > 384 ? [{ innerSize: 384, maxQuality: 68, minQuality: 38, maxPrevOvershoot: 1.32 }] : []),
        ...(maxSrcDim > 320 ? [{ innerSize: 320, maxQuality: 62, minQuality: 36, maxPrevOvershoot: 1.52 }] : []),
      ];

      let lastNativeSmallestBytes: number | null = null;
      for (const step of nativeInnerSteps) {
        throwIfAborted(signal);
        if (
          lastNativeSmallestBytes !== null &&
          lastNativeSmallestBytes > MAX_ANIMATED_STICKER_BYTES * step.maxPrevOvershoot
        ) {
          continue;
        }
        const extracted = await extractFfmpegVideoFrames(tempInPath, clipSeconds, step.innerSize, channels, {
          fps: null,
          maxFrames: maxRawFrames + 1,
          includeShowinfo: true,
          signal,
        });
        if (extracted.frameCount <= 0) break;
        if (extracted.frameCount > maxRawFrames) {
          // Unexpected VFR burst exceeded raw frame memory budget; fall through to FPS-capped tiers.
          break;
        }
        if (extracted.frameCount === 1) {
          return encodeSingleFrameSticker(extracted.rawFrames, channels, packName, author, true);
        }

        const delays = ptsTimesToFrameDelays(
          extracted.ptsTimes,
          extracted.frameCount,
          effectiveDurationSec,
          sourceFps,
        );
        const totalSec = Math.max(0.1, delays.reduce((sum, d) => sum + d, 0) / 1000);
        nativePassthroughEffectiveFps = extracted.frameCount / totalSec;
        nativeMinInnerTried = step.innerSize;

        const res = await encodeRawFramesToFitBudget(
          extracted.rawFrames,
          extracted.frameCount,
          channels,
          delays,
          packName,
          author,
          {
            tryLossless: step.innerSize === 512 && extracted.frameCount <= 45,
            maxQuality: step.maxQuality,
            minQuality: step.minQuality,
            signal,
          },
        );
        if (res.smallest) {
          lastNativeSmallestBytes = res.smallest.length;
          if (!bestSticker || res.smallest.length < bestSticker.length) {
            bestSticker = res.smallest;
          }
        }
        if (res.sticker) {
          return res.sticker;
        }
      }
    }

    // Stage 2: Smooth FPS-capped fallback tiers (bounded by ACTUAL effectiveDurationSec, never hardcoded 15s).
    const maxSafeFps = Math.max(
      1,
      Math.floor(MAX_RAW_ANIMATION_BYTES / (frameBytes * effectiveDurationSec)),
    );
    const fallbackTiers: Array<{ innerSize: number; fps: number; maxQuality: number; minQuality: number }> =
      effectiveDurationSec > 10.5
        ? [
            { innerSize: 288, fps: 12, maxQuality: 44, minQuality: 14 },
            { innerSize: 256, fps: 10, maxQuality: 38, minQuality: 12 },
            { innerSize: 192, fps: 10, maxQuality: 24, minQuality: 7 },
            { innerSize: 256, fps: 8, maxQuality: 36, minQuality: 12 },
            { innerSize: 192, fps: 8, maxQuality: 24, minQuality: 7 },
            { innerSize: 256, fps: 6, maxQuality: 40, minQuality: 12 },
            { innerSize: 192, fps: 6, maxQuality: 28, minQuality: 8 },
            { innerSize: 256, fps: 4, maxQuality: 42, minQuality: 24 },
          ]
        : [
            { innerSize: 512, fps: 24, maxQuality: 84, minQuality: 36 },
            { innerSize: 384, fps: 20, maxQuality: 76, minQuality: 30 },
            { innerSize: 512, fps: 15, maxQuality: 74, minQuality: 32 },
            { innerSize: 320, fps: 15, maxQuality: 62, minQuality: 18 },
            { innerSize: 288, fps: 12, maxQuality: 54, minQuality: 16 },
            { innerSize: 224, fps: 12, maxQuality: 46, minQuality: 12 },
            { innerSize: 256, fps: 10, maxQuality: 48, minQuality: 12 },
            { innerSize: 192, fps: 10, maxQuality: 34, minQuality: 7 },
            { innerSize: 256, fps: 8, maxQuality: 44, minQuality: 12 },
            { innerSize: 192, fps: 8, maxQuality: 36, minQuality: 10 },
            { innerSize: 256, fps: 6, maxQuality: 44, minQuality: 14 },
            { innerSize: 256, fps: 4, maxQuality: 42, minQuality: 24 },
          ];

    const seenTierKeys = new Set<string>();
    for (const tier of fallbackTiers) {
      throwIfAborted(signal);
      const targetFps = Math.min(tier.fps, Math.max(1, Math.ceil(sourceFps)), maxSafeFps);
      if (
        nativePassthroughEffectiveFps !== null &&
        nativeMinInnerTried !== null &&
        targetFps >= nativePassthroughEffectiveFps * 0.95 &&
        tier.innerSize >= nativeMinInnerTried
      ) {
        continue;
      }
      const tierKey = `${targetFps}@${tier.innerSize}`;
      if (seenTierKeys.has(tierKey)) continue;
      seenTierKeys.add(tierKey);

      const useSmoothFallback = tier.innerSize <= 320;
      const extracted = await extractFfmpegVideoFrames(tempInPath, clipSeconds, tier.innerSize, channels, {
        fps: targetFps,
        smoothScale: useSmoothFallback,
        denoise: useSmoothFallback ? (tier.innerSize <= 224 ? "hqdn3d=2:2:8:8" : "hqdn3d=1.5:1.5:6:6") : undefined,
        signal,
      });
      if (extracted.frameCount <= 0) continue;
      if (extracted.frameCount === 1) {
        return encodeSingleFrameSticker(extracted.rawFrames, channels, packName, author, false);
      }

      const delays = animationFrameDelays(extracted.frameCount, targetFps);
      const res = await encodeRawFramesToFitBudget(
        extracted.rawFrames,
        extracted.frameCount,
        channels,
        delays,
        packName,
        author,
        {
          tryLossless: false,
          maxQuality: tier.maxQuality,
          minQuality: tier.minQuality,
          allowMinSize: useSmoothFallback,
          signal,
        },
      );
      if (res.smallest && (!bestSticker || res.smallest.length < bestSticker.length)) {
        bestSticker = res.smallest;
      }
      if (res.sticker) {
        return res.sticker;
      }
    }

    if (bestSticker && bestSticker.length > 0) {
      throw new Error("Stiker masih melebihi 500 KB. Gunakan klip lebih pendek agar gambar tetap jelas.");
    }
    throw new Error("Tidak ada frame video/GIF yang bisa dibaca.");
  } catch (error) {
    console.error("[Sticker] videoToSticker conversion failed:", error);
    throw new Error(
      `Failed to convert video to sticker: ${(error as Error).message}`,
    );
  } finally {
    try {
      if (fs.existsSync(tempInPath)) await fs.promises.unlink(tempInPath);
    } catch (cleanupErr) {
      console.warn("[Sticker] Temporary file cleanup warning:", cleanupErr);
    }
  }
}

const EMOJI_MATCH_REGEX = /\p{Extended_Pictographic}/u;
const EMOJI_SPLIT_REGEX = /(\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic}|[\u{1F3FB}-\u{1F3FF}])*)/u;

export const emojiCache = new Map<string, string>();

/**
 * Converts unicode emoji to Twemoji filename hex format (e.g. 1f639, 1f468-200d-1f469).
 */
export function emojiToCodePoints(emoji: string): string {
  const codePoints: string[] = [];
  for (const sym of emoji) {
    const cp = sym.codePointAt(0);
    if (cp !== undefined) {
      codePoints.push(cp.toString(16));
    }
  }
  const hasZwj = codePoints.includes("200d");
  const filtered = hasZwj ? codePoints : codePoints.filter((cp) => cp !== "fe0f");
  return filtered.join("-");
}

/**
 * Fetches Twemoji 72x72 PNG for an emoji and caches it as base64 data URI.
 */
export async function fetchEmojiDataUri(emoji: string): Promise<string | null> {
  const cp = emojiToCodePoints(emoji);
  if (!cp) return null;
  if (emojiCache.has(cp)) return emojiCache.get(cp)!;

  try {
    const url = `https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/72x72/${cp}.png`;
    const res = await fetch(url, { signal: AbortSignal.timeout(2500) });
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    const dataUri = `data:image/png;base64,${buf.toString("base64")}`;
    emojiCache.set(cp, dataUri);
    return dataUri;
  } catch {
    return null;
  }
}

// Calibrated Impact font character width factors
const IMPACT_CHAR_FACTORS: Record<string, number> = {
  W: 0.81, M: 0.72,
  B: 0.56, C: 0.55, D: 0.55, G: 0.55, H: 0.55, N: 0.55, U: 0.55,
  A: 0.53, K: 0.54, O: 0.54, Q: 0.54, R: 0.54, V: 0.53, S: 0.52,
  P: 0.50, X: 0.48, Y: 0.47, T: 0.46, E: 0.42, Z: 0.40, F: 0.40,
  L: 0.38, J: 0.33, I: 0.29,
  " ": 0.25, "!": 0.27, "?": 0.53, ".": 0.19, ",": 0.17, "'": 0.19, "-": 0.30,
  "0": 0.53, "1": 0.38, "2": 0.50, "3": 0.53, "4": 0.50,
  "5": 0.54, "6": 0.54, "7": 0.41, "8": 0.53, "9": 0.54,
};

/**
 * Calculates estimated rendered width factor for Impact font.
 */
function calcImpactWidthFactor(text: string): number {
  let factor = 0;
  for (const c of text.toUpperCase()) {
    if (IMPACT_CHAR_FACTORS[c] !== undefined) {
      factor += IMPACT_CHAR_FACTORS[c];
    } else if (EMOJI_MATCH_REGEX.test(c)) {
      factor += 0.95;
    } else {
      factor += 0.52;
    }
  }
  return factor;
}

/**
 * Splits text into balanced lines such that short texts (e.g. up to ~22 chars) stay on 1 line
 * and stretch across the canvas width without awkward empty space on sides.
 */
function balanceMemeLines(text: string, targetWidth = 465): string[] {
  const words = text.trim().split(/\s+/);
  if (!words.length || !words[0]) return [];
  if (words.length === 1) return [words[0]];

  // If text fits on 1 line at a readable font size (>= 34px), keep it on 1 single line!
  const singleLine = words.join(" ");
  const singleFactor = calcImpactWidthFactor(singleLine);
  if (singleFactor * 34 <= targetWidth) {
    return [singleLine];
  }

  // Otherwise wrap into balanced lines
  const lines: string[] = [];
  let currentWords: string[] = [];

  for (const word of words) {
    const candidate = [...currentWords, word].join(" ");
    if (currentWords.length > 0 && calcImpactWidthFactor(candidate) * 34 > targetWidth) {
      lines.push(currentWords.join(" "));
      currentWords = [word];
    } else {
      currentWords.push(word);
    }
  }
  if (currentWords.length) {
    lines.push(currentWords.join(" "));
  }

  return lines;
}

function autoFitFontSize(
  lines: string[],
  targetWidth = 465,
  maxAllowed = 68,
  minAllowed = 26,
): number {
  if (!lines.length) return 46;
  let maxFactor = 0;
  for (const line of lines) {
    const factor = calcImpactWidthFactor(line);
    if (factor > maxFactor) maxFactor = factor;
  }
  if (maxFactor <= 0) return 46;

  const ideal = Math.floor(targetWidth / maxFactor);
  return Math.max(minAllowed, Math.min(maxAllowed, ideal));
}

function escapeXml(unsafe: string): string {
  return unsafe
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/**
 * Creates an SVG overlay containing classic meme-style text (Impact, white with thick black outline).
 * Supports full-color emojis (Twemoji), top/bottom text separated by "|", and customizable font size via flag (--size 50, --besar, --kecil).
 */
export async function createMemeTextSvg(
  rawText: string,
  width = 512,
  height = 512,
  overrideFontSize?: number,
): Promise<Buffer> {
  let text = rawText;
  let customFontSize = overrideFontSize;

  // 1. Detect size flags from command text if not overridden
  if (!customFontSize) {
    const sizeMatch = text.match(/--size[=:\s]+(\d{1,3})\b/i);
    if (sizeMatch) {
      customFontSize = Math.max(16, Math.min(90, parseInt(sizeMatch[1], 10)));
      text = text.replace(sizeMatch[0], "").trim();
    } else if (/--besar\b/i.test(text)) {
      customFontSize = 54;
      text = text.replace(/--besar\b/i, "").trim();
    } else if (/--sedang\b/i.test(text)) {
      customFontSize = 42;
      text = text.replace(/--sedang\b/i, "").trim();
    } else if (/--kecil\b/i.test(text)) {
      customFontSize = 28;
      text = text.replace(/--kecil\b/i, "").trim();
    }
  }

  let topRaw = "";
  let bottomRaw = "";

  if (text.includes("|")) {
    const parts = text.split("|");
    topRaw = parts[0].trim();
    bottomRaw = parts.slice(1).join("|").trim();
  } else {
    bottomRaw = text.trim();
  }

  const topLines = balanceMemeLines(topRaw, 465);
  const bottomLines = balanceMemeLines(bottomRaw, 465);

  const allLines = [...topLines, ...bottomLines];
  let fontSize = customFontSize;
  if (!fontSize) {
    fontSize = autoFitFontSize(allLines, 465, 68, 26);
  }

  const strokeWidth = fontSize >= 45 ? 9 : fontSize >= 36 ? 7 : 5;
  const lineHeight = fontSize * 1.15;
  const emojiSize = Math.round(fontSize * 0.95);
  const emojiYOffset = -emojiSize + Math.round(fontSize * 0.12);

  let textSvg = "";

  // Helper to render line with crisp contrast and full-color emojis
  const renderLine = async (y: number, content: string) => {
    if (!EMOJI_MATCH_REGEX.test(content)) {
      const esc = escapeXml(content);
      return `
      <text x="${width / 2}" y="${Math.round(y)}" class="meme-stroke">${esc}</text>
      <text x="${width / 2}" y="${Math.round(y)}" class="meme-fill">${esc}</text>`;
    }

    const rawTokens = content.split(EMOJI_SPLIT_REGEX).filter(Boolean);
    const tokens: Array<{ type: "emoji" | "text"; content: string; uri?: string | null; width: number }> = [];

    for (const t of rawTokens) {
      if (EMOJI_MATCH_REGEX.test(t)) {
        const uri = await fetchEmojiDataUri(t);
        tokens.push({ type: "emoji", content: t, uri, width: emojiSize + 6 });
      } else {
        tokens.push({
          type: "text",
          content: t,
          width: Math.round(calcImpactWidthFactor(t) * fontSize),
        });
      }
    }

    const totalWidth = tokens.reduce((sum, t) => sum + t.width, 0);
    let curX = Math.max(10, Math.round((width - totalWidth) / 2));

    let elements = "";
    for (const token of tokens) {
      if (token.type === "emoji" && token.uri) {
        elements += `\n      <image x="${curX + 3}" y="${Math.round(y + emojiYOffset)}" width="${emojiSize}" height="${emojiSize}" href="${token.uri}" />`;
        curX += token.width;
      } else {
        const esc = escapeXml(token.content);
        elements += `\n      <text x="${curX}" y="${Math.round(y)}" class="meme-stroke-start">${esc}</text>`;
        elements += `\n      <text x="${curX}" y="${Math.round(y)}" class="meme-fill-start">${esc}</text>`;
        curX += token.width;
      }
    }
    return elements;
  };

  // Render top text
  if (topLines.length > 0) {
    let y = 35 + fontSize;
    for (const line of topLines) {
      textSvg += await renderLine(y, line);
      y += lineHeight;
    }
  }

  // Render bottom text
  if (bottomLines.length > 0) {
    const totalBottomHeight = bottomLines.length * lineHeight;
    let y = height - 25 - totalBottomHeight + fontSize;
    for (const line of bottomLines) {
      textSvg += await renderLine(y, line);
      y += lineHeight;
    }
  }

  const svg = `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
  <style>
    .meme-stroke {
      font-family: Impact, "Arial Black", "Trebuchet MS", sans-serif;
      font-size: ${fontSize}px;
      font-weight: 900;
      fill: #000000;
      stroke: #000000;
      stroke-width: ${strokeWidth}px;
      stroke-linejoin: round;
      text-anchor: middle;
      text-transform: uppercase;
    }
    .meme-fill {
      font-family: Impact, "Arial Black", "Trebuchet MS", sans-serif;
      font-size: ${fontSize}px;
      font-weight: 900;
      fill: #ffffff;
      text-anchor: middle;
      text-transform: uppercase;
    }
    .meme-stroke-start {
      font-family: Impact, "Arial Black", "Trebuchet MS", sans-serif;
      font-size: ${fontSize}px;
      font-weight: 900;
      fill: #000000;
      stroke: #000000;
      stroke-width: ${strokeWidth}px;
      stroke-linejoin: round;
      text-anchor: start;
      text-transform: uppercase;
    }
    .meme-fill-start {
      font-family: Impact, "Arial Black", "Trebuchet MS", sans-serif;
      font-size: ${fontSize}px;
      font-weight: 900;
      fill: #ffffff;
      text-anchor: start;
      text-transform: uppercase;
    }
  </style>
  ${textSvg}
</svg>`;

  return Buffer.from(svg);
}

/**
 * Creates a meme sticker with top/bottom caption overlaid on image buffer (512x512 WebP).
 */
export async function captionSticker(
  imageBuffer: Buffer,
  text: string,
  fontSize?: number,
): Promise<Buffer> {
  try {
    const metadata = await sharp(imageBuffer, { animated: true }).metadata();
    const svgOverlay = await createMemeTextSvg(text, 512, 512, fontSize);
    if ((metadata.pages || 1) > 1) {
      const frames: Buffer[] = [];
      for (let page = 0; page < metadata.pages!; page++) {
        const resized = await sharp(imageBuffer, { page, pages: 1 })
          .resize(512, 512, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } })
          .ensureAlpha()
          .png()
          .toBuffer();
        frames.push(await sharp(resized).composite([{ input: svgOverlay }]).ensureAlpha().raw().toBuffer());
      }
      const animated = await sharp(Buffer.concat(frames), {
        raw: { width: 512, height: 512 * frames.length, channels: 4, pageHeight: 512 },
      }).webp({ quality: 80, effort: 4, loop: metadata.loop ?? 0, delay: metadata.delay }).toBuffer();
      return addExifMetadata(animated, "Aiko Meme", "Stiker Aiko");
    }
    const baseResized = await sharp(imageBuffer)
      .resize(512, 512, {
        fit: "contain",
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      })
      .png()
      .toBuffer();

    const webpBuffer = await sharp(baseResized)
      .composite([{ input: svgOverlay }])
      .webp({ quality: 80, effort: 4 })
      .toBuffer();

    return addExifMetadata(webpBuffer, "Aiko Meme", "Stiker Aiko");
  } catch (error) {
    console.error("[Sticker] captionSticker conversion failed:", error);
    throw new Error(
      `Failed to create caption sticker: ${(error as Error).message}`,
    );
  }
}

