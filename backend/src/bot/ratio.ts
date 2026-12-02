import { execFile } from "node:child_process";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import ffmpeg from "@ffmpeg-installer/ffmpeg";
import sharp from "sharp";
import { isAbortError, throwIfAborted } from "./cancel";

const execFileAsync = promisify(execFile);

export type RatioSquareMode = "crop" | "blur" | "black" | "white" | "stretch";

export const RATIO_MAX_IMAGE_EDGE = 2048;
export const RATIO_MAX_VIDEO_EDGE = 1080;
export const RATIO_MAX_VIDEO_SECONDS = 60;
const RATIO_MAX_OUTPUT_VIDEO_BYTES = 20 * 1024 * 1024;

export interface SquareImageResult {
  buffer: Buffer;
  mimetype: "image/png" | "image/jpeg";
  width: number;
  height: number;
  mode: RatioSquareMode;
}

export interface SquareVideoResult {
  buffer: Buffer;
  width: number;
  height: number;
  mode: RatioSquareMode;
}

interface ProbedVideoInfo {
  width: number;
  height: number;
  hasAudio: boolean;
  isAacLc: boolean;
}

/**
 * Parses optional mode argument for `.rr`:
 * - default / `crop` / `potong` -> center crop 1:1
 * - `blur` / `buram` -> uncropped centered over blurred square backdrop
 * - `fit` / `pad` / `black` / `hitam` -> uncropped with black square bars
 * - `white` / `putih` -> uncropped with white square bars
 * - `stretch` / `gepeng` / `full` -> stretched directly to 1:1
 */
export function parseRatioSquareMode(rawArg: string): RatioSquareMode {
  const token = rawArg.trim().toLowerCase().split(/\s+/)[0] || "";
  if (!token || token === "crop" || token === "potong" || token === "center") {
    return "crop";
  }
  if (token === "blur" || token === "buram" || token === "bg") {
    return "blur";
  }
  if (token === "fit" || token === "pad" || token === "black" || token === "hitam") {
    return "black";
  }
  if (token === "white" || token === "putih") {
    return "white";
  }
  if (token === "stretch" || token === "gepeng" || token === "paksa") {
    return "stretch";
  }
  return "crop";
}

function toEvenDimension(value: number, maxEdge: number): number {
  const clamped = Math.max(16, Math.min(maxEdge, Math.floor(value)));
  return Math.max(16, clamped - (clamped % 2));
}

