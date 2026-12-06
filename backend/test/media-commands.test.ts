import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import {normalizeMessageContent, WASocket} from "@whiskeysockets/baileys";
import {prepareMediaRequest, runMediaRequest, MediaCommandServices, MediaCommand} from "../src/bot/media-commands";
import {downloadSocialMedia, socialMediaLink, pinterestPreview} from "../src/bot/social-media";
import {setupRouter} from "../src/bot/router";
import {Database} from "../src/db/database";
import {getWibCalendarParts, setGroupQuotaEnabled} from "../src/bot/group-activity";

const signal = () => new AbortController().signal;
const bytes = Buffer.from("media");
function services(overrides: Partial<MediaCommandServices> = {}): MediaCommandServices {
  return {download: async () => bytes, convert: async () => Buffer.from("mp3"),
    normalize: async b => b, instagram: async () => [], social: async () => [], ...overrides};
}

test("platform URL validation rejects off-host URLs, credentials, playlists, and unsupported paths", () => {
  for (const cmd of ["yt", "ytm", "pin", "fb", "fbm"] as const) {
    for (const url of ["http://youtube.com/watch?v=BaW_jenozKc", "https://localhost/", "https://youtube.com.evil.test/watch?v=BaW_jenozKc", "https://user:pass@youtube.com/watch?v=BaW_jenozKc", "https://youtube.com:8443/watch?v=BaW_jenozKc"]) {
      assert.equal(socialMediaLink(cmd, url), undefined);
    }
  }
  assert.equal(socialMediaLink("yt", "https://www.youtube.com/playlist?list=123"), undefined);
  for (const url of ["https://youtu.be/BaW_jenozKc?si=abc", "https://www.youtube.com/shorts/BaW_jenozKc", "https://www.youtube.com/watch?v=BaW_jenozKc&list=123"]) {
    assert.equal(socialMediaLink("yt", url)?.href, "https://www.youtube.com/watch?v=BaW_jenozKc");
  }
  for (const url of ["https://www.facebook.com/watch/?v=123", "https://www.facebook.com/share/v/abc/", "https://www.facebook.com/reel/123", "https://fb.watch/abc123/"]) assert.ok(socialMediaLink("fb", url));
  for (const url of ["https://pin.it/abc123", "https://id.pinterest.com/pin/123456/"]) assert.ok(socialMediaLink("pin", url));
  assert.equal(socialMediaLink("pin", "https://pin.it.evil.test/abc123"), undefined);
  assert.throws(() => prepareMediaRequest("igm", ["https://example.com/reel/123"], {}));
});

test("MP3 accepts quoted video and video documents; rvo unwraps media without forwarding viewOnce", async () => {
  for (const source of [{videoMessage:{mimetype:"video/mp4"}}, {documentMessage:{mimetype:"video/webm",fileName:"clip.webm"}}]) {
    const output: any[] = [];
    await runMediaRequest(prepareMediaRequest("mp3", [], {}, source), services(), async c => {output.push(c);}, signal());
    assert.equal(output[0].mimetype, "audio/mpeg");
    assert.equal(output[0].ptt, false);
  }
  assert.throws(() => prepareMediaRequest("mp3", [], {}, {documentMessage:{mimetype:"text/plain"}}));
  for (const [kind, payload] of Object.entries({image:{mimetype:"image/jpeg",viewOnce:true,mediaKey:Buffer.from("key")}, video:{mimetype:"video/mp4",viewOnce:true,mediaKey:Buffer.from("key")}, audio:{mimetype:"audio/ogg; codecs=opus",ptt:true,viewOnce:true,mediaKey:Buffer.from("key")}})) {
    const quoted = normalizeMessageContent({viewOnceMessageV2:{message:{[kind+"Message"]:payload}}});
    const output: any[] = [];
    await runMediaRequest(prepareMediaRequest("rvo", [], {}, quoted), services(), async c => {output.push(c);}, signal());
    assert.deepEqual(output[0][kind], bytes);
    assert.equal(output[0].viewOnce, undefined);
    if (kind === "audio") assert.equal(output[0].ptt, true);
  }
});

