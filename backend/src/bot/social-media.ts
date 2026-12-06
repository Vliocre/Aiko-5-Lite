import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { load } from "cheerio";
import sharp from "sharp";
import ffmpeg from "@ffmpeg-installer/ffmpeg";
import { throwIfAborted } from "./cancel";

const run = promisify(execFile);
export type SocialCommand = "yt" | "ytm" | "pin" | "fb" | "fbm";
export interface SocialMediaItem {
  kind: "image" | "video" | "audio";
  buffer: Buffer;
  fileName: string;
}
const youtubeHosts = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be"]);
const facebookHosts = new Set(["facebook.com", "www.facebook.com", "m.facebook.com", "mbasic.facebook.com", "fb.watch", "www.fb.watch"]);
const pinterestHosts = new Set(["pinterest.com", "www.pinterest.com", "id.pinterest.com", "pin.it", "www.pin.it"]);

export function socialMediaLink(command: SocialCommand, raw: string): URL | undefined {
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== "https:" || url.username || url.password || url.port) return undefined;
    if (command === "yt" || command === "ytm") {
      if (!youtubeHosts.has(url.hostname)) return undefined;
      const id = url.hostname === "youtu.be" ? url.pathname.slice(1)
        : url.pathname === "/watch" ? url.searchParams.get("v")
        : url.pathname.match(/^\/(?:shorts|live|embed)\/([\w-]+)\/?$/)?.[1];
      if (!id || !/^[\w-]{11}$/.test(id)) return undefined;
      return new URL("https://www.youtube.com/watch?v=" + id);
    }
    if (command === "pin") {
      if (!pinterestHosts.has(url.hostname)) return undefined;
      if (url.hostname.endsWith("pin.it") ? !/^\/[A-Za-z0-9]+\/?$/.test(url.pathname) : !/^\/pin\/(?:[\w-]+--)?\d+\/?$/.test(url.pathname)) return undefined;
    } else {
      if (!facebookHosts.has(url.hostname)) return undefined;
      if (url.hostname.endsWith("fb.watch")) {
        if (!/^\/[A-Za-z0-9_-]+\/?$/.test(url.pathname)) return undefined;
      } else if (!/^\/(?:reel\/\d+|video\.php|watch\/?|share\/(?:v|r)\/[A-Za-z0-9]+|[^/]+\/(?:videos|posts)\/[^/]+|videos\/\d+)\/?$/.test(url.pathname)) return undefined;
      if (/^\/(?:watch\/?|video\.php)$/.test(url.pathname) && !/^\d+$/.test(url.searchParams.get("v") || "")) return undefined;
    }
    url.hash = "";
    return url;
  } catch { return undefined; }
}

async function fetchLimited(url: URL, maxBytes: number, signal: AbortSignal, allowedHost: (host: string) => boolean): Promise<Buffer> {
  let current = url;
  for (let redirects = 0; redirects <= 5; redirects++) {
    if (current.protocol !== "https:" || current.username || current.password || current.port || !allowedHost(current.hostname)) throw new Error("Tujuan unduhan tidak valid.");
    const response = await fetch(current, {signal, redirect:"manual", headers:{"User-Agent":"Mozilla/5.0"}});
    if ([301,302,303,307,308].includes(response.status)) {
      const next = response.headers.get("location");
      await response.body?.cancel();
      if (!next) throw new Error("Redirect media tidak valid.");
      current = new URL(next, current);
      continue;
    }
    if (!response.ok || !response.body) { await response.body?.cancel(); throw new Error("Media publik tidak tersedia."); }
    if (Number(response.headers.get("content-length")) > maxBytes) { await response.body.cancel(); throw new Error("Media melebihi batas ukuran."); }
    const reader = response.body.getReader();
    const chunks: Buffer[] = [];
    let bytes = 0;
    try {
      while (true) {
        const item = await reader.read();
        if (item.done) break;
        bytes += item.value.length;
        if (bytes > maxBytes) throw new Error("Media melebihi batas ukuran.");
        chunks.push(Buffer.from(item.value));
      }
    } finally { await reader.cancel().catch(() => {}); }
    return Buffer.concat(chunks);
  }
  throw new Error("Redirect terlalu banyak.");
}

