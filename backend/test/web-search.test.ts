import { test } from "node:test";
import assert from "node:assert/strict";
import {
  extractStudySearchQuery,
  lookupWeb,
  parseSearch,
  searchQuery,
  searchStudyWeb,
  sourceReply,
} from "../src/ai/web-search";

test("search intent recognizes Indonesian requests and current facts, leaving casual chat alone", () => {
  assert.equal(searchQuery("cari mod minecraft bagus"), "mod minecraft bagus");
  assert.equal(searchQuery("carikan berita game terbaru"), "berita game terbaru");
  assert.equal(searchQuery("kamu tau gak minecraft update terbaru?"), "minecraft update terbaru?");
  assert.equal(searchQuery("kamu tau gak?"), "");
  assert.equal(searchQuery("kurs dollar rupiah hari ini"), "kurs dollar rupiah hari ini");
  for (const text of ["hai", "lagi apa sekarang?", "aku kangen", "kamu tau gak aku sayang kamu", "jangan cari masalah"]) {
    assert.equal(searchQuery(text), undefined);
  }
});

test("HTML and RSS source parsing unwraps real links and rejects unsafe URLs and duplicate results", () => {
  const html = `<div class="result"><a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fmod">Mod</a><div class="result__snippet">Mod info</div></div>
    <div class="result"><a class="result__a" href="javascript:alert(1)">unsafe</a></div>`;
  assert.deepEqual(parseSearch(html), [{title: "Mod", url: "https://example.com/mod", snippet: "Mod info"}]);
  const rss = `<rss><channel><item><title>News</title><link>https://example.com/news</link><description>&lt;b&gt;Info&lt;/b&gt;</description><pubDate>2026-10-17</pubDate></item>
    <item><title>Duplicate</title><link>https://example.com/news</link></item></channel></rss>`;
  assert.equal(parseSearch(rss, true).length, 1);
  assert.equal(parseSearch(rss, true)[0].snippet, "Info");
  assert.equal(parseSearch(rss, true)[0].date, "2026-10-17");
});

test("currency lookup validates dated reference rates; Minecraft uses Modrinth Java results", async () => {
  const currency = await lookupWeb("cari dollar ke rupiah", (async url => {
    assert.equal(String(url), "https://api.frankfurter.dev/v2/rates?base=USD&quotes=IDR");
    return Response.json([{date: "2026-10-16", base: "USD", quote: "IDR", rate: 17000}]);
  }) as typeof fetch);
  assert.equal(currency?.status, "ok");
  assert.match(currency!.sources[0].snippet, /1 USD = 17000 IDR/);
  assert.equal(currency!.sources[0].date, "2026-10-16");
  assert.match(currency!.sources[0].snippet, /bukan.*real-time/);
  const mods = await lookupWeb("cari mod minecraft bagus", (async url => {
    assert.equal(new URL(String(url)).hostname, "api.modrinth.com");
    return Response.json({hits: [{slug: "sodium", title: "Sodium", description: "Performance mod", versions: ["1.21"]}]});
  }) as typeof fetch);
  assert.equal(mods?.sources[0].url, "https://modrinth.com/mod/sodium");
  assert.match(mods!.note!, /Java/);
});

test("search falls back after blocked provider, failures stay honest, and model links cannot become sources", async () => {
  let calls = 0;
  const result = await lookupWeb("carikan berita terbaru", (async url => {
    calls++;
    if (String(url).includes("duckduckgo")) throw new Error("blocked");
    return new Response('<rss><channel><item><title>News</title><link>https://example.com/news</link><description>Latest report</description></item></channel></rss>');
  }) as typeof fetch);
  assert.equal(calls, 2);
  assert.equal(result?.status, "ok");
  const reply = sourceReply("ini beritanya https://invented.example/fake", result!);
  assert.equal(reply, "ini beritanya");
  assert.ok(!reply.includes("Sumber:"));
  assert.ok(!reply.includes("invented.example"));
  const failure = await lookupWeb("cari berita", (async () => {throw new Error("offline");}) as typeof fetch);
  assert.equal(failure?.status, "failed");
  assert.match(sourceReply("aku tahu berita terbaru", failure!), /belum berhasil/);
  assert.ok(!sourceReply("aku tahu berita terbaru", failure!).includes("aku tahu"));
  let requested = false;
  assert.equal(await lookupWeb("hai", (async () => {requested = true;}) as unknown as typeof fetch), undefined);
  assert.equal(requested, false);
});

test("extractStudySearchQuery cleans homework stems and skips trivial acks or pure math", () => {
  assert.equal(
    extractStudySearchQuery("1. Proses perubahan wujud benda dari padat menjadi gas disebut...\nA. Mencair\nB. Menyublim\nC. Mengembun"),
    "Proses perubahan wujud benda dari padat menjadi gas disebut...",
  );
  assert.equal(
    extractStudySearchQuery("Aiko tolong jawab soal: Siapa penemu hukum gravitasi universal?"),
    "Siapa penemu hukum gravitasi universal?",
  );
  assert.equal(extractStudySearchQuery("makasih"), "");
  assert.equal(extractStudySearchQuery("2 + 2 * 5 ="), "");
});

