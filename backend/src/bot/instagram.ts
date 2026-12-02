import http2 from "node:http2";
import zlib from "node:zlib";
import { load } from "cheerio";
import sharp from "sharp";
import { combineAbortSignals, isAbortError, throwIfAborted } from "./cancel";

const PAGE_HOSTS = new Set(["instagram.com", "www.instagram.com", "m.instagram.com"]);
const FALLBACK_EMBED_HOST = "kkinstagram.com";
const MEDIA_HOST_RX = /(^|\.)(cdninstagram\.com|fbcdn\.net|instagram\.com)$/;
const DESKTOP_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const USER_AGENT =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
const CRAWLER_USER_AGENT =
  "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)";
const WHATSAPP_USER_AGENT = "WhatsApp/2.23.20.0 A";
export const INSTAGRAM_MEDIA_MAX_BYTES = 512 * 1024 * 1024;
const MAX_CAROUSEL_ITEMS = 10;

export interface InstagramMediaItem {
  kind: "image" | "video";
  buffer: Buffer;
  mimetype: "image/jpeg" | "video/mp4";
  fileName: string;
}

export interface ExtractedInstagramCandidate {
  kind: "image" | "video";
  url: string;
}

/**
 * Strictly validates a public Instagram post/reel/TV link and strips tracking parameters.
 */
export function instagramLink(input: string): URL | undefined {
  try {
    const url = new URL(input.trim());
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.port ||
      !PAGE_HOSTS.has(url.hostname)
    ) {
      return undefined;
    }
    const match = url.pathname.match(/^\/(?:[\w.-]+\/)?(p|reel|reels|tv)\/([\w-]+)\/?$/i);
    if (!match) return undefined;
    const type = match[1].toLowerCase() === "reels" ? "reel" : match[1].toLowerCase();
    const shortcode = match[2];
    return new URL(`https://www.instagram.com/${type}/${shortcode}/`);
  } catch {
    return undefined;
  }
}

export function extractInstagramShortcode(link: URL): string {
  const m = link.pathname.match(/\/(?:p|reel|reels|tv)\/([\w-]+)/i);
  return m?.[1] || "media";
}

function unescapeJsonUrl(raw: string): string {
  return raw
    .replace(/\\\\u0026/gi, "&")
    .replace(/\\u0026/gi, "&")
    .replace(/\\\\u0025/gi, "%")
    .replace(/\\u0025/gi, "%")
    .replace(/\\\\\//g, "/")
    .replace(/\\\//g, "/")
    .replace(/&amp;/g, "&")
    .trim();
}

function isAllowedMediaUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return (
      u.protocol === "https:" &&
      !u.username &&
      !u.password &&
      !u.port &&
      MEDIA_HOST_RX.test(u.hostname)
    );
  } catch {
    return false;
  }
}

function pickBestMediaUrl(items: unknown): string | undefined {
  if (!Array.isArray(items) || items.length === 0) return undefined;
  const ranked = items
    .map((item: any, idx: number) => ({
      url: typeof item?.url === "string" ? item.url : "",
      area: Number(item?.width || 0) * Number(item?.height || 0),
      idx,
    }))
    .filter((entry) => entry.url.length > 0)
    .sort((a, b) => b.area - a.area || a.idx - b.idx);
  return ranked[0]?.url;
}

/**
 * Recursively collects video/image URLs from Instagram JSON structures (shortcode_media, carousels, GraphQL).
 */
function collectFromGraphNode(
  node: any,
  out: ExtractedInstagramCandidate[],
  seen: Set<string>,
): void {
  if (!node || typeof node !== "object" || out.length >= MAX_CAROUSEL_ITEMS) return;

  // Carousel children
  const sidecarEdges = node.edge_sidecar_to_children?.edges;
  if (Array.isArray(sidecarEdges) && sidecarEdges.length > 0) {
    for (const edge of sidecarEdges) {
      collectFromGraphNode(edge?.node || edge, out, seen);
    }
    return;
  }
  const carouselMedia = node.carousel_media;
  if (Array.isArray(carouselMedia) && carouselMedia.length > 0) {
    for (const item of carouselMedia) {
      collectFromGraphNode(item, out, seen);
    }
    return;
  }

  // Video first
  const videoUrl =
    (typeof node.video_url === "string" && node.video_url) ||
    pickBestMediaUrl(node.video_versions);
  if (typeof videoUrl === "string" && videoUrl) {
    const clean = unescapeJsonUrl(videoUrl);
    if (isAllowedMediaUrl(clean) && !seen.has(clean)) {
      seen.add(clean);
      out.push({ kind: "video", url: clean });
    }
    return;
  }

  // Image
  const imageUrl =
    (typeof node.display_url === "string" && node.display_url) ||
    pickBestMediaUrl(node.image_versions2?.candidates);
  if (typeof imageUrl === "string" && imageUrl) {
    const clean = unescapeJsonUrl(imageUrl);
    if (isAllowedMediaUrl(clean) && !seen.has(clean)) {
      seen.add(clean);
      out.push({ kind: "image", url: clean });
    }
  }
}