test("IG audio converts only carousel videos; new downloads choose MP3/image/video and document limits", async () => {
  const outputs: any[] = [];
  const send = async (c: any) => {outputs.push(c);};
  let conversions = 0;
  const api = services({instagram:async () => [
    {kind:"image",buffer:bytes,mimetype:"image/jpeg",fileName:"1.jpg"},
    {kind:"video",buffer:bytes,mimetype:"video/mp4",fileName:"2.mp4"},
    {kind:"video",buffer:bytes,mimetype:"video/mp4",fileName:"3.mp4"}],
    convert:async () => {conversions++; return bytes;},
  });
  await runMediaRequest(prepareMediaRequest("igm", ["https://www.instagram.com/reel/abc/"], {}), api, send, signal());
  assert.equal(conversions, 2);
  assert.equal(outputs.length, 2);
  await assert.rejects(runMediaRequest(prepareMediaRequest("igm", ["https://www.instagram.com/p/abc/"], {}), services(), send, signal()), /tidak memiliki video/);
  for (const cmd of ["yt", "ytm", "pin", "fb", "fbm"] as const) {
    const url = cmd.startsWith("yt") ? "https://youtu.be/BaW_jenozKc" : cmd === "pin" ? "https://pin.it/abc" : "https://fb.watch/abc/";
    await runMediaRequest(prepareMediaRequest(cmd, [url], {}), services({social:async () => [{kind:cmd === "pin" ? "image" : "video",buffer:bytes,fileName:"media.mp4"}]}), send, signal());
    assert.ok(outputs.at(-1)[cmd === "pin" ? "image" : cmd.endsWith("m") ? "audio" : "video"]);
  }
  await runMediaRequest(prepareMediaRequest("mp3", [], {videoMessage:{}}), services({convert:async () => Buffer.alloc(17*1024*1024)}), send, signal());
  assert.ok(outputs.at(-1).document);
  await runMediaRequest(prepareMediaRequest("yt", ["https://youtu.be/BaW_jenozKc"], {}), services({social:async () => [{kind:"video",buffer:bytes,fileName:"YT.mp4"}], normalize:async () => Buffer.alloc(49*1024*1024)}), send, signal());
  assert.ok(outputs.at(-1).document);
});

test("yt-dlp uses bounded subprocess arguments, validates output location, and removes temporary files", async () => {
  let directory = "";
  const execute = async (_binary: any, args: string[], options: any) => {
    assert.equal(options.signal.aborted, false);
    assert.ok(["2","1024"].includes(args[args.indexOf("--max-filesize")+1]));
    assert.ok(args.includes("--no-playlist"));
    assert.ok(args.includes("--format"));
    directory = args[args.indexOf("--paths")+1];
    const file = path.join(directory,"media.m4a");
    await fs.writeFile(file, bytes);
    return {stdout:file+"\n",stderr:""};
  };
  const output = await downloadSocialMedia(new URL("https://youtu.be/BaW_jenozKc"), "ytm", {signal:signal(),maxBytes:1024}, execute as any);
  assert.equal(output[0].kind,"audio");
  await assert.rejects(fs.stat(directory), {code:"ENOENT"});
  await assert.rejects(downloadSocialMedia(new URL("https://youtu.be/BaW_jenozKc"), "yt", {signal:signal(),maxBytes:1024}, (async () => ({stdout:path.resolve("outside.mp4"),stderr:""})) as any), /Lokasi/);
  await assert.rejects(downloadSocialMedia(new URL("https://youtu.be/BaW_jenozKc"), "yt", {signal:signal(),maxBytes:2}, execute as any), /melebihi/);
});

