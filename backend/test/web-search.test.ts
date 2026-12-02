import { test } from "node:test";
import assert from "node:assert/strict";
import { lookupWeb, parseSearch, searchQuery, sourceReply } from "../src/ai/web-search";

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