async function probeVideoInfo(
  ffmpegBin: string,
  inputPath: string,
  signal?: AbortSignal,
): Promise<ProbedVideoInfo> {
  throwIfAborted(signal);
  let stderr = "";
  try {
    await execFileAsync(ffmpegBin, ["-hide_banner", "-i", inputPath], {
      timeout: 10_000,
      maxBuffer: 2 * 1024 * 1024,
      windowsHide: true,
      signal,
    });
  } catch (err) {
    if (signal?.aborted || isAbortError(err)) throw err;
    stderr = String((err as any)?.stderr || "");
  }

  const lines = stderr.split(/\r?\n/);
  const videoLine = lines.find((l) => /Stream\s+#\d+:\d+.*Video:/.test(l)) || "";
  const audioLine = lines.find((l) => /Stream\s+#\d+:\d+.*Audio:/.test(l)) || "";

  const dimMatch = videoLine.match(/,\s*(\d{2,5})x(\d{2,5})\b/);
  const width = dimMatch ? Number(dimMatch[1]) : 0;
  const height = dimMatch ? Number(dimMatch[2]) : 0;

  const hasAudio = Boolean(audioLine);
  const isAacLc =
    hasAudio && /Audio:\s*aac\s*\(LC\)/i.test(audioLine);

  return { width, height, hasAudio, isAacLc };
}

/**
 * Converts any photo buffer into a crisp 1:1 square image, honoring EXIF orientation.
 */
export async function imageToSquare(
  imageBuffer: Buffer,
  mode: RatioSquareMode = "crop",
): Promise<SquareImageResult> {
  if (!Buffer.isBuffer(imageBuffer) || imageBuffer.length === 0) {
    throw new Error("Data gambar kosong.");
  }

  // Normalize EXIF orientation first so portrait mobile photos crop/pad upright.
  const oriented = await sharp(imageBuffer).rotate().toBuffer({ resolveWithObject: true });
  const srcWidth = oriented.info.width || 0;
  const srcHeight = oriented.info.height || 0;
  if (srcWidth <= 0 || srcHeight <= 0) {
    throw new Error("Dimensi gambar tidak valid.");
  }

  const hasAlpha = oriented.info.channels === 4;
  const targetSide =
    mode === "crop"
      ? Math.max(16, Math.min(RATIO_MAX_IMAGE_EDGE, Math.min(srcWidth, srcHeight)))
      : Math.max(16, Math.min(RATIO_MAX_IMAGE_EDGE, Math.max(srcWidth, srcHeight)));

  let pipeline: ReturnType<typeof sharp>;

  if (mode === "crop") {
    pipeline = sharp(oriented.data).resize(targetSide, targetSide, {
      fit: "cover",
      position: "centre",
      kernel: "lanczos3",
    });
  } else if (mode === "blur") {
    const blurSigma = Math.max(4, Math.min(60, Math.round(targetSide / 36)));
    const backdrop = await sharp(oriented.data)
      .resize(targetSide, targetSide, { fit: "cover", position: "centre" })
      .blur(blurSigma)
      .modulate({ brightness: 0.86 })
      .toBuffer();
    const foreground = await sharp(oriented.data)
      .resize(targetSide, targetSide, {
        fit: "inside",
        withoutEnlargement: false,
        kernel: "lanczos3",
      })
      .toBuffer();
    pipeline = sharp(backdrop).composite([{ input: foreground, gravity: "centre" }]);
  } else if (mode === "black" || mode === "white") {
    const bg =
      mode === "white"
        ? { r: 255, g: 255, b: 255, alpha: 1 }
        : { r: 0, g: 0, b: 0, alpha: 1 };
    pipeline = sharp(oriented.data).resize(targetSide, targetSide, {
      fit: "contain",
      background: bg,
      kernel: "lanczos3",
    });
  } else {
    pipeline = sharp(oriented.data).resize(targetSide, targetSide, {
      fit: "fill",
      kernel: "lanczos3",
    });
  }

  const keepPng = hasAlpha && mode !== "black" && mode !== "white" && mode !== "blur";
  const output = keepPng
    ? await pipeline.png({ compressionLevel: 8 }).toBuffer()
    : await pipeline.flatten({ background: mode === "white" ? "#ffffff" : "#000000" }).jpeg({ quality: 94, mozjpeg: true }).toBuffer();

  return {
    buffer: output,
    mimetype: keepPng ? "image/png" : "image/jpeg",
    width: targetSide,
    height: targetSide,
    mode,
  };
}

/**
 * Converts a video buffer into a WhatsApp-compatible 1:1 square H.264/AAC MP4
 * while preserving native FPS and audio track.
 */
export async function videoToSquare(
  videoBuffer: Buffer,
  mode: RatioSquareMode = "crop",
  options?: { signal?: AbortSignal },
): Promise<SquareVideoResult> {
  const signal = options?.signal;
  throwIfAborted(signal);
  if (!Buffer.isBuffer(videoBuffer) || videoBuffer.length === 0) {
    throw new Error("Data video kosong.");
  }

  const ffmpegBin = process.env.FFMPEG_PATH || ffmpeg.path;
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "aiko-rr-vid-"));
  const inPath = path.join(tmpDir, "in.mp4");
  const outPath = path.join(tmpDir, "out.mp4");

  try {
    await fsp.writeFile(inPath, videoBuffer);
    const meta = await probeVideoInfo(ffmpegBin, inPath, signal);
    if (meta.width <= 0 || meta.height <= 0) {
      throw new Error("Video tidak bisa dibaca atau tidak memiliki stream video.");
    }

    // Both min(w,h) and max(w,h) are rotation-invariant, so this exact even square side works
    // safely even on smartphone portrait videos carrying a 90/270-degree displaymatrix tag.
    const side =
      mode === "crop"
        ? toEvenDimension(Math.min(meta.width, meta.height), RATIO_MAX_VIDEO_EDGE)
        : toEvenDimension(Math.max(meta.width, meta.height), RATIO_MAX_VIDEO_EDGE);

    const args: string[] = ["-nostdin", "-y", "-i", inPath];

    if (mode === "blur") {
      // boxblur requires radius < chroma_dimension / 2 (i.e. <= side/4 - 1 in yuv420p)
      const maxSafeRadius = Math.max(1, Math.floor(side / 4) - 1);
      const blurRadius = Math.min(maxSafeRadius, Math.max(1, Math.min(28, Math.round(side / 36))));
      args.push(
        "-filter_complex",
        `[0:v]split=2[bg][fg];` +
          `[bg]crop='min(iw,ih)':'min(iw,ih)',scale=${side}:${side}:flags=bilinear,boxblur=${blurRadius}:2,eq=brightness=-0.06[bgb];` +
          `[fg]scale=${side}:${side}:force_original_aspect_ratio=decrease:flags=lanczos[fgs];` +
          `[bgb][fgs]overlay=(W-w)/2:(H-h)/2,setsar=1[vout]`,
        "-map",
        "[vout]",
        "-map",
        "0:a:0?",
      );
    } else {
      let vf: string;
      if (mode === "crop") {
        vf = `crop='min(iw,ih)':'min(iw,ih)':'(iw-min(iw,ih))/2':'(ih-min(iw,ih))/2',scale=${side}:${side}:flags=lanczos,setsar=1`;
      } else if (mode === "black" || mode === "white") {
        vf = `scale=${side}:${side}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${side}:${side}:(ow-iw)/2:(oh-ih)/2:color=${mode},setsar=1`;
      } else {
        vf = `scale=${side}:${side}:flags=lanczos,setsar=1`;
      }
      args.push("-map", "0:v:0", "-map", "0:a:0?", "-vf", vf);
    }

    args.push(
      "-c:v",
      "libx264",
      "-preset",
      "fast",
      "-profile:v",
      "main",
      "-level",
      "4.0",
      "-pix_fmt",
      "yuv420p",
      "-crf",
      "19",
      "-movflags",
      "+faststart",
    );

    if (meta.hasAudio) {
      if (meta.isAacLc) {
        args.push("-c:a", "copy");
      } else {
        args.push(
          "-c:a",
          "aac",
          "-profile:a",
          "aac_low",
          "-ar",
          "44100",
          "-ac",
          "2",
          "-b:a",
          "128k",
        );
      }
    }

    args.push(outPath);

    throwIfAborted(signal);
    await execFileAsync(ffmpegBin, args, {
      timeout: 90_000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
      signal,
    });

    throwIfAborted(signal);
    const outBuf = await fsp.readFile(outPath);
    if (outBuf.length < 32 || outBuf.toString("ascii", 4, 8) !== "ftyp") {
      throw new Error("Gagal menghasilkan file MP4 1:1 yang valid.");
    }
    if (outBuf.length > RATIO_MAX_OUTPUT_VIDEO_BYTES) {
      throw new Error("Hasil video melebihi batas 20 MB WhatsApp. Coba video yang lebih pendek ya.");
    }

    return {
      buffer: outBuf,
      width: side,
      height: side,
      mode,
    };
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}
