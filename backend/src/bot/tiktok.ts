import { load } from "cheerio";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import ffmpeg from "@ffmpeg-installer/ffmpeg";
import { combineAbortSignals, isAbortError, sleepAbortable, throwIfAborted } from "./cancel";

const runExec = promisify(execFile);
const pageHosts = new Set(["tiktok.com", "www.tiktok.com", "m.tiktok.com", "vm.tiktok.com", "vt.tiktok.com", "t.tiktok.com"]);
const mediaHost = /(^|\.)(tiktok\.com|tiktokcdn\.com|tiktokcdn-us\.com|tiktokcdn-eu\.com|tiktokv\.com|tiktokv\.us|tikwm\.com|byteoversea\.com|muscdn\.com)$/;
const agent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36";
export const TIKTOK_MP4_MAX_BYTES = 512 * 1024 * 1024;
const PARALLEL_RANGE_MIN_BYTES = 1_536 * 1024; // 1.5 MB: accelerates even 2-6 MB videos on throttled CDNs
const PARALLEL_CONCURRENCY = 8;
const LARGE_VIDEO_NOTIFY_BYTES = 15 * 1024 * 1024; // 15 MB threshold for large-video ETA notice

export interface TikTokLargeDownloadInfo {
  sizeBytes: number;
  sizeMb: number;
  estimatedSeconds: number;
}

/**
 * Formats an estimated remaining duration in seconds into natural Indonesian text (e.g. "~45 detik", "~2 menit 15 detik").
 */
export function formatDownloadEta(seconds: number): string {
  const clamped = Math.max(5, Math.ceil(seconds / 5) * 5);
  if (clamped < 60) return `~${clamped} detik`;
  const mins = Math.floor(clamped / 60);
  const rem = clamped % 60;
  return rem >= 5 ? `~${mins} menit ${rem} detik` : `~${mins} menit`;
}

class OffDomainRedirectError extends Error {
  constructor(message = "TikTok tidak menyediakan video dari tautan ini.") {
    super(message);
    this.name = "OffDomainRedirectError";
  }
}

export function tiktokLink(input: string): URL | undefined {
  try {
    const url = new URL(input);
    if (url.protocol !== "https:" || url.username || url.password || url.port || !pageHosts.has(url.hostname)) return;
    const short = ["vm.tiktok.com", "vt.tiktok.com"].includes(url.hostname);
    if (!(short ? /^\/[\w-]+\/?$/ : /^\/(?:@[\w.-]+\/video\/\d+|t\/[\w-]+)\/?$/).test(url.pathname)) return;
    url.search = "";
    url.hash = "";
    return url;
  } catch { return; }
}

async function request(
  url: URL,
  media: boolean,
  signal: AbortSignal,
  cookie = "",
  extraHeaders?: Record<string, string>,
) {
  for (let hop = 0; hop < 6; hop++) {
    if (url.protocol !== "https:" || url.username || url.password || url.port ||
      !(media ? mediaHost.test(url.hostname) : pageHosts.has(url.hostname))) {
      throw new OffDomainRedirectError();
    }
    const headers: Record<string, string> = {
      "User-Agent": agent,
      Referer: "https://www.tiktok.com/",
      ...extraHeaders,
    };
    if (cookie && /(^|\.)tiktok\.com$/.test(url.hostname)) headers.Cookie = cookie;
    const res = await fetch(url, { signal, headers, redirect: "manual" });
    if (res.ok || res.status === 206) return res;
    await res.body?.cancel();
    const location = res.headers.get("location");
    if (!location || res.status < 300 || res.status >= 400) break;
    url = new URL(location, url);
  }
  throw new Error("TikTok tidak menyediakan video dari tautan ini.");
}

async function readLimited(
  response: Response,
  max: number,
  stallTimeoutMs = 45_000,
  onProgress?: (downloadedBytes: number, totalBytes: number, elapsedMs: number) => void,
  signal?: AbortSignal,
) {
  throwIfAborted(signal);
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Respons TikTok kosong.");
  const chunks: Buffer[] = [];
  const totalBytes = Number(response.headers.get("content-length") || 0);
  const startedAt = Date.now();
  let size = 0;
  let onAbort: (() => void) | undefined;
  const abortPromise = signal
    ? new Promise<never>((_, reject) => {
        onAbort = () => {
          void reader.cancel().catch(() => {});
          reject(signal.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError"));
        };
        signal.addEventListener("abort", onAbort, { once: true });
      })
    : null;
  abortPromise?.catch(() => {});
  try {
    if (totalBytes > max) throw new Error("Ukuran terlalu besar.");
    while (true) {
      throwIfAborted(signal);
      let timer: NodeJS.Timeout | undefined;
      const readPromise = reader.read();
      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Unduhan TikTok terhenti (stall).")), stallTimeoutMs);
      });
      let value: Uint8Array | undefined;
      let done: boolean;
      try {
        ({ value, done } = await Promise.race(
          abortPromise ? [readPromise, timeoutPromise, abortPromise] : [readPromise, timeoutPromise],
        ));
      } finally {
        if (timer) clearTimeout(timer);
      }
      if (done) break;
      if (!value) continue;
      size += value.length;
      if (size > max) throw new Error("Ukuran terlalu besar.");
      chunks.push(Buffer.from(value));
      onProgress?.(size, totalBytes, Date.now() - startedAt);
    }
    return Buffer.concat(chunks, size);
  } finally {
    if (signal && onAbort) signal.removeEventListener("abort", onAbort);
    await reader.cancel().catch(() => {});
  }
}