test("Pinterest image fallback fetches only allowed hosts and never returns a video thumbnail as an image", async t => {
  assert.equal(pinterestPreview('<meta property="og:image" content="https://evil.test/image.jpg">').image, undefined);
  assert.equal(pinterestPreview('<meta property="og:video" content="video">').video,true);
  const video = pinterestPreview('<script data-test-id="video-snippet" type="application/ld+json">{"@type":"VideoObject","contentUrl":"https://v1.pinimg.com/videos/test.mp4"}</script>');
  assert.equal(video.videoUrl?.hostname,"v1.pinimg.com");
  assert.equal(video.video,true);
  const jpeg = await sharp({create:{width:4,height:4,channels:3,background:"red"}}).jpeg().toBuffer();
  const requested: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: any) => {
    requested.push(String(url));
    return new Response(String(url).includes("pinimg.com") ? jpeg : '<meta property="og:image" content="https://i.pinimg.com/originals/test.jpg">');
  });
  const fail = (async () => {throw new Error("no video");}) as any;
  const result = await downloadSocialMedia(new URL("https://www.pinterest.com/pin/123/"), "pin", {signal:signal(),maxBytes:4096}, fail);
  assert.equal(result[0].kind,"image");
  assert.equal(requested.length,2);
  t.mock.method(globalThis, "fetch", async (url:any) => new Response(String(url).includes("pinimg.com") ? Buffer.from("mp4") : '<script data-test-id="video-snippet" type="application/ld+json">{"@type":"VideoObject","contentUrl":"https://v1.pinimg.com/videos/test.mp4"}</script>'));
  const clip = await downloadSocialMedia(new URL("https://www.pinterest.com/pin/123/"), "pin", {signal:signal(),maxBytes:4096}, fail);
  assert.equal(clip[0].kind,"video");
  assert.equal(clip[0].buffer.toString(),"mp4");
  t.mock.method(globalThis, "fetch", async () => new Response(null,{status:302,headers:{location:"http://127.0.0.1/"}}));
  await assert.rejects(downloadSocialMedia(new URL("https://pin.it/abc"), "pin", {signal:signal(),maxBytes:4096}, fail), /Tujuan/);
});

function routerHarness(api: Partial<MediaCommandServices>, group = false) {
  const db = new Database(":memory:");
  if (group) {db.updateGroupSettings("test@g.us",{name:"test"});setGroupQuotaEnabled(db,"test@g.us",true);}
  let handler: (packet:any)=>Promise<void> = async () => {};
  const sent: any[] = [];
  const sock = {user:{id:"6281111111111@s.whatsapp.net"}, ev:{on:(_:string,cb:any)=>{handler=cb;}},
    groupMetadata:async()=>({participants:[{id:"6289999999999@s.whatsapp.net"}]}),
    sendMessage:async(_:string,c:any)=>{sent.push(c);}} as unknown as WASocket;
  setupRouter(sock,db,undefined,undefined,undefined,undefined,undefined,undefined,undefined,undefined,undefined,api);
  const send = (message:any, id=String(Math.random())) => handler({type:"notify", messages:[{key:{id,remoteJid:group?"test@g.us":"6289999999999@s.whatsapp.net",participant:group?"6289999999999@s.whatsapp.net":undefined},message}]});
  return {db,sent,send};
}

test("router handles quoted view-once and video document captions, and cancel interrupts a new download", async () => {
  let started!: ()=>void;
  const ready = new Promise<void>(resolve => {started=resolve;});
  const h = routerHarness(services({social:async (_url,_cmd,{signal})=>{
    started();return new Promise((_,reject)=>signal.addEventListener("abort",()=>reject(signal.reason),{once:true}));
  }}));
  try {
    await h.send({extendedTextMessage:{text:".rvo",contextInfo:{quotedMessage:{viewOnceMessageV2:{message:{videoMessage:{viewOnce:true,mediaKey:Buffer.from("key")}}}}}}});
    assert.ok(h.sent.some(c=>Buffer.isBuffer(c.video) && !c.viewOnce));
    await h.send({documentMessage:{caption:".mp3",mimetype:"video/mp4",fileName:"clip.mp4"}});
    assert.ok(h.sent.some(c=>c.mimetype === "audio/mpeg"));
    const pending = h.send({conversation:".yt https://youtu.be/BaW_jenozKc"});
    await ready;
    await h.send({conversation:".cancel"});
    await pending;
    assert.ok(h.sent.some(c=>/dibatalkan/i.test(c.text || "")));
    assert.ok(!h.sent.some(c=>/belum berhasil/i.test(c.text || "")));
    await h.send({conversation:".cancel"});
    assert.match(h.sent.at(-1).text,/Tidak ada proses/i);
  } finally {h.db.close();}
});