export function pinterestPreview(html: string): { image?: URL; video: boolean; videoUrl?: URL } {
  const page = load(html);
  const image = page('meta[property="og:image"]').attr("content");
  let url: URL | undefined;
  try {
    const parsed = new URL(image || "");
    if (parsed.protocol === "https:" && /(^|\.)pinimg\.com$/.test(parsed.hostname) && !parsed.username && !parsed.password && !parsed.port) url = parsed;
  } catch {}
  let videoUrl: URL | undefined;
  const videoSnippet = page('script[data-test-id="video-snippet"]').text();
  try {
    const data = JSON.parse(videoSnippet);
    const parsed = new URL(data.contentUrl);
    if (data["@type"] === "VideoObject" && parsed.protocol === "https:" &&
      /(^|\.)pinimg\.com$/.test(parsed.hostname) && /\.mp4$/i.test(parsed.pathname) &&
      !parsed.username && !parsed.password && !parsed.port) videoUrl = parsed;
  } catch {}
  return { image: url, videoUrl, video: Boolean(videoSnippet) || page('meta[property="og:video"], meta[property="og:video:url"]').length > 0 || /"video_list"\s*:\s*\{\s*"/.test(html) };
}

async function downloadPinMedia(url: URL, signal: AbortSignal, maxBytes: number): Promise<SocialMediaItem[]> {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(30000)]);
  const html = (await fetchLimited(url, 5 * 1024 * 1024, deadline, host => pinterestHosts.has(host))).toString("utf8");
  const preview = pinterestPreview(html);
  if (preview.videoUrl) {
    const buffer = await fetchLimited(preview.videoUrl, maxBytes, deadline, host => /(^|\.)pinimg\.com$/.test(host));
    return [{kind:"video", buffer, fileName:"Pinterest.mp4"}];
  }
  if (!preview.image || preview.video) throw new Error("Media Pinterest tidak tersedia.");
  const bytes = await fetchLimited(preview.image, maxBytes, deadline, host => /(^|\.)pinimg\.com$/.test(host));
  const buffer = await sharp(bytes, {limitInputPixels:40_000_000}).rotate().jpeg({quality:92}).toBuffer();
  if (buffer.length > maxBytes) throw new Error("Gambar melebihi batas ukuran.");
  return [{kind:"image", buffer, fileName:"Pinterest.jpg"}];
}

export async function downloadSocialMedia(url: URL, command: SocialCommand, options: {signal: AbortSignal; maxBytes: number}, execute: typeof run = run): Promise<SocialMediaItem[]> {
  throwIfAborted(options.signal);
  if (!socialMediaLink(command, url.href)) throw new Error("Tautan media tidak valid.");
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "aiko-social-"));
  const audioOnly = command === "ytm" || command === "fbm";
  try {
    const binary = process.env.YT_DLP_PATH || path.resolve(__dirname, "../../tools", process.platform === "win32" ? "yt-dlp.exe" : "yt-dlp");
    const args = [
      "--ignore-config", "--no-cache-dir", "--no-playlist", "--playlist-end", "1",
      "--no-progress", "--quiet", "--no-warnings", "--socket-timeout", "20", "--retries", "2",
      "--fragment-retries", "2", "--concurrent-fragments", "2", "--max-filesize", String(options.maxBytes),
      "--match-filter", "!is_live", "--js-runtimes", "node:" + process.execPath,
      "--ffmpeg-location", process.env.FFMPEG_PATH || ffmpeg.path,
      "--format", audioOnly ? "bestaudio/best" : "bestvideo[height<=1080][ext=mp4][vcodec^=avc1]+bestaudio[ext=m4a]/best[ext=mp4][vcodec^=avc1]/best[ext=mp4]/best",
      "--merge-output-format", "mp4", "--paths", directory, "--output", "media.%(ext)s",
      "--print", "after_move:filepath", "--", url.href,
    ];
    const {stdout} = await execute(binary, args, {signal:options.signal, timeout:480000, maxBuffer:2*1024*1024, windowsHide:true});
    throwIfAborted(options.signal);
    const filename = stdout.trim().split(/\r?\n/).at(-1);
    if (!filename) throw new Error("Tidak ada media yang bisa diunduh.");
    const fullPath = path.resolve(filename);
    if (path.dirname(fullPath) !== path.resolve(directory)) throw new Error("Lokasi media tidak valid.");
    const stat = await fs.stat(fullPath);
    if (!stat.size || stat.size > options.maxBytes) throw new Error("Media kosong atau melebihi 128 MB.");
    const buffer = await fs.readFile(fullPath);
    return [{kind:audioOnly ? "audio" : "video", buffer, fileName:command.startsWith("yt") ? "YouTube.mp4" : command === "pin" ? "Pinterest.mp4" : "Facebook.mp4"}];
  } catch (error) {
    throwIfAborted(options.signal);
    if (command === "pin") return await downloadPinMedia(url, options.signal, options.maxBytes);
    throw error;
  } finally { await fs.rm(directory, {recursive:true, force:true}); }
}
