import {runStickerWorker} from "./sticker-worker-client";
import {throwIfAborted} from "./cancel";
import sharp from "sharp";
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

export function animationFrameDelays(frameCount: number, fps: number): number[] {
  return Array.from({ length: frameCount }, (_, index) =>
    Math.round((index + 1) * 1000 / fps) - Math.round(index * 1000 / fps),
  );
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

  const tiers: Array<{ innerSize: number; fps: number; qualities: number[] }> = [
    { innerSize: 512, fps: 15, qualities: [72, 60, 48] },
    { innerSize: 512, fps: 12, qualities: [60, 48] },
    { innerSize: 512, fps: 10, qualities: [52, 40] },
    { innerSize: 384, fps: 10, qualities: [50, 40] },
    { innerSize: 320, fps: 8, qualities: [46, 36] },
    { innerSize: 256, fps: 6, qualities: [44, 34] },
  ];

  try {
    await fs.promises.writeFile(tempInPath, videoBuffer);

    let bestSticker: Buffer | null = null;
    for (const tier of tiers) {
      throwIfAborted(signal);
      const targetFps = Math.min(tier.fps, Math.max(1, Math.floor(96 * 1024 * 1024 / (512 * 512 * 4 * clipSeconds))));
      const vf = [
        "scale=max(2\\,round(iw*sar)):max(2\\,ih):flags=lanczos",
        "setsar=1",
        `scale=${tier.innerSize}:${tier.innerSize}:force_original_aspect_ratio=decrease:flags=lanczos`,
        `fps=${targetFps}`,
        "format=rgba",
        "pad=512:512:(ow-iw)/2:(oh-ih)/2:color=#00000000",
      ].join(",");

      const { stdout: rawFrames } = await execFileAsync(
        ffmpegPath(),
        [
          "-nostdin",
          "-y",
          "-i",
          tempInPath,
          "-t",
          String(clipSeconds),
          "-an",
          "-vf",
          vf,
          "-f",
          "rawvideo",
          "-pix_fmt",
          "rgba",
          "pipe:1",
        ],
        {
          encoding: "buffer",
          timeout: 45_000,
          signal,
          maxBuffer: 256 * 1024 * 1024,
          windowsHide: true,
        },
      );

      const frameBytes = 512 * 512 * 4;
      const frameCount = Math.floor(rawFrames.length / frameBytes);
      if (frameCount <= 0) continue;

      if (frameCount === 1) {
        const singleWebp = await sharp(rawFrames.subarray(0, frameBytes), {
          raw: { width: 512, height: 512, channels: 4 },
        })
          .webp({ quality: 80, effort: 4 })
          .toBuffer();
        return addExifMetadata(singleWebp, packName, author);
      }

      const trimmedRaw = rawFrames.subarray(0, frameCount * frameBytes);
      const delays = animationFrameDelays(frameCount, targetFps);

      const encodeAnimatedFrames = (rawBuf: Buffer, quality: number) =>
        sharp(rawBuf, {
          raw: {
            width: 512,
            height: 512 * frameCount,
            channels: 4,
            pageHeight: 512,
          },
        })
          .webp({
            quality,
            effort: 4,
            smartDeblock: true,
            minSize: false,
            loop: 0,
            delay: delays,
          })
          .toBuffer();

      for (const quality of tier.qualities) {
        throwIfAborted(signal);
        let rawWebp = await encodeAnimatedFrames(trimmedRaw, quality);

        // libwebp's WebPAnimEncoder collapses 100%-identical frames (e.g. solid-color clips)
        // into a single static frame; nudge 1 opaque pixel LSB on frame 1 so multi-frame videos
        // stay genuine animated WebP containers without any visible change.
        if (frameCount > 1 && !isAnimatedWebpBuffer(rawWebp)) {
          const frame1Offset = frameBytes;
          let nudged = false;
          for (let p = 0; p < frameBytes; p += 4) {
            if (trimmedRaw[frame1Offset + p + 3] > 0) {
              const cur = trimmedRaw[frame1Offset + p + 2];
              trimmedRaw[frame1Offset + p + 2] = cur === 255 ? 254 : cur + 1;
              nudged = true;
              break;
            }
          }
          if (nudged) {
            rawWebp = await sharp(trimmedRaw, {
              raw: {
                width: 512,
                height: 512 * frameCount,
                channels: 4,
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
        }

        const withExif = addExifMetadata(rawWebp, packName, author);
        if (!bestSticker || withExif.length < bestSticker.length) {
          bestSticker = withExif;
        }
        if (withExif.length <= MAX_ANIMATED_STICKER_BYTES) {
          return withExif;
        }
        // If far over budget at this FPS/size, skip lower qualities and step down a tier immediately
        if (withExif.length > MAX_ANIMATED_STICKER_BYTES * 1.3) {
          break;
        }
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