function collectFromParsedJson(
  obj: unknown,
  results: ExtractedInstagramCandidate[],
  seen: Set<string>,
  targetShortcode?: string,
): void {
  if (!obj || typeof obj !== "object") return;

  // Pass 1: When a target shortcode is known, prefer the exact matching post node so related/suggested
  // reels or posts inside Instagram's SSR payload are never mixed into the requested item.
  if (targetShortcode) {
    const stack: any[] = [obj];
    while (stack.length > 0 && results.length < MAX_CAROUSEL_ITEMS) {
      const cur = stack.pop();
      if (!cur || typeof cur !== "object") continue;
      if (
        (cur.code === targetShortcode || cur.shortcode === targetShortcode) &&
        (cur.video_versions ||
          cur.carousel_media ||
          cur.edge_sidecar_to_children ||
          cur.image_versions2 ||
          cur.video_url ||
          cur.display_url)
      ) {
        collectFromGraphNode(cur, results, seen);
        continue;
      }
      for (const val of Object.values(cur)) {
        if (val && typeof val === "object") stack.push(val);
      }
    }
    if (results.length > 0) return;
  }

  // Pass 2: Generic GraphQL / Polaris media traversal (used when HTML omits shortcode fields).
  const stack: any[] = [obj];
  while (stack.length > 0 && results.length < MAX_CAROUSEL_ITEMS) {
    const cur = stack.pop();
    if (!cur || typeof cur !== "object") continue;
    if (cur.shortcode_media || cur.xdt_shortcode_media) {
      collectFromGraphNode(cur.shortcode_media || cur.xdt_shortcode_media, results, seen);
      continue;
    }
    if (
      cur.edge_sidecar_to_children ||
      cur.carousel_media ||
      cur.video_url ||
      cur.video_versions ||
      cur.image_versions2
    ) {
      collectFromGraphNode(cur, results, seen);
      continue;
    }
    for (const val of Object.values(cur)) {
      if (val && typeof val === "object") stack.push(val);
    }
  }
}

/**
 * Extracts media candidates (images & videos, including carousels) from Instagram embed/page HTML.
 */