test("searchStudyWeb uses Serper Google API when configured and falls back cleanly to DDG, Bing, and Wikipedia", async () => {
  const prevSerper = process.env.SERPER_API_KEY;
  const prevGoogleKey = process.env.GOOGLE_SEARCH_API_KEY;
  const prevGoogleCx = process.env.GOOGLE_SEARCH_CX;
  const prevEnabled = process.env.WEB_SEARCH_ENABLED;

  try {
    // 1. Direct Google via Serper API
    process.env.SERPER_API_KEY = "test-serper-key";
    delete process.env.GOOGLE_SEARCH_API_KEY;
    delete process.env.GOOGLE_SEARCH_CX;
    delete process.env.WEB_SEARCH_ENABLED;

    const serperUrls: string[] = [];
    const serperRes = await searchStudyWeb("Siapa proklamator kemerdekaan Indonesia?", (async (url, init) => {
      serperUrls.push(String(url));
      if (String(url).includes("google.serper.dev")) {
        assert.equal((init?.headers as Record<string, string>)["X-API-KEY"], "test-serper-key");
        return Response.json({
          answerBox: {
            title: "Proklamator Kemerdekaan Indonesia",
            answer: "Ir. Soekarno dan Drs. Mohammad Hatta",
            link: "https://id.wikipedia.org/wiki/Proklamasi_Kemerdekaan_Indonesia",
          },
          organic: [
            {
              title: "Sejarah Proklamasi",
              link: "https://kemdikbud.go.id/proklamasi",
              snippet: "Dibacakan pada 17 Agustus 1945 oleh Soekarno-Hatta.",
            },
            {
              title: "Ringkasan Proklamasi",
              link: "https://edukasi.example.com/proklamasi",
              snippet: "Teks proklamasi ditandatangani Soekarno dan Hatta atas nama bangsa Indonesia.",
            },
          ],
        });
      }
      throw new Error("Unexpected fallback call: " + String(url));
    }) as typeof fetch);
    assert.equal(serperRes.status, "ok");
    assert.ok(serperUrls[0].includes("google.serper.dev"));
    assert.equal(serperRes.sources.length, 3);
    assert.match(serperRes.sources[0].snippet, /Soekarno/);

    // 2. Zero-config fallback: DDG blocked -> Bing RSS + Wikipedia API
    delete process.env.SERPER_API_KEY;
    const calledHosts: string[] = [];
    const fallbackRes = await searchStudyWeb("Hukum Newton kedua adalah", (async (url) => {
      const parsed = new URL(String(url));
      calledHosts.push(parsed.hostname);
      if (parsed.hostname.includes("duckduckgo")) {
        throw new Error("DDG blocked");
      }
      if (parsed.hostname.includes("bing.com")) {
        return new Response(
          `<rss><channel><item><title>Hukum Newton</title><link>https://fisika.example.com/newton</link><description>F = m x a</description></item></channel></rss>`,
        );
      }
      if (parsed.hostname === "id.wikipedia.org") {
        return Response.json({
          query: {
            search: [
              { title: "Hukum gerak Newton", snippet: "Percepatan sebanding dengan <span>gaya</span> netto." },
            ],
          },
        });
      }
      throw new Error("Unexpected host: " + parsed.hostname);
    }) as typeof fetch);
    assert.equal(fallbackRes.status, "ok");
    assert.ok(calledHosts.includes("html.duckduckgo.com"));
    assert.ok(calledHosts.includes("www.bing.com"));
    assert.ok(calledHosts.includes("id.wikipedia.org"));
    assert.equal(fallbackRes.sources.length, 2);
    assert.match(fallbackRes.sources[1].snippet, /Percepatan sebanding dengan gaya netto/);

    // 3. Respect WEB_SEARCH_ENABLED=false
    process.env.WEB_SEARCH_ENABLED = "false";
    let fetched = false;
    const disabledRes = await searchStudyWeb("Apa itu fotosintesis?", (async () => {
      fetched = true;
      return new Response("");
    }) as typeof fetch);
    assert.equal(disabledRes.status, "empty");
    assert.equal(fetched, false);
  } finally {
    if (prevSerper === undefined) delete process.env.SERPER_API_KEY;
    else process.env.SERPER_API_KEY = prevSerper;
    if (prevGoogleKey === undefined) delete process.env.GOOGLE_SEARCH_API_KEY;
    else process.env.GOOGLE_SEARCH_API_KEY = prevGoogleKey;
    if (prevGoogleCx === undefined) delete process.env.GOOGLE_SEARCH_CX;
    else process.env.GOOGLE_SEARCH_CX = prevGoogleCx;
    if (prevEnabled === undefined) delete process.env.WEB_SEARCH_ENABLED;
    else process.env.WEB_SEARCH_ENABLED = prevEnabled;
  }
});