test("new commands enforce member quota before downloading", async () => {
  let calls = 0;
  const h = routerHarness(services({social:async ()=>{calls++;return [];}}),true);
  try {
    await h.send({conversation:".fb https://fb.watch/abc/"});
    assert.equal(calls,0);
    assert.ok(h.sent.some(c=>/kuota|Rank/i.test(c.text || "")));
  } finally {h.db.close();}
});

test("new media commands refund failed requests and charge once when part of a carousel was delivered", async () => {
  let conversions = 0;
  let partial = false;
  const h = routerHarness(services({instagram:async () => [1,2].map(n=>({kind:"video" as const,buffer:bytes,mimetype:"video/mp4",fileName:n+".mp4"})),
    convert:async () => {conversions++;if (!partial || conversions === 2) throw new Error("conversion failed");return bytes;}}),true);
  const now = Date.now();
  const wib = getWibCalendarParts(now);
  const groupId = "test@g.us", userId = "6289999999999@s.whatsapp.net";
  h.db.upsertGroupMemberActivity({groupId,userId,displayName:"Tester",isAdmin:false,totalPoints:100,
    weeklyPoints:100,monthlyPoints:100,totalMessages:50,weeklyMessages:50,monthlyMessages:50,
    currentStreak:1,bestStreak:1,lastActiveDate:wib.dateKey,lastPointAt:now,motwWins:0,motmWins:0,weekKey:wib.weekKey,monthKey:wib.monthKey});
  try {
    await h.send({conversation:".igm https://www.instagram.com/reel/abc/"});
    assert.equal(h.db.getGroupDailyQuotaUsage(groupId,userId,wib.dateKey).mediaUsed,0);
    partial=true;conversions=0;
    await h.send({conversation:".igm https://www.instagram.com/reel/abc/"});
    assert.equal(h.db.getGroupDailyQuotaUsage(groupId,userId,wib.dateKey).mediaUsed,1);
    assert.equal(h.sent.filter(c=>c.audio).length,1);
  } finally {h.db.close();}
});

test("rvo resolves a stripped quote from its original incoming message and reports missing keys accurately", async () => {
  const originalKey = Buffer.alloc(32,7);
  let calls = 0;
  const h = routerHarness(services({download:async (source,kind)=>{
    calls++;assert.equal(kind,"image");assert.deepEqual(source.mediaKey,Buffer.alloc(32,7));
    assert.equal(source.directPath,"/media/original");return bytes;
  }}));
  try {
    await h.send({ephemeralMessage:{message:{viewOnceMessageV2:{message:{imageMessage:{mediaKey:originalKey,directPath:"/media/original",viewOnce:true}}}}}},"original-view-once");
    originalKey.fill(0);
    await h.send({extendedTextMessage:{text:".rvo",contextInfo:{stanzaId:"original-view-once",quotedMessage:{imageMessage:{viewOnce:true}}}}});
    assert.equal(calls,1);
    assert.ok(h.sent.some(c=>Buffer.isBuffer(c.image) && c.viewOnce === undefined));
    await h.send({extendedTextMessage:{text:".rvo",contextInfo:{stanzaId:"never-seen",quotedMessage:{imageMessage:{viewOnce:true}}}}});
    assert.equal(calls,1);
    assert.match(h.sent.at(-1).text,/Kunci media tidak ada/);
  } finally {h.db.close();}
});