export function extractInstagramCandidatesFromHtml(
  html: string,
  targetShortcode?: string,
): ExtractedInstagramCandidate[] {
  const results: ExtractedInstagramCandidate[] = [];
  const seen = new Set<string>();
  const pushUnique = (kind: "image" | "video", raw: string | undefined) => {
    if (!raw || results.length >= MAX_CAROUSEL_ITEMS) return;
    const clean = unescapeJsonUrl(raw);
    if (!isAllowedMediaUrl(clean) || seen.has(clean)) return;
    seen.add(clean);
    results.push({ kind, url: clean });
  };

  // 1. Parse embedded JSON blocks (window.__additionalDataLoaded / shortcode_media)
  const additionalMatches = html.matchAll(
    /window\.__additionalDataLoaded\s*\(\s*['"][^'"]+['"]\s*,\s*(\{[\s\S]*?\})\s*\)\s*;/g,
  );
  for (const m of additionalMatches) {
    try {
      const parsed = JSON.parse(m[1]);
      collectFromGraphNode(
        parsed?.graphql?.shortcode_media || parsed?.shortcode_media || parsed?.items?.[0] || parsed,
        results,
        seen,
      );
    } catch {
      // ignore malformed block
    }
  }

  const $ = load(html);

  // 2. Parse <script type="application/json"> payloads (modern IG SSR & HTTP/2 BigPipe)
  if (results.length === 0) {
    $('script[type="application/json"]').each((_idx, el) => {
      if (results.length >= MAX_CAROUSEL_ITEMS) return;
      const text = $(el).text();
      if (
        !text ||
        (!text.includes("video_versions") &&
          !text.includes("video_url") &&
          !text.includes("image_versions2") &&
          !text.includes("display_url") &&
          !text.includes("carousel_media") &&
          !text.includes("edge_sidecar_to_children"))
      ) {
        return;
      }
      if (targetShortcode && !text.includes(targetShortcode)) return;
      try {
        collectFromParsedJson(JSON.parse(text), results, seen, targetShortcode);
      } catch {
        // ignore malformed json script
      }
    });
  }

  // 2b. Fallback scan of <script[type="application/json"]> without shortcode filter (e.g. fixtures/minimal HTML)
  if (results.length === 0 && targetShortcode) {
    $('script[type="application/json"]').each((_idx, el) => {
      if (results.length >= MAX_CAROUSEL_ITEMS) return;
      const text = $(el).text();
      if (
        !text ||
        (!text.includes("video_versions") &&
          !text.includes("video_url") &&
          !text.includes("display_url") &&
          !text.includes("carousel_media") &&
          !text.includes("edge_sidecar_to_children"))
      ) {
        return;
      }
      try {
        collectFromParsedJson(JSON.parse(text), results, seen);
      } catch {
        // ignore
      }
    });
  }

  // 3. Parse double-escaped or inline JS string JSON inside embed/captioned scripts (\"video_url\":\"https:\\\/\\\/...\")
  if (results.length === 0) {
    $("script").each((_idx, el) => {
      if (results.length >= MAX_CAROUSEL_ITEMS) return;
      const text = $(el).text();
      if (!text || (!text.includes("video_url") && !text.includes("display_url"))) return;

      for (const vm of text.matchAll(/\\?"video_url\\?"\s*:\s*\\?"(https?:\\+\/\\+\/[^"\\]+(?:\\.[^"\\]*)*?)\\?"/g)) {
        pushUnique("video", vm[1]);
      }
      if (results.length === 0) {
        for (const vm of text.matchAll(/"video_url"\s*:\s*"(https?:\\?\/\\?\/[^"]+)"/g)) {
          pushUnique("video", vm[1]);
        }
      }
      if (results.length === 0) {
        // Do not return display_url as a final image when embed explicitly marks the post as a video
        const isVideoOnlyStub = /\\?"is_video\\?"\s*:\s*true/.test(text);
        if (!isVideoOnlyStub) {
          for (const im of text.matchAll(/\\?"display_url\\?"\s*:\s*\\?"(https?:\\+\/\\+\/[^"\\]+(?:\\.[^"\\]*)*?)\\?"/g)) {
            pushUnique("image", im[1]);
          }
          if (results.length === 0) {
            for (const im of text.matchAll(/"display_url"\s*:\s*"(https?:\\?\/\\?\/[^"]+)"/g)) {
              pushUnique("image", im[1]);
            }
          }
        }
      }
    });
  }

  // 4. Fallback to OpenGraph tags and EmbedMedia elements
  if (results.length === 0) {
    const ogVideo =
      $('meta[property="og:video:secure_url"]').attr("content") ||
      $('meta[property="og:video"]').attr("content") ||
      $("video source").first().attr("src") ||
      $("video").first().attr("src");
    pushUnique("video", ogVideo);

    if (results.length === 0) {
      const embedImg = $("img.EmbeddedMediaImage").first().attr("src");
      const ogImage = $('meta[property="og:image"]').attr("content");
      pushUnique("image", embedImg || ogImage);
    }
  }

  return results;
}

async function fetchAllowlisted(
  url: URL,
  isMedia: boolean,
  signal: AbortSignal,
  userAgent: string = USER_AGENT,
): Promise<Response> {
  let current = url;
  for (let hop = 0; hop < 6; hop++) {
    const okHost = isMedia
      ? MEDIA_HOST_RX.test(current.hostname)
      : PAGE_HOSTS.has(current.hostname) || current.hostname === FALLBACK_EMBED_HOST;
    if (current.protocol !== "https:" || current.username || current.password || current.port || !okHost) {
      break;
    }
    const res = await fetch(current, {
      signal,
      redirect: "manual",
      headers: {
        "User-Agent": userAgent,
        Accept: isMedia
          ? "*/*"
          : "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7",
        Referer: "https://www.instagram.com/",
      },
    });
    if (res.ok) return res;
    await res.body?.cancel();
    const loc = res.headers.get("location");
    if (!loc || res.status < 300 || res.status >= 400) break;
    const nextUrl = new URL(loc, current);
    if (!isMedia && isAllowedMediaUrl(nextUrl.href) && !PAGE_HOSTS.has(nextUrl.hostname)) {
      isMedia = true;
    }
    current = nextUrl;
  }
  throw new Error("Instagram tidak menyediakan media publik dari tautan ini.");
}

