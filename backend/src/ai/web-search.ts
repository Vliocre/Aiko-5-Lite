import { load } from "cheerio";

export interface WebSource { title: string; url: string; snippet: string; date?: string; }
export interface WebLookup {
  query: string;
  checkedAt: string;
  sources: WebSource[];
  status: "ok" | "failed" | "empty";
  note?: string;
}

export function searchQuery(text: string): string | undefined {
  if (!/\b(cari(?:kan)?|search|googling|berita|terbaru|terkini|kurs)\b|\b(?:kamu\s+)?(?:tau|tahu)\s+(?:gak|nggak|ga|ngga)\b|(?:harga|update|patch|versi|dolar|dollar|usd).*(?:sekarang|hari ini|rupiah|idr)/i.test(text)) return;
  if (/\b(cari perhatian|cari masalah)\b|(?:tau|tahu)\s+(?:gak|nggak|ga|ngga)[,?\s]*(?:aku|kamu|kita)\s+(?:sayang|kangen|cinta|capek)/i.test(text)) return;
  return text.replace(/@\d+/g, "").replace(/^(?:aiko[,\s]+)?(?:tolong\s+)?(?:cari(?:kan)?|search|googling|(?:kamu\s+)?(?:tau|tahu)\s+(?:gak|nggak|ga|ngga))\b[,:?\s]*/i, "")
    .trim().slice(0, 300);
}

function safeUrl(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return;
    // Unwrap only known search redirects; never fetch the destination.
    if (url.hostname.endsWith("duckduckgo.com") && url.searchParams.has("uddg")) return safeUrl(url.searchParams.get("uddg")!);
    if (url.hostname.endsWith("bing.com") && url.searchParams.has("url")) return safeUrl(url.searchParams.get("url")!);
    return url.href;
  } catch {return;}
}

export function parseSearch(body: string, xml = false): WebSource[] {
  const $ = load(body, {xmlMode: xml});
  const sources: WebSource[] = [];
  $(xml ? "item" : ".result").each((_index, element) => {
    const item = $(element);
    const href = xml ? item.find("link").text() : item.find(".result__a").attr("href");
    const url = href && safeUrl(href.startsWith("//") ? "https:" + href : href);
    const title = (xml ? item.find("title").text() : item.find(".result__a").text()).trim().slice(0, 160);
    const snippet = load(xml ? item.find("description").text() : item.find(".result__snippet").text()).text().trim().slice(0, 600);
    if (url && title && !sources.some(source => source.url === url)) sources.push({title, url, snippet,
      ...(xml && item.find("pubDate").text() ? {date: item.find("pubDate").text().slice(0, 80)} : {})});
  });
  return sources.slice(0, 4);
}

/**
 * Direct web search engine for Aika 3.0 Orchid & deep learning routines.
 * Bypasses conversational keyword filtering to search the internet whenever requested.
 */
export async function deepWebSearch(rawQuery: string, request: typeof fetch = fetch): Promise<WebLookup> {
  const query = rawQuery.replace(/@\d+/g, "").replace(/^(?:aika|tolong|coba|bantu)\s+/gi, "").trim().slice(0, 300);
  const base: WebLookup = { query, checkedAt: new Date().toISOString(), sources: [], status: "empty" };
  if (!query) return base;

  const signal = AbortSignal.timeout(12000);
  const get = async (url: string) => readResponse(await request(url, {
    signal, headers: { "User-Agent": "AikoBot/1.0", "Accept-Language": "id-ID,id;q=0.9,en;q=0.7" },
  }));

  try {
    let sources: WebSource[] = [];
    try {
      sources = parseSearch(await get("https://html.duckduckgo.com/html/?q=" + encodeURIComponent(query)));
    } catch {
      // Fallback below
    }
    if (!sources.length) {
      const endpoint = "https://www.bing.com/search";
      sources = parseSearch(await get(endpoint + "?format=rss&q=" + encodeURIComponent(query)), true);
    }
    return {
      ...base,
      sources,
      status: sources.length ? "ok" : "empty",
      note: "Hasil penelusuran deep search untuk pembelajaran real-time.",
    };
  } catch (err: any) {
    return { ...base, status: "failed", note: err?.message || "Pencarian internet gagal." };
  }
}

async function readResponse(response: Response): Promise<string> {
  if (!response.ok) throw new Error("Search HTTP " + response.status);
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Empty response");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const {value, done} = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 2 * 1024 * 1024) throw new Error("Search response too large");
      chunks.push(value);
    }
    return Buffer.concat(chunks).toString("utf8");
  } finally {await reader.cancel().catch(() => {});}
}