/**
 * Downloads a media file in parallel HTTP Range chunks across one or more mirror CDN URLs
 * (when multiple mirrors serve the exact same byte length) to overcome per-connection CDN throttling.
 */
async function downloadParallelRanges(
  urls: URL[],
  totalBytes: number,
  deadline: AbortSignal,
  cookie?: string,
  onLargeFileDetected?: (info: TikTokLargeDownloadInfo) => Promise<void> | void,
): Promise<Buffer> {
  const chunkSize = totalBytes < 12 * 1024 * 1024 ? 512 * 1024 : 1_536 * 1024;
  const ranges: Array<[number, number]> = [];
  for (let start = 0; start < totalBytes; start += chunkSize) {
    ranges.push([start, Math.min(totalBytes - 1, start + chunkSize - 1)]);
  }

  const output = Buffer.allocUnsafe(totalBytes);
  let nextIdx = 0;
  let completedBytes = 0;
  let notifiedLarge = false;
  const startedAt = Date.now();
  const workerCount = Math.min(PARALLEL_CONCURRENCY, ranges.length);

  const worker = async () => {
    while (nextIdx < ranges.length) {
      deadline.throwIfAborted();
      const idx = nextIdx++;
      const [start, end] = ranges[idx];
      const expectedLen = end - start + 1;
      let downloadedChunk: Buffer | null = null;
      let lastErr: unknown;

      for (let attempt = 0; attempt < 5; attempt++) {
        // Stripe chunks across available mirror edges and rotate edge on retry
        const mirrorUrl = urls[(idx + attempt) % urls.length];
        try {
          const res = await request(
            mirrorUrl,
            true,
            AbortSignal.any([deadline, AbortSignal.timeout(60_000)]),
            cookie,
            { Range: `bytes=${start}-${end}` },
          );
          if (res.status !== 206) {
            await res.body?.cancel();
            throw new Error(`Server menolak Range request (HTTP ${res.status}).`);
          }
          const buf = await readLimited(res, expectedLen + 1024, 25_000, undefined, deadline);
          if (buf.length !== expectedLen) {
            throw new Error(`Chunk tidak lengkap (${buf.length}/${expectedLen}).`);
          }
          downloadedChunk = buf;
          break;
        } catch (err) {
          deadline.throwIfAborted();
          lastErr = err;
          if (attempt < 4) {
            await sleepAbortable(350 * (attempt + 1), deadline);
          }
        }
      }

      if (!downloadedChunk) {
        throw lastErr instanceof Error ? lastErr : new Error("Gagal mengunduh potongan video TikTok.");
      }
      downloadedChunk.copy(output, start);
      completedBytes += downloadedChunk.length;

      // Once initial chunks establish real aggregate CDN speed, report file size & live ETA for large videos
      if (
        !notifiedLarge &&
        !deadline.aborted &&
        onLargeFileDetected &&
        totalBytes >= LARGE_VIDEO_NOTIFY_BYTES &&
        completedBytes < totalBytes
      ) {
        const elapsedSec = Math.max(0.5, (Date.now() - startedAt) / 1000);
        if (completedBytes >= Math.min(totalBytes * 0.12, 3 * 1024 * 1024) || elapsedSec >= 6) {
          notifiedLarge = true;
          const bytesPerSec = Math.max(32 * 1024, completedBytes / elapsedSec);
          const remainingSec = Math.max(5, Math.ceil((totalBytes - completedBytes) / bytesPerSec));
          Promise.resolve(
            onLargeFileDetected({
              sizeBytes: totalBytes,
              sizeMb: totalBytes / (1024 * 1024),
              estimatedSeconds: remainingSec,
            }),
          ).catch(() => {});
        }
      }
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return output;
}

async function downloadMediaBuffer(
  address: string,
  maxBytes: number,
  deadline: AbortSignal,
  cookie?: string,
  mirrorAddresses: string[] = [],
  onLargeFileDetected?: (info: TikTokLargeDownloadInfo) => Promise<void> | void,
): Promise<Buffer> {
  const targetUrl = new URL(address);
  // Only enforce a 25s timeout while waiting for response headers; clear it once streaming starts
  // so slow single-stream CDNs rely on readLimited's per-chunk stall timeout instead of aborting mid-body.
  const headerCtrl = new AbortController();
  const headerTimer = setTimeout(() => headerCtrl.abort(new Error("Header response TikTok timeout.")), 25_000);
  let res: Response;
  try {
    res = await request(targetUrl, true, AbortSignal.any([deadline, headerCtrl.signal]), cookie);
  } finally {
    clearTimeout(headerTimer);
  }

  const contentLength = Number(res.headers.get("content-length") || 0);
  if (contentLength > maxBytes) {
    await res.body?.cancel();
    throw new Error("Ukuran terlalu besar.");
  }

  let notifiedLarge = false;
  const notifyOnce = (info: TikTokLargeDownloadInfo) => {
    if (notifiedLarge || !onLargeFileDetected || deadline.aborted) return;
    notifiedLarge = true;
    return Promise.resolve(onLargeFileDetected(info)).catch(() => {});
  };

  const singleStreamProgress = (downloaded: number, total: number, elapsedMs: number) => {
    if (notifiedLarge || !onLargeFileDetected || deadline.aborted || total < LARGE_VIDEO_NOTIFY_BYTES || downloaded >= total) return;
    const elapsedSec = Math.max(0.5, elapsedMs / 1000);
    if (downloaded >= 512 * 1024 || elapsedSec >= 5) {
      const bytesPerSec = Math.max(32 * 1024, downloaded / elapsedSec);
      const remainingSec = Math.max(5, Math.ceil((total - downloaded) / bytesPerSec));
      void notifyOnce({
        sizeBytes: total,
        sizeMb: total / (1024 * 1024),
        estimatedSeconds: remainingSec,
      });
    }
  };

  const acceptRanges = (res.headers.get("accept-ranges") || "").toLowerCase();
  if (
    contentLength >= PARALLEL_RANGE_MIN_BYTES &&
    acceptRanges.includes("bytes")
  ) {
    const finalUrl = res.url ? new URL(res.url) : targetUrl;
    await res.body?.cancel();
    const mirrors: URL[] = [finalUrl];
    for (const m of mirrorAddresses) {
      try {
        const u = new URL(m);
        if (u.href !== finalUrl.href && mediaHost.test(u.hostname)) mirrors.push(u);
      } catch {
        // ignore invalid mirror
      }
    }
    try {
      return await downloadParallelRanges(mirrors, contentLength, deadline, cookie, notifyOnce);
    } catch {
      deadline.throwIfAborted();
      const retryRes = await request(finalUrl, true, deadline, cookie);
      return await readLimited(retryRes, maxBytes, 45_000, singleStreamProgress, deadline);
    }
  }

  return await readLimited(res, maxBytes, 45_000, singleStreamProgress, deadline);
}

interface Variant {
  Format?: string;
  CodecType?: string;
  GearName?: string;
  Bitrate?: number;
  PlayAddr?: { Width?: number; Height?: number; UrlList?: string[] };
}

export interface VideoStreamProbe {
  videoCodec: string | null;
  pixelFormat: string | null;
  fps: number | null;
  videoBitrateKbps: number | null;
  audioCodec: string | null;
  audioProfile: string | null;
  width?: number | null;
  height?: number | null;
  sarNum?: number;
  sarDen?: number;
  /** Clockwise/displaymatrix rotation normalized to 0, 90, 180, or 270 degrees. */
  rotation?: number;
  durationSec?: number | null;
}

/**
 * Inspects top-level MP4 boxes to verify the container is a clean H.264/MP4 faststart file
 * (moov atom before mdat and without HEVC/AV1 ftyp brands that WhatsApp Android flags as unusual).
 */
export function isMp4FaststartClean(buf: Buffer): boolean {
  if (buf.length < 16 || buf.toString("ascii", 4, 8) !== "ftyp") return false;
  let off = 0;
  let moovOffset = -1;
  let mdatOffset = -1;
  let boxCount = 0;
  while (off + 8 <= buf.length && boxCount < 32) {
    let size = buf.readUInt32BE(off);
    const type = buf.subarray(off + 4, off + 8).toString("ascii");
    if (size === 1 && off + 16 <= buf.length) {
      size = Number(buf.readBigUInt64BE(off + 8));
    } else if (size === 0) {
      size = buf.length - off;
    }
    if (size < 8) return false;
    if (type === "ftyp") {
      const ftypStr = buf.subarray(off + 8, Math.min(buf.length, off + size)).toString("ascii").toLowerCase();
      if (ftypStr.includes("hvc1") || ftypStr.includes("hev1") || ftypStr.includes("av01") || ftypStr.includes("vp09")) {
        return false;
      }
    } else if (type === "moov" && moovOffset === -1) {
      moovOffset = off;
    } else if (type === "mdat" && mdatOffset === -1) {
      mdatOffset = off;
    }
    off += size;
    boxCount++;
  }
  return moovOffset >= 0 && mdatOffset >= 0 && moovOffset < mdatOffset;
}

/**
 * Selects a compliant H.264 level for the given display dimensions and FPS so high-resolution /
 * 60fps streams (e.g. 1080x1920@60fps -> L4.2) are never mislabeled or forced down to L4.1.
 */
export function selectH264Level(width: number, height: number, fps: number): string {
  const mbCount = Math.ceil(width / 16) * Math.ceil(height / 16);
  const mbRate = mbCount * Math.max(1, fps);
  if (mbCount <= 8_192 && mbRate <= 245_760) return "4.1";
  if (mbCount <= 8_704 && mbRate <= 522_240) return "4.2";
  if (mbCount <= 22_080 && mbRate <= 589_824) return "5.0";
  if (mbCount <= 36_864 && mbRate <= 983_040) return "5.1";
  return "5.2";
}

/**
 * Parses ffmpeg stderr probe output to identify video codec, pixel format, dimensions,
 * sample aspect ratio (SAR), displaymatrix rotation, duration, fps, bitrate, and audio profile.
 */
export function parseFfmpegProbe(stderr: string): VideoStreamProbe {
  const videoBlockMatch = stderr.match(/Stream #\d+:\d+[^\n]*Video:\s*([\s\S]*?)(?=\n\s*Stream #\d+:\d+|$)/i);
  const videoBlock = videoBlockMatch?.[1] || "";
  const videoLine = videoBlock.split(/\r?\n/)[0] || "";
  const audioLine = stderr.match(/Stream #\d+:\d+[^\n]*Audio:\s*([^\n]+)/i)?.[1] || "";

  const videoCodec = videoLine
    ? (videoLine.match(/^([a-z0-9_]+)/i)?.[1]?.toLowerCase() || null)
    : null;
  const pixelFormat = videoLine
    ? (videoLine.match(/\b(yuv[a-z0-9_]+|rgb\d+|gbrp[a-z0-9_]*)\b/i)?.[1]?.toLowerCase() || null)
    : null;
  const dimMatch = videoLine.match(/,\s*(\d{2,5})x(\d{2,5})\b/);
  const width = dimMatch ? Number(dimMatch[1]) : null;
  const height = dimMatch ? Number(dimMatch[2]) : null;
  const sarMatch = videoLine.match(/\bSAR\s+(\d+):(\d+)\b/i);
  const sarNum = sarMatch ? Number(sarMatch[1]) : 1;
  const sarDen = sarMatch && Number(sarMatch[2]) > 0 ? Number(sarMatch[2]) : 1;
  const fpsMatch = videoLine.match(/(\d+(?:\.\d+)?)\s*fps\b/i);
  const fps = fpsMatch ? Number(fpsMatch[1]) : null;
  const bitrateMatch = videoLine.match(/\b(\d+)\s*kb\/s\b/i);
  const videoBitrateKbps = bitrateMatch ? Number(bitrateMatch[1]) : null;

  const rotRaw =
    videoBlock.match(/displaymatrix:\s*rotation\s+of\s+(-?\d+(?:\.\d+)?)\s*degrees/i)?.[1] ??
    videoBlock.match(/\brotate\s*:\s*(-?\d+(?:\.\d+)?)/i)?.[1];
  let rotation = 0;
  if (rotRaw !== undefined && Number.isFinite(Number(rotRaw))) {
    const snapped = Math.round(Number(rotRaw) / 90) * 90;
    rotation = ((snapped % 360) + 360) % 360;
  }

  const durMatch = stderr.match(/Duration:\s*(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)/i);
  const durationSec = durMatch
    ? Number(durMatch[1]) * 3600 + Number(durMatch[2]) * 60 + Number(durMatch[3])
    : null;

  const audioCodec = audioLine
    ? (audioLine.match(/^([a-z0-9_]+)/i)?.[1]?.toLowerCase() || null)
    : null;
  const audioProfile = audioLine
    ? (audioLine.match(/^[a-z0-9_]+\s*\(([^)]+)\)/i)?.[1]?.trim() || null)
    : null;

  return {
    videoCodec,
    pixelFormat,
    fps,
    videoBitrateKbps,
    audioCodec,
    audioProfile,
    width,
    height,
    sarNum,
    sarDen,
    rotation,
    durationSec,
  };
}

async function probeMp4File(filePath: string, signal?: AbortSignal): Promise<VideoStreamProbe | null> {
  throwIfAborted(signal);
  try {
    await runExec(
      process.env.FFMPEG_PATH || ffmpeg.path,
      ["-hide_banner", "-nostdin", "-f", "mov", "-protocol_whitelist", "file", "-i", filePath],
      { timeout: 15_000, maxBuffer: 2 * 1024 * 1024, windowsHide: true, signal },
    );
    return null;
  } catch (err: any) {
    if (signal?.aborted || isAbortError(err)) throw err;
    const stderr = typeof err?.stderr === "string" ? err.stderr : "";
    if (!stderr) return null;
    const probe = parseFfmpegProbe(stderr);
    return probe.videoCodec ? probe : null;
  }
}

function makeEven(n: number): number {
  return Math.max(2, Math.floor(n / 2) * 2);
}

export interface HdStatusVideoPlan {
  width: number;
  height: number;
  fps: number;
  h264Level: string;
  /** Uncapped (null) in match-source mode so libx264 never starves high-detail/60fps sources. */
  maxrateKbps: number | null;
  durationSec: number;
  estimatedSeconds: number;
}

/**
 * Computes upright, square-pixel (SAR 1:1) target dimensions and FPS that faithfully match the
 * source video — honoring displaymatrix rotation (90°/270°) and anamorphic SAR (e.g. 1080x1080
 * SAR 3:4 -> 810x1080 SAR 1:1) without shrinking 1080p60 down to 740p or crushing bitrate.
 */
export function computeHdStatusVideoPlan(probe: VideoStreamProbe): HdStatusVideoPlan {
  const isQuarterTurn = probe.rotation === 90 || probe.rotation === 270;
  const rawW = probe.width && probe.width > 0 ? probe.width : 720;
  const rawH = probe.height && probe.height > 0 ? probe.height : 1280;
  const rawSarNum = probe.sarNum && probe.sarNum > 0 ? probe.sarNum : 1;
  const rawSarDen = probe.sarDen && probe.sarDen > 0 ? probe.sarDen : 1;

  // ffmpeg autorotates 90°/270° streams before filtergraph, swapping decoded width/height & SAR axes
  const decodedW = isQuarterTurn ? rawH : rawW;
  const decodedH = isQuarterTurn ? rawW : rawH;
  const sarNum = isQuarterTurn ? rawSarDen : rawSarNum;
  const sarDen = isQuarterTurn ? rawSarNum : rawSarDen;

  // Bake non-square SAR into true display aspect ratio pixels
  let dispW = Math.round(decodedW * (sarNum / sarDen));
  let dispH = decodedH;

  const srcFps = probe.fps && probe.fps > 0 ? probe.fps : 30;
  const targetFps = Math.max(24, Math.min(60, Math.round(srcFps)));

  // Gently lift low-res (<720 short side) to 720p so WhatsApp Status treats it in the HD tier
  const shortSide = Math.min(dispW, dispH);
  if (shortSide < 720) {
    const upScale = 720 / shortSide;
    dispW = Math.round(dispW * upScale);
    dispH = Math.round(dispH * upScale);
  }

  // Preserve full source resolution up to 4K (2160x3840 envelope) without artificial 740p shrink
  const capScale = Math.min(1, 2160 / Math.min(dispW, dispH), 3840 / Math.max(dispW, dispH));
  const outW = makeEven(dispW * capScale);
  const outH = makeEven(dispH * capScale);
  const h264Level = selectH264Level(outW, outH, targetFps);

  const durSec = probe.durationSec && probe.durationSec > 0 ? probe.durationSec : 30;
  // Calibrated for match-source libx264 medium CRF 16 encode (~70M pixel-frames/s) + upload overhead
  const totalPixelFrames = outW * outH * targetFps * durSec;
  const estimatedSeconds = Math.max(5, Math.ceil(totalPixelFrames / 70_000_000) + 3);

  return {
    width: outW,
    height: outH,
    fps: targetFps,
    h264Level,
    maxrateKbps: null,
    durationSec: durSec,
    estimatedSeconds,
  };
}

/**
 * Prepares an MP4 for WhatsApp sharing (`.tt` / `.hd`) using standard 8-bit H.264 + AAC-LC +
 * `+faststart` with clean container metadata:
 * - Already-compliant upright H.264 yuv420p square-SAR AAC-LC faststart MP4s pass through untouched.
 * - Compliant streams with moov-at-end or non-standard brands are losslessly remuxed in <200ms.
 * - HEVC (`hvc1`), rotated (`rotate: 90/270`), 10-bit, or anamorphic streams are cleanly transcoded
 *   to upright square-pixel H.264 at source resolution & FPS so WhatsApp Android never blocks them
 *   as "unusual format / dangerous / corrupted" or squashes their orientation.
 */
export async function normalizeVideoForWhatsApp(
  videoBuffer: Buffer,
  options?: { signal?: AbortSignal },
): Promise<Buffer> {
  const signal = options?.signal;
  throwIfAborted(signal);
  if (videoBuffer.toString("ascii", 4, 8) !== "ftyp") throw new Error("File bukan MP4.");
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "aiko-tt-wa-"));
  const inputPath = path.join(dir, "in.mp4");
  const outputPath = path.join(dir, "out.mp4");

  try {
    await fs.writeFile(inputPath, videoBuffer);
    const probe = await probeMp4File(inputPath, signal);
    if (!probe) throw new Error("Format video tidak terbaca.");

    const isSquareSar = (probe.sarNum ?? 1) === (probe.sarDen ?? 1);
    const isUpright = !probe.rotation || probe.rotation === 0;
    const copyVideo =
      probe.videoCodec === "h264" &&
      probe.pixelFormat === "yuv420p" &&
      isSquareSar &&
      isUpright;
    const hasAudio = Boolean(probe.audioCodec);
    const isAacLc =
      !hasAudio ||
      (probe.audioCodec === "aac" &&
        (!probe.audioProfile || /^lc$/i.test(probe.audioProfile)));
    const faststartClean = isMp4FaststartClean(videoBuffer);

    if (copyVideo && isAacLc && faststartClean) return videoBuffer;

    const isQuarterTurn = probe.rotation === 90 || probe.rotation === 270;
    const rawW = probe.width && probe.width > 0 ? probe.width : 720;
    const rawH = probe.height && probe.height > 0 ? probe.height : 1280;
    const dispW = isQuarterTurn ? rawH : rawW;
    const dispH = isQuarterTurn ? rawW : rawH;
    const targetFps = probe.fps && probe.fps > 0 ? Math.min(60, Math.round(probe.fps)) : 30;
    const h264Level = selectH264Level(dispW, dispH, targetFps);

    const vf = isSquareSar
      ? "pad=ceil(iw/2)*2:ceil(ih/2)*2,setsar=1,format=yuv420p"
      : "scale=trunc(iw*sar/2)*2:trunc(ih/2)*2:flags=lanczos,setsar=1,format=yuv420p";

    const args: string[] = [
      "-nostdin",
      "-y",
      "-f", "mov",
      "-protocol_whitelist", "file",
      "-i",
      inputPath,
      "-map_metadata",
      "-1",
      "-map",
      "0:v:0",
      "-map",
      "0:a:0?",
      ...(copyVideo ? ["-c:v", "copy"] : [
        "-vf", vf,
        "-vsync", "0",
        "-video_track_timescale", "90000",
        "-c:v", "libx264",
        "-profile:v", "high",
        "-level:v", h264Level,
        "-preset", "fast",
        "-pix_fmt", "yuv420p",
        "-crf", "16",
        "-colorspace", "bt709",
        "-color_primaries", "bt709",
        "-color_trc", "bt709",
        "-color_range", "tv",
      ]),
      "-movflags",
      "+faststart",
    ];

    if (hasAudio) {
      if (isAacLc) {
        args.push("-c:a", "copy");
      } else {
        args.push("-c:a", "aac", "-profile:a", "aac_low", "-ar", "48000", "-ac", "2", "-b:a", "192k");
      }
    }

    args.push(outputPath);

    throwIfAborted(signal);
    await runExec(process.env.FFMPEG_PATH || ffmpeg.path, args, {
      timeout: 180_000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
      signal,
    });

    throwIfAborted(signal);
    const normalized = await fs.readFile(outputPath);
    if (normalized.length > 0 && normalized.length <= TIKTOK_MP4_MAX_BYTES && normalized.toString("ascii", 4, 8) === "ftyp") {
      return normalized;
    }
    throw new Error("Hasil konversi bukan MP4 yang valid atau ukurannya terlalu besar.");
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Match-source HD Status encoder for WhatsApp Status (`.hd status` & `.sw`):
 * - Honors displaymatrix rotation (90°/270°) and bakes anamorphic SAR into exact square pixels
 *   (SAR 1:1) so rotated/anamorphic TikTok videos never turn squashed ("gepeng").
 * - Preserves full source resolution, FPS, and colors faithfully (no color shift, no artificial
 *   740p downscale, no 14.2 MB / 4.2 Mbps bitrate cap) using high-fidelity CRF 16 H.264 High +
 *   AAC-LC 192k + `+faststart` and stripped proprietary metadata so WhatsApp Status renders sharp.
 */
export async function enhanceVideoForHdStatus(
  videoBuffer: Buffer,
  options?: { onPlanReady?: (plan: HdStatusVideoPlan) => Promise<void> | void; signal?: AbortSignal },
): Promise<Buffer> {
  const signal = options?.signal;
  throwIfAborted(signal);
  if (videoBuffer.toString("ascii", 4, 8) !== "ftyp") throw new Error("File bukan MP4.");
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "aiko-hd-status-"));
  const inputPath = path.join(dir, "in.mp4");
  const outputPath = path.join(dir, "out.mp4");

  try {
    await fs.writeFile(inputPath, videoBuffer);
    const probe = await probeMp4File(inputPath, signal);
    if (!probe) throw new Error("Format video tidak terbaca.");

    const plan = computeHdStatusVideoPlan(probe);
    const preserveVideoStream =
      probe.videoCodec === "h264" && probe.pixelFormat === "yuv420p" &&
      (probe.sarNum ?? 1) === (probe.sarDen ?? 1) && !probe.rotation &&
      probe.width === plan.width && probe.height === plan.height &&
      probe.fps !== null && Math.abs(probe.fps - plan.fps) < 0.01;
    if (preserveVideoStream) plan.estimatedSeconds = 5;
    throwIfAborted(signal);
    if (options?.onPlanReady && !signal?.aborted) {
      await Promise.resolve(options.onPlanReady(plan)).catch(() => {});
    }
    throwIfAborted(signal);
    // Compatible source streams retain their detail and avoid expensive HD re-encoding.
    if (preserveVideoStream) return normalizeVideoForWhatsApp(videoBuffer, { signal });
    const hasAudio = Boolean(probe.audioCodec);

    const vf = [
      `scale=${plan.width}:${plan.height}:flags=lanczos+accurate_rnd+full_chroma_int`,
      "setsar=1",
      "format=yuv420p",
    ].join(",");

    const args: string[] = [
      "-nostdin",
      "-y",
      "-f", "mov",
      "-protocol_whitelist", "file",
      "-i", inputPath,
      "-map_metadata", "-1",
      "-map", "0:v:0",
      "-map", "0:a:0?",
      "-vf", vf,
      "-r", String(plan.fps),
      "-vsync", "cfr",
      "-video_track_timescale", "90000",
      "-c:v", "libx264",
      "-preset", "medium",
      "-profile:v", "high",
      "-level:v", plan.h264Level,
      "-pix_fmt", "yuv420p",
      "-crf", "16",
      "-g", String(plan.fps * 2),
      "-keyint_min", String(plan.fps),
      "-bf", "2",
      "-refs", "3",
      "-colorspace", "bt709",
      "-color_primaries", "bt709",
      "-color_trc", "bt709",
      "-color_range", "tv",
      "-movflags", "+faststart",
    ];

    if (hasAudio) {
      args.push("-c:a", "aac", "-profile:a", "aac_low", "-ar", "48000", "-ac", "2", "-b:a", "192k");
    }

    args.push(outputPath);

    await runExec(process.env.FFMPEG_PATH || ffmpeg.path, args, {
      timeout: 180_000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
      signal,
    });

    throwIfAborted(signal);
    const enhanced = await fs.readFile(outputPath);
    if (enhanced.length > 0 && enhanced.length <= TIKTOK_MP4_MAX_BYTES && enhanced.toString("ascii", 4, 8) === "ftyp") {
      return enhanced;
    }
    throw new Error("Hasil optimasi HD Status bukan MP4 yang valid.");
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

export function variantCodecScore(v: Variant): number {
  const hint = `${v.CodecType || ""} ${v.GearName || ""}`.toLowerCase();
  if (hint.includes("h264") || hint.includes("avc")) return 1;
  if (hint.includes("h265") || hint.includes("hevc") || hint.includes("hvc1") || hint.includes("bytevc")) return -1;
  return 0;
}

async function resolveTikWmFallback(
  link: URL,
  signal: AbortSignal,
): Promise<{ id: string; urls: string[]; mirrorGroup: string[] } | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(new URL("https://www.tikwm.com/api/"), {
        method: "POST",
        signal,
        headers: {
          "User-Agent": agent,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({ url: link.href, hd: "1" }).toString(),
      });
      if (!res.ok) continue;
      const raw = (await readLimited(res, 2 * 1024 * 1024, 15_000, undefined, signal)).toString("utf8");
      const json = JSON.parse(raw);
      if (json?.code !== 0 || !json?.data) return null;
      const id = /^\d+$/.test(String(json.data.id || "")) ? String(json.data.id) : "video";
      const hdplay = typeof json.data.hdplay === "string" && json.data.hdplay.startsWith("https://") ? json.data.hdplay : "";
      const play = typeof json.data.play === "string" && json.data.play.startsWith("https://") ? json.data.play : "";
      const wmplay = typeof json.data.wmplay === "string" && json.data.wmplay.startsWith("https://") ? json.data.wmplay : "";
      const urls = [...new Set([hdplay, play, wmplay].filter(Boolean))];
      if (urls.length === 0) return null;

      // When hdplay and play have identical byte size on different CDN edges, stripe parallel chunks across both!
      const sameSizeMirrors =
        hdplay && play && hdplay !== play && Number(json.data.hd_size) > 0 && Number(json.data.hd_size) === Number(json.data.size)
          ? [hdplay, play]
          : [];
      return { id, urls, mirrorGroup: sameSizeMirrors };
    } catch {
      if (signal.aborted) {
        signal.throwIfAborted();
      }
      if (attempt === 0) await sleepAbortable(600, signal);
    }
  }
  return null;
}

export async function downloadTikTok(
  link: URL,
  options?: {
    optimizeForWhatsApp?: boolean;
    maxBytes?: number;
    onLargeFileDetected?: (info: TikTokLargeDownloadInfo) => Promise<void> | void;
    signal?: AbortSignal;
  },
) {
  throwIfAborted(options?.signal);
  const maxBytes = options?.maxBytes ?? TIKTOK_MP4_MAX_BYTES;
  const deadline = combineAbortSignals(600_000, options?.signal);

  let cookie: string | undefined;
  let videoId = "";
  let candidateUrls: string[] = [];
  let mirrorGroup: string[] = [];

  try {
    const page = await request(link, false, AbortSignal.any([deadline, AbortSignal.timeout(15_000)]));
    cookie = page.headers.getSetCookie().map(v => v.split(";")[0]).find(v => v.startsWith("tt_chain_token="));
    const html = (await readLimited(page, 5 * 1024 * 1024, 15_000, undefined, deadline)).toString("utf8");
    const payload = load(html)("#__UNIVERSAL_DATA_FOR_REHYDRATION__").text();
    let item: any = null;
    try {
      item = payload ? JSON.parse(payload).__DEFAULT_SCOPE__?.["webapp.video-detail"]?.itemInfo?.itemStruct : null;
    } catch {
      item = null;
    }

    if (item?.video && /^\d+$/.test(item.id)) {
      videoId = String(item.id);
      const video = item.video;
      const variants: Variant[] = Array.isArray(video.bitrateInfo) ? video.bitrateInfo : [];
      const area = (v: Variant) => (v.PlayAddr?.Width || 0) * (v.PlayAddr?.Height || 0);
      const urls = variants
        .filter(v => !v.Format || v.Format.toLowerCase() === "mp4")
        .sort((a, b) =>
          area(b) - area(a) ||
          variantCodecScore(b) - variantCodecScore(a) ||
          (b.Bitrate || 0) - (a.Bitrate || 0),
        )
        .flatMap(v => v.PlayAddr?.UrlList || []);
      candidateUrls = [...new Set([...urls, video.playAddr, video.downloadAddr].filter((u): u is string => typeof u === "string" && u.length > 0))];
    }
  } catch (err) {
    // Never bypass off-domain redirect blocks
    if (err instanceof OffDomainRedirectError) throw err;
    deadline.throwIfAborted();
  }

  // Fallback to TikWM API when TikTok serves a JS/WAF shell or drops the direct connection
  if (candidateUrls.length === 0) {
    const fb = await resolveTikWmFallback(
      link,
      AbortSignal.any([deadline, AbortSignal.timeout(25_000)]),
    );
    if (fb) {
      videoId = fb.id;
      candidateUrls = fb.urls;
      mirrorGroup = fb.mirrorGroup;
    }
  }

  if (!videoId || candidateUrls.length === 0) {
    throw new Error("Video publik tidak ditemukan.");
  }

  const shouldOptimize = options?.optimizeForWhatsApp === true;
  let lastError = "";
  for (const address of candidateUrls) {
    try {
      const mirrorsForThis = mirrorGroup.includes(address)
        ? mirrorGroup.filter((m) => m !== address)
        : [];
      const rawBuffer = await downloadMediaBuffer(
        address,
        maxBytes,
        deadline,
        cookie,
        mirrorsForThis,
        options?.onLargeFileDetected,
      );
      if (rawBuffer.toString("ascii", 4, 8) === "ftyp") {
        const buffer = shouldOptimize
          ? await normalizeVideoForWhatsApp(rawBuffer, { signal: options?.signal })
          : rawBuffer;
        return { buffer, fileName: `TikTok-${videoId}.mp4` };
      }
    } catch (err: any) {
      deadline.throwIfAborted();
      lastError = err?.message || lastError;
    }
  }
  throw new Error(lastError || "MP4 publik TikTok tidak tersedia.");
}

/**
 * Extracts stereo 192 kbps MP3 audio from an MP4 video buffer using ffmpeg.
 */
export async function convertVideoBufferToMp3(
  videoBuffer: Buffer,
  options?: { signal?: AbortSignal },
): Promise<Buffer> {
  const signal = options?.signal;
  throwIfAborted(signal);
  if (!videoBuffer || videoBuffer.length === 0) {
    throw new Error("Buffer video kosong, tidak bisa dikonversi ke MP3.");
  }
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "aiko-ttm-"));
  const inputPath = path.join(dir, "input.mp4");
  const outputPath = path.join(dir, "output.mp3");
  try {
    await fs.writeFile(inputPath, videoBuffer);
    throwIfAborted(signal);
    await runExec(
      process.env.FFMPEG_PATH || ffmpeg.path,
      [
        "-nostdin",
        "-y",
        "-i",
        inputPath,
        "-vn",
        "-ar",
        "44100",
        "-ac",
        "2",
        "-c:a",
        "libmp3lame",
        "-b:a",
        "192k",
        outputPath,
      ],
      { timeout: 45_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true, signal },
    );
    throwIfAborted(signal);
    const mp3 = await fs.readFile(outputPath);
    if (!mp3.length) {
      throw new Error("Hasil konversi MP3 kosong.");
    }
    return mp3;
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Downloads a public TikTok video and converts its audio track into MP3 (.ttm command).
 */
export async function downloadTikTokAudio(
  link: URL,
  downloader: typeof downloadTikTok = downloadTikTok,
  converter: typeof convertVideoBufferToMp3 = convertVideoBufferToMp3,
  options?: { signal?: AbortSignal },
): Promise<{ buffer: Buffer; fileName: string }> {
  const { buffer: videoBuffer, fileName: mp4Name } = await downloader(link, {
    optimizeForWhatsApp: false,
    signal: options?.signal,
  });
  const mp3Buffer = options?.signal
    ? await converter(videoBuffer, { signal: options.signal })
    : await converter(videoBuffer);
  const mp3Name = mp4Name.replace(/\.mp4$/i, ".mp3");
  return {
    buffer: mp3Buffer,
    fileName: mp3Name.endsWith(".mp3") ? mp3Name : `${mp3Name}.mp3`,
  };
}