/**
 * Fetches an Instagram page over native HTTP/2 with browser navigation headers.
 * Meta's SSR BigPipe only streams full Polaris media JSON (`video_versions`, `carousel_media`,
 * `image_versions2`, including copyright-flagged Reels) over HTTP/2 navigation requests.
 */
async function fetchInstagramPageHttp2(
  url: URL,
  signal: AbortSignal,
  maxBytes: number = 8 * 1024 * 1024,
): Promise<string> {
  let current = url;
  for (let hop = 0; hop < 4; hop++) {
    if (
      current.protocol !== "https:" ||
      current.username ||
      current.password ||
      current.port ||
      !PAGE_HOSTS.has(current.hostname)
    ) {
      break;
    }
    const res = await new Promise<{ status: number; location?: string; html: string }>((resolve, reject) => {
      if (signal.aborted) {
        reject(signal.reason || new Error("Aborted"));
        return;
      }
      const client = http2.connect(current.origin);
      let settled = false;
      const done = (fn: () => void) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        try {
          client.close();
        } catch {
          // ignore
        }
        fn();
      };
      const onAbort = () => {
        done(() => reject(signal.reason || new Error("Timeout")));
      };
      signal.addEventListener("abort", onAbort, { once: true });
      client.on("error", (err) => done(() => reject(err)));

      const req = client.request({
        ":method": "GET",
        ":path": current.pathname + current.search,
        "user-agent": DESKTOP_USER_AGENT,
        accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "accept-language": "en-US,en;q=0.9",
        "accept-encoding": "gzip, br",
        "sec-fetch-mode": "navigate",
        "sec-fetch-dest": "document",
        "sec-fetch-site": "none",
      });

      let status = 0;
      let encoding = "";
      let location: string | undefined;
      const chunks: Buffer[] = [];
      let total = 0;

      req.on("response", (headers) => {
        status = Number(headers[":status"] || 0);
        encoding = String(headers["content-encoding"] || "").toLowerCase();
        const locHeader = headers["location"];
        location = Array.isArray(locHeader) ? locHeader[0] : locHeader;
      });
      req.on("data", (chunk: Buffer) => {
        total += chunk.length;
        if (total > maxBytes) {
          req.close();
          done(() => reject(new Error("Respons HTML Instagram terlalu besar.")));
          return;
        }
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      });
      req.on("end", () => {
        done(() => {
          try {
            let buf = Buffer.concat(chunks, total);
            if (encoding === "gzip") buf = zlib.gunzipSync(buf);
            else if (encoding === "br") buf = zlib.brotliDecompressSync(buf);
            resolve({ status, location, html: buf.toString("utf8") });
          } catch (err) {
            reject(err);
          }
        });
      });
      req.on("error", (err) => done(() => reject(err)));
      req.end();
    });

    if (res.status >= 200 && res.status < 300) return res.html;
    if (res.location && res.status >= 300 && res.status < 400) {
      current = new URL(res.location, current);
      continue;
    }
    break;
  }
  throw new Error("Instagram HTTP/2 SSR tidak tersedia.");
}

function guessKindFromUrl(urlStr: string): "video" | "image" {
  try {
    const p = new URL(urlStr).pathname.toLowerCase();
    if (p.endsWith(".mp4") || p.includes(".mp4")) return "video";
  } catch {
    // ignore
  }
  return "image";
}

async function resolveRedirectMediaCandidate(
  probeUrl: URL,
  userAgent: string,
  signal: AbortSignal,
): Promise<ExtractedInstagramCandidate[]> {
  try {
    const res = await fetch(probeUrl, {
      signal,
      redirect: "manual",
      headers: {
        "User-Agent": userAgent,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7",
      },
    });
    const loc = res.headers.get("location");
    if (loc && res.status >= 300 && res.status < 400) {
      await res.body?.cancel();
      const target = new URL(loc, probeUrl).href;
      if (isAllowedMediaUrl(target)) {
        return [{ kind: guessKindFromUrl(target), url: target }];
      }
      return [];
    }
    if (res.ok) {
      const ct = (res.headers.get("content-type") || "").toLowerCase();
      if (ct.includes("text/html")) {
        const html = (await readLimited(res, 5 * 1024 * 1024, signal)).toString("utf8");
        return extractInstagramCandidatesFromHtml(html);
      }
      await res.body?.cancel();
    } else {
      await res.body?.cancel();
    }
  } catch {
    if (signal.aborted && isAbortError(signal.reason)) {
      signal.throwIfAborted();
    }
    // caller handles fallback
  }
  return [];
}