export async function lookupWeb(text: string, request: typeof fetch = fetch): Promise<WebLookup | undefined> {
  if (process.env.WEB_SEARCH_ENABLED === "false") return;
  const query = searchQuery(text);
  if (query === undefined) return;
  const base: WebLookup = {query, checkedAt: new Date().toISOString(), sources: [], status: "empty"};
  if (!query) return {...base, note: "Tanyakan topik apa yang ingin dicari."};
  const signal = AbortSignal.timeout(12000);
  const get = async (url: string) => readResponse(await request(url, {
    signal, headers: {"User-Agent": "AikoBot/1.0", "Accept-Language": "id-ID,id;q=0.9,en;q=0.7"},
  }));
  try {
    if (/\b(?:dolar|dollar|usd)\b/i.test(query) && /\b(?:rupiah|idr)\b/i.test(query)) {
      const url = "https://api.frankfurter.dev/v2/rates?base=USD&quotes=IDR";
      const data = JSON.parse(await get(url));
      const rate = Array.isArray(data) && data.find((r: any) => r.base === "USD" && r.quote === "IDR");
      if (!rate || !Number.isFinite(rate.rate) || rate.rate <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(rate.date)) throw new Error("Invalid exchange rate");
      return {...base, status: "ok", sources: [{title: "Kurs USD ke IDR — Frankfurter", url, date: rate.date,
        snippet: `1 USD = ${rate.rate} IDR. Tanggal kurs: ${rate.date}. Kurs referensi harian, bukan harga real-time atau kurs jual/beli bank. Dollar diasumsikan dolar AS (USD).`} ]};
    }
    if (/\bminecraft\b/i.test(query) && /\bmods?\b/i.test(query) && !/\bbedrock|mcpe\b/i.test(query)) {
      const modQuery = query.replace(/\b(?:mods?|minecraft|bagus|terbaik|rekomendasi|yang|untuk|java|edition|dong)\b/gi, "").trim();
      const url = new URL("https://api.modrinth.com/v2/search");
      url.searchParams.set("query", modQuery);
      url.searchParams.set("facets", JSON.stringify([["project_type:mod"]]));
      url.searchParams.set("index", "downloads");
      url.searchParams.set("limit", "3");
      const data = JSON.parse(await get(url.href));
      const sources: WebSource[] = (Array.isArray(data.hits) ? data.hits : []).filter((h: any) =>
        typeof h.slug === "string" && /^[a-zA-Z0-9_-]+$/.test(h.slug) && typeof h.title === "string")
        .slice(0, 3).map((h: any) => ({title: h.title.slice(0, 160), url: "https://modrinth.com/mod/" + h.slug,
          snippet: String(h.description || "").slice(0, 500) + "; versi game: " + (Array.isArray(h.versions) ? h.versions.slice(-5).join(", ") : "cek halaman mod")}));
      if (sources.length) return {...base, sources, status: "ok", note: "Hasil Modrinth diurutkan berdasarkan unduhan, untuk Minecraft Java. Cek versi game dan loader; jangan mengklaim cocok untuk Bedrock atau dijamin aman."};
    }
    // HTML/RSS endpoints are best-effort and may block automated requests.
    let sources: WebSource[] = [];
    try { sources = parseSearch(await get("https://html.duckduckgo.com/html/?q=" + encodeURIComponent(query))); } catch { /* Try RSS below without bypassing TLS checks. */ }
    if (!sources.length) {
      const endpoint = /\bberita|news\b/i.test(query) ? "https://www.bing.com/news/search" : "https://www.bing.com/search";
      sources = parseSearch(await get(endpoint + "?format=rss&q=" + encodeURIComponent(query)), true);
    }
    return {...base, sources, status: sources.length ? "ok" : "empty",
      note: "Ringkasan hasil pencarian, halaman tujuan belum dibaca. Tanggal indeks bukan kepastian tanggal kejadian. Periksa kesesuaian topik sebelum menyimpulkan."};
  } catch {
    return {...base, status: "failed", note: "Pencarian online gagal. Jangan mengarang informasi terbaru."};
  }
}

export function sourceReply(reply: string, lookup: WebLookup): string {
  if (lookup.status !== "ok") return lookup.query
    ? "aku belum berhasil cek infonya online, coba lagi sebentar ya."
    : "mau aku cari info tentang apa?";
  // Keep retrieved evidence internal; send only the conversational summary.
  return reply.replace(/\[([^\]]+)\]\(https?:\/\/[^\s)]+\)/gi, "$1")
    .replace(/https?:\/\/[^\s<>]+/gi, "").trim();
}