async function readLimited(
  response: Response,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<Buffer> {
  throwIfAborted(signal);
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Respons Instagram kosong.");
  const chunks: Buffer[] = [];
  let total = 0;
  let onAbort: (() => void) | undefined;
  const abortPromise = signal
    ? new Promise<never>((_, reject) => {
        onAbort = () => {
          void reader.cancel().catch(() => {});
          reject(
            signal.reason instanceof Error
              ? signal.reason
              : new DOMException("Aborted", "AbortError"),
          );
        };
        signal.addEventListener("abort", onAbort, { once: true });
      })
    : null;
  abortPromise?.catch(() => {});
  try {
    if (Number(response.headers.get("content-length")) > maxBytes) {
      throw new Error("Ukuran media Instagram terlalu besar.");
    }
    while (true) {
      throwIfAborted(signal);
      const { value, done } = abortPromise
        ? await Promise.race([reader.read(), abortPromise])
        : await reader.read();
      if (done) break;
      total += value.length;
      if (total > maxBytes) {
        throw new Error("Ukuran media Instagram terlalu besar.");
      }
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks, total);
  } finally {
    if (signal && onAbort) signal.removeEventListener("abort", onAbort);
    await reader.cancel().catch(() => {});
  }
}

/**
 * Downloads public Instagram photos, videos, reels, or carousels without requiring login.
 * Uses fast embed parsing first, then HTTP/2 Polaris SSR for full video/carousel resolution
 * (including Reels where embed omits video_url), and converts images to WhatsApp-compatible JPEG.
 */
export async function downloadInstagram(
  link: URL,
  options?: { signal?: AbortSignal },
): Promise<InstagramMediaItem[]> {
  throwIfAborted(options?.signal);
  const deadline = combineAbortSignals(240_000, options?.signal);
  const shortcode = extractInstagramShortcode(link);
  const isReelUrl = /^\/reel\//i.test(link.pathname);
  const embedUrl = new URL(`${link.href.replace(/\/?$/, "/")}embed/captioned/`);

  let candidates: ExtractedInstagramCandidate[] = [];

  // 1. Fast path: /embed/captioned/ (returns video_url & carousels in <1s when unblocked)
  try {
    const res = await fetchAllowlisted(
      embedUrl,
      false,
      AbortSignal.any([deadline, AbortSignal.timeout(15_000)]),
      USER_AGENT,
    );
    const html = (await readLimited(res, 5 * 1024 * 1024, deadline)).toString("utf8");
    candidates = extractInstagramCandidatesFromHtml(html, shortcode);
  } catch {
    deadline.throwIfAborted();
  }

  const hasVideo = () => candidates.some((c) => c.kind === "video");
  const hasRichMedia = () => hasVideo() || candidates.length > 1;

  // 2. Primary full-SSR path via native HTTP/2: retrieves full `video_versions` MP4 (even for
  // copyright-flagged Reels where embed omits video_url), full carousels, and full-res photos.
  if (!hasRichMedia() && (isReelUrl || candidates.length === 0)) {
    try {
      const h2Html = await fetchInstagramPageHttp2(
        link,
        AbortSignal.any([deadline, AbortSignal.timeout(35_000)]),
      );
      const h2Candidates = extractInstagramCandidatesFromHtml(h2Html, shortcode);
      if (h2Candidates.length > 0) {
        candidates = [...h2Candidates, ...candidates];
      }
    } catch {
      deadline.throwIfAborted();
    }
  }

  // Only true multi-item posts from embed/HTTP2 SSR are carousels; later single-image fallbacks must
  // never turn a single-photo post into a duplicate 2-image send.
  const isTrueCarousel = candidates.length > 1;

  // 3. Secondary fallbacks for photo posts (crawler SSR, /media/?size=l, kkinstagram)
  if (!isReelUrl && candidates.length === 0) {
    for (const ua of [USER_AGENT, CRAWLER_USER_AGENT]) {
      try {
        const res = await fetchAllowlisted(
          link,
          false,
          AbortSignal.any([deadline, AbortSignal.timeout(15_000)]),
          ua,
        );
        const html = (await readLimited(res, 5 * 1024 * 1024, deadline)).toString("utf8");
        const found = extractInstagramCandidatesFromHtml(html, shortcode);
        if (found.length > 0) {
          candidates = [...found, ...candidates];
          break;
        }
      } catch {
        deadline.throwIfAborted();
      }
    }
  }

  if (!isReelUrl && !isTrueCarousel && !hasVideo()) {
    const mediaUrl = new URL(`${link.href.replace(/\/?$/, "/")}media/?size=l`);
    const fullImgCandidates = await resolveRedirectMediaCandidate(
      mediaUrl,
      USER_AGENT,
      AbortSignal.any([deadline, AbortSignal.timeout(15_000)]),
    );
    if (fullImgCandidates.length > 0) {
      candidates = [...fullImgCandidates, ...candidates];
    } else if (candidates.length === 0) {
      const kkUrl = new URL(`https://${FALLBACK_EMBED_HOST}${link.pathname}`);
      const kkCandidates = await resolveRedirectMediaCandidate(
        kkUrl,
        WHATSAPP_USER_AGENT,
        AbortSignal.any([deadline, AbortSignal.timeout(15_000)]),
      );
      if (kkCandidates.length > 0) {
        candidates = [...kkCandidates, ...candidates];
      }
    }
  }

  // Never silently serve a static thumbnail JPG when the user requested a /reel/ video
  if (isReelUrl) {
    const videoOnly = candidates.filter((c) => c.kind === "video");
    if (videoOnly.length === 0) {
      throw new Error(
        "Video reel Instagram belum berhasil diambil. Pastikan reel bersifat publik (bukan akun privat).",
      );
    }
    candidates = videoOnly;
  }

  if (candidates.length === 0) {
    throw new Error(
      "Media publik Instagram tidak ditemukan. Pastikan postingan/reel bersifat publik (bukan akun privat).",
    );
  }

  // Deduplicate by URL while preserving priority order
  const deduped: ExtractedInstagramCandidate[] = [];
  const seenUrls = new Set<string>();
  for (const c of candidates) {
    if (!seenUrls.has(c.url)) {
      seenUrls.add(c.url);
      deduped.push(c);
    }
  }

  const downloaded: InstagramMediaItem[] = [];
  let index = 1;
  const maxItemsToSend = isTrueCarousel ? MAX_CAROUSEL_ITEMS : 1;
  for (const cand of deduped.slice(0, MAX_CAROUSEL_ITEMS)) {
    deadline.throwIfAborted();
    if (downloaded.length >= maxItemsToSend) break;
    try {
      const mediaRes = await fetchAllowlisted(
        new URL(cand.url),
        true,
        AbortSignal.any([deadline, AbortSignal.timeout(120_000)]),
        DESKTOP_USER_AGENT,
      );
      const ct = (mediaRes.headers.get("content-type") || "").toLowerCase();
      const raw = await readLimited(mediaRes, INSTAGRAM_MEDIA_MAX_BYTES, deadline);
      if (!raw.length) continue;

      const isMp4 = raw.subarray(4, 8).toString("ascii") === "ftyp";
      if (cand.kind === "video" || ct.includes("video/mp4") || isMp4) {
        if (!isMp4) continue;
        downloaded.push({
          kind: "video",
          buffer: raw,
          mimetype: "video/mp4",
          fileName: `Instagram-${shortcode}-${index}.mp4`,
        });
        index++;
      } else {
        // Normalize WebP/HEIC/PNG/JPEG into crisp standard JPEG compatible across all WhatsApp clients
        let jpegBuf: Buffer;
        try {
          jpegBuf = await sharp(raw, { limitInputPixels: 25_000_000 })
            .rotate()
            .jpeg({ quality: 90 })
            .toBuffer();
        } catch {
          jpegBuf = raw;
        }
        downloaded.push({
          kind: "image",
          buffer: jpegBuf,
          mimetype: "image/jpeg",
          fileName: `Instagram-${shortcode}-${index}.jpg`,
        });
        index++;
      }
    } catch {
      deadline.throwIfAborted();
    }
  }

  if (downloaded.length === 0) {
    throw new Error("Media Instagram gagal diunduh. Pastikan tautan masih publik lalu coba lagi.");
  }
  return downloaded;
}
