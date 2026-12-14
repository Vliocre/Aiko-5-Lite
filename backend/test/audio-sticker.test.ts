import { createHash } from "node:crypto";
import { addExifMetadata } from "../src/bot/sticker";
import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import ffmpeg from "@ffmpeg-installer/ffmpeg";
import sharp from "sharp";
import { generateWAMessageContent, normalizeMessageContent, proto, WASocket } from "@whiskeysockets/baileys";
import { Database } from "../src/db/database";
import { setupRouter } from "../src/bot/router";
import {
  AudioStickerPayload,
  AUDIO_STICKER_STATIC_MAX_SECONDS,
  AUDIO_STICKER_VIDEO_MAX_SECONDS,
  rememberSentAudioSticker,
  findSentAudioSticker,
  ExtendedMessage,
  buildAudioStickerProtoMessage,
  extractAudioStickerInfo,
  getAudioStickerWireProfile,
  installAudioStickerProtoSupport,
  observeIncomingAudioSticker,
  parseAudioStickerVideoClipArg,
  sendAudioSticker,
  transcodeToStickerOpus,
  videoToAudioStickerAssets,
} from "../src/bot/audio-sticker";

const execFileAsync = promisify(execFile);

async function makeSyntheticMp4(withAudio: boolean): Promise<Buffer> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "aiko-sa-test-"));
  const outPath = path.join(dir, "clip.mp4");
  const args = withAudio
    ? [
        "-nostdin",
        "-y",
        "-f",
        "lavfi",
        "-i",
        "color=c=hotpink:s=320x320:d=2:r=15",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=520:duration=2",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-shortest",
        outPath,
      ]
    : [
        "-nostdin",
        "-y",
        "-f",
        "lavfi",
        "-i",
        "color=c=navy:s=320x320:d=2:r=15",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-an",
        outPath,
      ];
  try {
    await execFileAsync(process.env.FFMPEG_PATH || ffmpeg.path, args, {
      timeout: 25_000,
      windowsHide: true,
    });
    return await fs.readFile(outPath);
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

async function makeSyntheticOggOpus(): Promise<Buffer> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "aiko-sa-ogg-"));
  const outPath = path.join(dir, "voice.ogg");
  try {
    await execFileAsync(
      process.env.FFMPEG_PATH || ffmpeg.path,
      [
        "-nostdin",
        "-y",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440:duration=2",
        "-ac",
        "1",
        "-ar",
        "48000",
        "-c:a",
        "libopus",
        "-b:a",
        "32k",
        outPath,
      ],
      { timeout: 20_000, windowsHide: true },
    );
    return await fs.readFile(outPath);
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

test("installAudioStickerProtoSupport encodes & decodes WAProto field 134 (audioStickerMessage) and field 26 (StickerMessage.audioMessage)", () => {
  installAudioStickerProtoSupport();

  const waveform = new Uint8Array(64).fill(42);
  const wrapped = buildAudioStickerProtoMessage(
    {
      url: "https://mmg.whatsapp.net/sticker.enc",
      directPath: "/v/t62.15575-24/sticker.enc",
      mediaKey: new Uint8Array(32).fill(7),
      fileSha256: new Uint8Array(32).fill(8),
      fileEncSha256: new Uint8Array(32).fill(9),
      fileLength: 12345,
    },
    {
      url: "https://mmg.whatsapp.net/audio.enc",
      directPath: "/v/t62.7117-24/audio.enc",
      mediaKey: new Uint8Array(32).fill(3),
      fileSha256: new Uint8Array(32).fill(4),
      fileEncSha256: new Uint8Array(32).fill(5),
      fileLength: 6789,
    },
    {
      wrapped134: true,
      ptt: false,
      audioMimetype: "audio/ogg; codecs=opus",
      includeWaveform: true,
      learnedFromIncoming: false,
    },
    { isAnimated: true, seconds: 5, waveform, emojis: "😂" },
  );

  const wireBytes = proto.Message.encode(wrapped as proto.IMessage).finish();
  const decoded = proto.Message.decode(wireBytes) as ExtendedMessage;
  const normalized = normalizeMessageContent(decoded);
  assert.ok(normalized?.stickerMessage?.audioMessage, "Baileys 7.2.2 normalizeMessageContent must unwrap audioStickerMessage natively");
  const info = extractAudioStickerInfo(decoded);

  assert.ok(info, "Decoded protobuf must preserve audioStickerMessage (134) & audioMessage (26)");
  assert.equal(info.wrapped134, true);
  assert.equal(info.stickerMessage.url, "https://mmg.whatsapp.net/sticker.enc");
  assert.equal(info.stickerMessage.isAnimated, true);
  assert.equal(info.stickerMessage.emojis, "😂");
  assert.equal(info.audioMessage.url, "https://mmg.whatsapp.net/audio.enc");
  assert.equal(info.audioMessage.mimetype, "audio/ogg; codecs=opus");
  assert.equal(info.audioMessage.seconds, 5);
  assert.equal(info.audioMessage.ptt ?? false, false);
  assert.equal(info.audioMessage.waveform?.length, 64);
  assert.equal(info.stickerMessage.premium, 0);
  assert.equal(info.stickerMessage.isLottie, false);
  assert.equal(info.stickerMessage.isAvatar, false);
  assert.equal(info.stickerMessage.isAiSticker, false);
  assert.ok(Number(info.stickerMessage.stickerSentTs) > 0);

  // Also verify direct field 26 (without field 134 wrapper) round-trip
  const direct = buildAudioStickerProtoMessage(
    { url: "https://mmg.whatsapp.net/s2.enc" },
    { url: "https://mmg.whatsapp.net/a2.enc" },
    {
      wrapped134: false,
      ptt: true,
      audioMimetype: "audio/ogg; codecs=opus",
      includeWaveform: false,
      learnedFromIncoming: true,
    },
    { isAnimated: false, seconds: 3 },
  );
  const decodedDirect = proto.Message.decode(
    proto.Message.encode(direct as proto.IMessage).finish(),
  ) as ExtendedMessage;
  const directInfo = extractAudioStickerInfo(decodedDirect);
  assert.ok(directInfo);
  assert.equal(directInfo.wrapped134, false);
  assert.equal(directInfo.audioMessage.ptt, true);
  assert.equal(directInfo.audioMessage.seconds, 3);

  // Self-calibration persists observed native format to SQLite
  const db = new Database(":memory:");
  try {
    assert.equal(getAudioStickerWireProfile(db).wrapped134, true);
    observeIncomingAudioSticker(db, decodedDirect);
    const calibrated = getAudioStickerWireProfile(db);
    assert.equal(calibrated.wrapped134, false);
    assert.equal(calibrated.ptt, true);
    assert.equal(calibrated.learnedFromIncoming, true);
  } finally {
    db.close();
  }
});

test("videoToAudioStickerAssets produces valid 512x512 animated WebP + OGG Opus with waveform and rejects silent videos", async () => {
  const mp4WithSound = await makeSyntheticMp4(true);
  const assets = await videoToAudioStickerAssets(mp4WithSound, "Aiko", "Stiker Audio Aiko");

  assert.equal(assets.isAnimated, true);
  assert.equal(assets.webp.subarray(0, 4).toString("ascii"), "RIFF");
  assert.equal(assets.webp.subarray(8, 12).toString("ascii"), "WEBP");
  assert.ok(assets.webp.includes(Buffer.from("EXIF")), "WebP sticker must carry EXIF pack metadata");
  assert.ok(
    assets.webp.length <= 496_000,
    "Animated WebP must stay strictly under WhatsApp's 500KB sticker cap",
  );
  assert.ok(
    assets.audio.ogg.length <= 120_000,
    "Sticker OGG Opus audio must stay compact",
  );
  assert.ok(
    assets.pngThumbnail && assets.pngThumbnail.subarray(1, 4).toString("ascii") === "PNG",
    "Must include compact PNG thumbnail for instant chat/tray preview",
  );
  assert.equal(assets.audio.ogg.subarray(0, 4).toString("ascii"), "OggS");
  assert.ok(assets.audio.ogg.includes(Buffer.from("OpusHead")));
  assert.ok(assets.audio.seconds >= 1 && assets.audio.seconds <= 10);
  assert.equal(assets.audio.waveform.length, 64);
  assert.ok(Math.max(...assets.audio.waveform) > 20, "Waveform must reflect real audio energy");

  const silentMp4 = await makeSyntheticMp4(false);
  await assert.rejects(
    () => videoToAudioStickerAssets(silentMp4),
    /nggak ada suaranya/i,
  );
});

test(".sa command supports video extraction, 2-step VN + photo pairing", async () => {
  const db = new Database(":memory:");
  db.updateGroupSettings("test@g.us", { name: "Test" });

  const mp4WithSound = await makeSyntheticMp4(true);
  const oggClip = await makeSyntheticOggOpus();
  const pngImage = await sharp({
    create: { width: 256, height: 256, channels: 4, background: { r: 245, g: 140, b: 185, alpha: 1 } },
  })
    .png()
    .toBuffer();

  let handler: (packet: any) => Promise<void> = async () => {};
  const texts: string[] = [];
  const delivered: AudioStickerPayload[] = [];
  const spokenTexts: string[] = [];

  const socket = {
    user: { id: "6281111111111@s.whatsapp.net" },
    ev: { on: (_name: string, cb: typeof handler) => { handler = cb; } },
    groupMetadata: async () => ({
      participants: [
        { id: "6281111111111@s.whatsapp.net", admin: "admin" },
        { id: "admin@lid", jid: "6282222222222@s.whatsapp.net", admin: "admin" },
      ],
    }),
    sendMessage: async (_jid: string, content: any) => {
      if (content?.text) texts.push(content.text);
    },
  } as unknown as WASocket;

  setupRouter(
    socket,
    db,
    undefined,
    async () => { throw new Error("Commands must not invoke AI"); },
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    async (_jid, payload) => {
      delivered.push(payload);
      return "SENT_SA_ID";
    },
    async (_media, kind) => {
      if (kind === "video") return mp4WithSound;
      if (kind === "audio") return oggClip;
      return pngImage;
    },
  );

  try {
    // 1. Bare .sa -> usage instructions
    await handler({
      type: "notify",
      messages: [{
        key: { remoteJid: "test@g.us", participant: "admin@lid", id: "SA_HELP" },
        pushName: "Admin",
        message: { conversation: ".sa" },
      }],
    });
    assert.match(texts.at(-1)!, /Cara bikin stiker audio/i);
    assert.equal(delivered.length, 0);

    // 2. Flow 1: Video reply with .sa -> animated audio sticker
    await handler({
      type: "notify",
      messages: [{
        key: { remoteJid: "test@g.us", participant: "admin@lid", id: "SA_VID" },
        pushName: "Admin",
        message: {
          extendedTextMessage: {
            text: ".sa",
            contextInfo: {
              stanzaId: "VID_1",
              participant: "admin@lid",
              quotedMessage: { videoMessage: { seconds: 2, mimetype: "video/mp4" } },
            },
          },
        },
      }],
    });
    assert.equal(delivered.length, 1);
    assert.equal(delivered[0].isAnimated, true);
    assert.equal(delivered[0].audio.ogg.subarray(0, 4).toString("ascii"), "OggS");

    // 4. Flow 3: 2-step VN `.sa` -> Photo `.sa`
    await handler({
      type: "notify",
      messages: [{
        key: { remoteJid: "test@g.us", participant: "admin@lid", id: "SA_VN_1" },
        pushName: "Admin",
        message: {
          extendedTextMessage: {
            text: ".sa",
            contextInfo: {
              stanzaId: "VN_1",
              participant: "admin@lid",
              quotedMessage: { audioMessage: { mimetype: "audio/ogg; codecs=opus", ptt: true, seconds: 2 } },
            },
          },
        },
      }],
    });
    assert.match(texts.at(-1)!, /Audio tersimpan/i);
    assert.equal(delivered.length, 1);

    await handler({
      type: "notify",
      messages: [{
        key: { remoteJid: "test@g.us", participant: "admin@lid", id: "SA_VN_2" },
        pushName: "Admin",
        message: {
          extendedTextMessage: {
            text: ".sa",
            contextInfo: {
              stanzaId: "IMG_2",
              participant: "admin@lid",
              quotedMessage: { imageMessage: { mimetype: "image/png" } },
            },
          },
        },
      }],
    });
    assert.equal(delivered.length, 2);
    assert.equal(delivered[1].audio.ogg.subarray(0, 4).toString("ascii"), "OggS");

    // 5. transcodeToStickerOpus enforces maxSeconds cleanly
    const normalized = await transcodeToStickerOpus(oggClip, 10, "ogg");
    assert.ok(normalized.seconds >= 1 && normalized.seconds <= 10);
  } finally {
    db.close();
  }
});

function assertValidRfc7845OggOpus(ogg: Buffer): void {
  assert.equal(ogg.subarray(0, 4).toString("ascii"), "OggS");
  const headIdx = ogg.indexOf(Buffer.from("OpusHead"));
  assert.ok(headIdx >= 0, "Missing OpusHead header");
  assert.equal(ogg[headIdx + 9], 1, "Sticker audio must be mono (1 channel)");
  assert.equal(ogg.readUInt32LE(headIdx + 12), 48000, "Sticker audio must be 48kHz");
  assert.ok(!ogg.includes(Buffer.from("MAJOR_BRAND")), "MP4 container metadata must be stripped");

  let pos = 0;
  let prevGranule = 0;
  let audioPages = 0;
  let sawEos = false;
  while (pos < ogg.length - 27) {
    if (ogg.toString("ascii", pos, pos + 4) !== "OggS") {
      pos++;
      continue;
    }
    const hdrType = ogg[pos + 5];
    const granule = ogg.readUInt32LE(pos + 6) + ogg.readInt32LE(pos + 10) * 4294967296;
    const seq = ogg.readUInt32LE(pos + 18);
    const nSegs = ogg[pos + 26];
    let bodyLen = 0;
    const segs: number[] = [];
    for (let s = 0; s < nSegs; s++) {
      const v = ogg[pos + 27 + s];
      segs.push(v);
      bodyLen += v;
    }
    const payloadStart = pos + 27 + nSegs;
    if (seq >= 2) {
      audioPages++;
      let sampleSum = 0;
      let lastPktSamples = 0;
      let off = payloadStart;
      let inPkt = false;
      for (const s of segs) {
        if (!inPkt) {
          const toc = ogg[off];
          const cfg = toc >> 3;
          const c = toc & 3;
          let frameSamples = 960;
          if (cfg <= 11) frameSamples = [480, 960, 1920, 2880][cfg % 4];
          else if (cfg <= 15) frameSamples = [480, 960][cfg % 2];
          else frameSamples = [120, 240, 480, 960][cfg % 4];
          const framesPerPkt = c === 0 ? 1 : c === 1 || c === 2 ? 2 : ogg[off + 1] & 0x3f;
          lastPktSamples = frameSamples * framesPerPkt;
          sampleSum += lastPktSamples;
          inPkt = true;
        }
        off += s;
        if (s < 255) inPkt = false;
      }
      const isEos = (hdrType & 4) !== 0;
      const deltaG = granule - prevGranule;
      if (!isEos) {
        assert.equal(
          deltaG,
          sampleSum,
          `RFC 7845 non-EOS page ${seq} granule delta (${deltaG}) must equal packet sample sum (${sampleSum})`,
        );
      } else {
        sawEos = true;
        assert.ok(
          deltaG > 0 && deltaG <= sampleSum && sampleSum - deltaG < lastPktSamples,
          `RFC 7845 EOS page ${seq} end-trim invalid: deltaG=${deltaG}, sampleSum=${sampleSum}, lastPkt=${lastPktSamples}`,
        );
      }
      prevGranule = granule;
    }
    pos = payloadStart + bodyLen;
  }
  assert.ok(audioPages >= 1, "Must contain at least one Opus audio page");
  assert.ok(sawEos, "Must end with an Ogg EOS page");
}

test("transcodeToStickerOpus emits strictly RFC 7845 compliant OGG Opus granules even for drifted-PTS MP4 audio", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "aiko-sa-drift-"));
  const mp4Path = path.join(dir, "drifted.mp4");
  try {
    // Introduce container PTS offset + jitter similar to HE-AAC mobile clips
    await execFileAsync(
      process.env.FFMPEG_PATH || ffmpeg.path,
      [
        "-nostdin",
        "-y",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440:duration=3.2",
        "-af",
        "asetpts=PTS+1.5/TB-if(gt(N\\,2)\\,1\\,0)",
        "-ar",
        "44100",
        "-ac",
        "2",
        "-c:a",
        "aac",
        mp4Path,
      ],
      { timeout: 25_000, windowsHide: true },
    );
    const driftedMp4 = await fs.readFile(mp4Path);
    const prepared = await transcodeToStickerOpus(driftedMp4, 5, "mp4");
    assertValidRfc7845OggOpus(prepared.ogg);
    assert.ok(prepared.seconds >= 3 && prepared.seconds <= 5);
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

test("sendAudioSticker waits for encrypted media temp files to flush before uploading", async t => {
  const savedDb = new Database(":memory:");
  t.after(() => savedDb.close());
  const mp4WithSound = await makeSyntheticMp4(true);
  const payload = await videoToAudioStickerAssets(mp4WithSound, "Aiko", "Stiker Audio Aiko");
  assertValidRfc7845OggOpus(payload.audio.ogg);

  payload.watermark = { packName: "Gia", author: "" };
  const taggedWebp = addExifMetadata(payload.webp, "Gia", "", createHash("sha256").update(payload.audio.ogg).digest("hex"));
  const expectedStickerEnc = (Math.floor(taggedWebp.length / 16) + 1) * 16 + 10;
  const expectedAudioEnc = (Math.floor(payload.audio.ogg.length / 16) + 1) * 16 + 10;
  const uploadedSizes: Record<string, number> = {};
  let relayedMessage: ExtendedMessage | null = null;

  const mockSock = {
    user: { id: "6281111111111@s.whatsapp.net" },
    waUploadToServer: async (filePath: string, opts: { mediaType: string }) => {
      const st = await fs.stat(filePath);
      uploadedSizes[opts.mediaType] = st.size;
      return {
        mediaUrl: `https://mmg.whatsapp.net/v/t62.12345-24/${opts.mediaType}`,
        directPath: `/v/t62.12345-24/${opts.mediaType}`,
      };
    },
    relayMessage: async (_jid: string, msg: proto.IMessage) => {
      relayedMessage = msg as ExtendedMessage;
    },
  } as unknown as WASocket;

  const msgId = await sendAudioSticker(mockSock, "6282222222222@s.whatsapp.net", payload, { db: savedDb });
  const cachedSticker = findSentAudioSticker(savedDb, "6282222222222@s.whatsapp.net", msgId);
  assert.ok(cachedSticker?.audioMessage?.mediaKey?.length);
  assert.equal(findSentAudioSticker(savedDb, "other@g.us", msgId), undefined);
  assert.ok(msgId.length > 0);
  assert.equal(uploadedSizes.sticker, expectedStickerEnc);
  assert.equal(uploadedSizes.audio, expectedAudioEnc);
  const decodedInfo = extractAudioStickerInfo(
    proto.Message.decode(proto.Message.encode(relayedMessage as proto.IMessage).finish()) as ExtendedMessage,
  );
  assert.ok(decodedInfo);
  assert.equal(decodedInfo.wrapped134, true);
  assert.equal(Number(decodedInfo.audioMessage.fileLength), payload.audio.ogg.length);
  const originalHash = Buffer.from(decodedInfo.stickerMessage.fileSha256!);
  assert.deepEqual(originalHash, createHash("sha256").update(taggedWebp).digest());
  assert.ok(taggedWebp.includes(Buffer.from('"sticker-pack-name":"Gia"')));
  assert.ok(!taggedWebp.includes(Buffer.from("aiko-audio-sha256")));
  assert.ok(taggedWebp.includes(Buffer.from(".audio.")));

  await sendAudioSticker(mockSock, "6282222222222@s.whatsapp.net", payload);
  const repeated = extractAudioStickerInfo(relayedMessage!);
  assert.deepEqual(Buffer.from(repeated!.stickerMessage.fileSha256!), originalHash);

  const differentAudio = await transcodeToStickerOpus(payload.audio.ogg, 1, "ogg");
  await sendAudioSticker(mockSock, "6282222222222@s.whatsapp.net", { ...payload, audio: differentAudio });
  const variant = extractAudioStickerInfo(relayedMessage!);
  assert.notDeepEqual(Buffer.from(variant!.stickerMessage.fileSha256!), originalHash);

});

test("sendAudioSticker uses Baileys 7.2.2 native { sticker, sound } API and generates valid audioStickerMessage", async (t) => {
  const savedDb = new Database(":memory:");
  t.after(() => savedDb.close());
  const mp4WithSound = await makeSyntheticMp4(true);
  const payload = await videoToAudioStickerAssets(mp4WithSound, "Aiko", "Stiker Audio Aiko");
  payload.watermark = { packName: "Native7", author: "Aiko" };

  let sentContent: any = null;
  let sentOptions: any = null;
  let generatedContent: proto.IMessage | null = null;
  const uploadCalls: string[] = [];

  const nativeSock = {
    user: { id: "6281111111111@s.whatsapp.net" },
    sendMessage: async (jid: string, content: any, options?: any) => {
      sentContent = content;
      sentOptions = options;
      generatedContent = await generateWAMessageContent(content, {
        jid,
        userJid: "6281111111111@s.whatsapp.net",
        upload: async (_filePath: string, opts: { mediaType: string }) => {
          uploadCalls.push(opts.mediaType);
          return {
            mediaUrl: `https://mmg.whatsapp.net/v/t62.12345-24/${opts.mediaType}`,
            directPath: `/v/t62.12345-24/${opts.mediaType}`,
          };
        },
      } as any);
      return {
        key: { remoteJid: jid, id: "NATIVE_722_ID", fromMe: true },
        message: generatedContent,
      };
    },
  } as unknown as WASocket;

  const quotedMsg = {
    key: { remoteJid: "6282222222222@s.whatsapp.net", id: "Q1" },
    message: { conversation: ".sa" },
  } as any;

  const msgId = await sendAudioSticker(nativeSock, "6282222222222@s.whatsapp.net", payload, {
    db: savedDb,
    quoted: quotedMsg,
  });

  assert.equal(msgId, "NATIVE_722_ID");
  assert.ok(Buffer.isBuffer(sentContent?.sticker));
  assert.ok(Buffer.isBuffer(sentContent?.sound));
  assert.equal(sentContent.isAnimated, true);
  assert.equal(sentContent.width, 512);
  assert.equal(sentContent.height, 512);
  assert.equal(sentOptions?.quoted?.key?.id, "Q1");
  assert.deepEqual([...uploadCalls].sort(), ["audio", "sticker"]);

  const decodedInfo = extractAudioStickerInfo(
    proto.Message.decode(proto.Message.encode(generatedContent!).finish()),
  );
  assert.ok(decodedInfo);
  assert.equal(decodedInfo.wrapped134, true);
  assert.equal(decodedInfo.stickerMessage.isAnimated, true);
  assert.equal(decodedInfo.audioMessage.mimetype, "audio/ogg; codecs=opus");
  assert.ok((decodedInfo.audioMessage.seconds || 0) >= 1);

  const cached = findSentAudioSticker(savedDb, "6282222222222@s.whatsapp.net", msgId);
  assert.ok(cached?.audioMessage?.mediaKey?.length);
});

test("parseAudioStickerVideoClipArg and videoToAudioStickerAssets support smooth 8-10s clips, custom trim ranges, and non-square transparency", async () => {
  assert.equal(parseAudioStickerVideoClipArg(""), null);
  assert.equal(parseAudioStickerVideoClipArg("halah nyocot"), null);
  assert.deepEqual(parseAudioStickerVideoClipArg("10"), { startSeconds: 0, maxSeconds: 10 });
  assert.deepEqual(parseAudioStickerVideoClipArg("5s"), { startSeconds: 0, maxSeconds: 5 });
  assert.deepEqual(parseAudioStickerVideoClipArg("25"), { startSeconds: 0, maxSeconds: 25 });
  assert.deepEqual(parseAudioStickerVideoClipArg("45"), { startSeconds: 0, maxSeconds: 30 });
  assert.deepEqual(parseAudioStickerVideoClipArg("4-12"), { startSeconds: 4, maxSeconds: 8 });
  assert.deepEqual(parseAudioStickerVideoClipArg("0:05-0:20"), { startSeconds: 5, maxSeconds: 15 });
  assert.deepEqual(parseAudioStickerVideoClipArg("0:05-0:45"), { startSeconds: 5, maxSeconds: 30 });
  assert.equal(parseAudioStickerVideoClipArg("12-4"), null);
  assert.deepEqual(parseAudioStickerVideoClipArg("max"), { maxQuality: true });
  assert.deepEqual(parseAudioStickerVideoClipArg("MAX 5"), { startSeconds: 0, maxSeconds: 5, maxQuality: true });
  assert.deepEqual(parseAudioStickerVideoClipArg("5 max"), { startSeconds: 0, maxSeconds: 5, maxQuality: true });
  assert.deepEqual(parseAudioStickerVideoClipArg("max 3-10"), { startSeconds: 3, maxSeconds: 7, maxQuality: true });
  assert.deepEqual(parseAudioStickerVideoClipArg("0:05-0:15 ori"), { startSeconds: 5, maxSeconds: 10, maxQuality: true });

  // Create a 9s 30fps 16:9 synthetic video to verify 8-10s duration, smooth >=18fps, and alpha transparency
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "aiko-sa-smooth-"));
  const mp4Path = path.join(dir, "wide9s.mp4");
  try {
    await execFileAsync(
      process.env.FFMPEG_PATH || ffmpeg.path,
      [
        "-nostdin",
        "-y",
        "-f",
        "lavfi",
        "-i",
        "testsrc=size=320x180:rate=30:duration=9",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=480:duration=9",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-shortest",
        mp4Path,
      ],
      { timeout: 30_000, windowsHide: true },
    );
    const wideMp4 = await fs.readFile(mp4Path);

    // Default .sa keeps full 9s duration smooth (15-24fps) & crisp (<1 MB) with transparent 16:9 letterbox
    const defaultAssets = await videoToAudioStickerAssets(wideMp4, "Aiko", "Stiker Audio Aiko");
    assert.ok(defaultAssets.webp.length <= 980_000, `Expected <=980KB, got ${defaultAssets.webp.length}`);
    assert.ok(defaultAssets.audio.seconds >= 8 && defaultAssets.audio.seconds <= 10, `Expected ~9s default, got ${defaultAssets.audio.seconds}s`);
    assertValidRfc7845OggOpus(defaultAssets.audio.ogg);

    // Verify 512x512 square canvas, smooth >=15fps (>=130 frames for 9s), & transparent letterbox top pixel on 16:9 video
    const meta = await sharp(defaultAssets.webp, { animated: true }).metadata();
    assert.equal(meta.width, 512, "Sticker canvas must remain 512x512");
    assert.equal(meta.pageHeight, 512, "Sticker canvas must remain strictly 1:1 square");
    assert.ok((meta.pages || 0) >= 130, `Expected smooth >=15fps (>=130 frames for 9s), got ${meta.pages}`);
    const topPixel = await sharp(defaultAssets.webp, { animated: false, page: 0 })
      .extract({ left: 0, top: 0, width: 1, height: 1 })
      .ensureAlpha()
      .raw()
      .toBuffer();
    assert.equal(topPixel[3], 0, "16:9 letterbox padding must remain transparent");

    // Explicit shorter clip `.sa 5` trims cleanly to 5s under 1 MB
    const shortAssets = await videoToAudioStickerAssets(wideMp4, "Aiko", "Stiker Audio Aiko", {
      maxSeconds: 5,
    });
    assert.ok(shortAssets.webp.length <= 980_000, `Expected <=980KB, got ${shortAssets.webp.length}`);
    assert.ok(shortAssets.audio.seconds >= 4 && shortAssets.audio.seconds <= 6);
    assertValidRfc7845OggOpus(shortAssets.audio.ogg);

    // Verify custom range trim `.sa 3-7` (4s clip)
    const trimmed = await videoToAudioStickerAssets(wideMp4, "Aiko", "Stiker Audio Aiko", {
      startSeconds: 3,
      maxSeconds: 4,
    });
    assert.ok(trimmed.webp.length <= 980_000);
    assert.ok(trimmed.audio.seconds >= 3 && trimmed.audio.seconds <= 5);
    assertValidRfc7845OggOpus(trimmed.audio.ogg);

    // Verify `.sa max` mode stays strictly under WhatsApp's 1 MiB sound-sticker cap while maximizing FPS (~3s default)
    const maxAssets = await videoToAudioStickerAssets(wideMp4, "Aiko", "Stiker Audio Aiko", {
      maxQuality: true,
    });
    assert.ok(maxAssets.webp.length <= 980_000, `Expected .sa max <=980KB so WA always renders it, got ${maxAssets.webp.length}`);
    assert.ok(maxAssets.audio.seconds >= 2 && maxAssets.audio.seconds <= 4, `Expected ~3s default for .sa max, got ${maxAssets.audio.seconds}s`);
    const maxMeta = await sharp(maxAssets.webp, { animated: true }).metadata();
    assert.equal(maxMeta.width, maxMeta.pageHeight);
    assert.ok((maxMeta.pages || 0) >= 60, `Expected high FPS (>=60 frames for 3s), got ${maxMeta.pages}`);
    const maxTopPixel = await sharp(maxAssets.webp, { animated: false, page: 0 })
      .extract({ left: 0, top: 0, width: 1, height: 1 })
      .ensureAlpha()
      .raw()
      .toBuffer();
    assert.equal(maxTopPixel[3], 0, "16:9 letterbox padding in .sa max must remain transparent");
    assertValidRfc7845OggOpus(maxAssets.audio.ogg);
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});


test("wm and swm preserve audio and custom name on wrapped and direct audio stickers", async () => {
  const db = new Database(":memory:");
  db.setSetting("features:owner_only", false);
  let handler: (event: any) => Promise<void> = async () => {};
  const delivered: AudioStickerPayload[] = [];
  const replies: any[] = [];
  const downloads: string[] = [];
  const webp = await sharp({create:{width:512,height:512,channels:3,background:"pink"}}).webp().toBuffer();
  const audioBytes = Buffer.from("original audio bytes");
  let failDownload = false;
  const sock = {
    user: { id: "6281111111111@s.whatsapp.net" },
    ev: { on: (_event: string, fn: typeof handler) => { handler = fn; } },
    sendMessage: async (_jid: string, message: any) => { replies.push(message); },
    sendPresenceUpdate: async () => {},
  } as unknown as WASocket;
  setupRouter(sock, db, undefined, undefined, undefined, undefined, undefined, undefined,
    async (_message, name, author) => addExifMetadata(webp, name, author),
    async (_jid, payload) => { delivered.push(payload); return "sent"; },
    async (_media, kind) => {
      downloads.push(kind);
      if (failDownload) throw new Error("Audio unavailable");
      return audioBytes;
    },
  );
  try {
    const sticker = { mimetype: "image/webp", audioMessage: { seconds: 7, waveform: new Uint8Array([1,2]), mimetype: "audio/ogg; codecs=opus" } };
    rememberSentAudioSticker(db, "6282222222222@s.whatsapp.net", "original-sound-sticker", {stickerMessage:sticker} as ExtendedMessage);
    for (const [i, command] of [".wm Gia", ".swm Gia", ".swm Gia"].entries()) {
      await handler({type:"notify",messages:[{
        key:{remoteJid:"6282222222222@s.whatsapp.net",id:"wm-audio-"+i},
        message:{extendedTextMessage:{text:command,contextInfo:{
          stanzaId:i===2 ? "original-sound-sticker" : undefined,
          quotedMessage:i===0 ? {stickerMessage:sticker}
            : i===1 ? {audioStickerMessage:{message:{stickerMessage:sticker}}}
            : {stickerMessage:{mimetype:"image/webp"}},
        }}},
      }]});
    }
    assert.equal(delivered.length, 3);
    assert.equal(replies.filter(reply => reply.sticker).length, 0);
    for (const payload of delivered) {
      assert.deepEqual(payload.audio.ogg, audioBytes);
      assert.equal(payload.audio.seconds, 7);
      assert.deepEqual(Array.from(payload.audio.waveform), [1, 2]);
      assert.deepEqual(payload.watermark, {packName:"Gia",author:""});
      assert.ok(payload.webp.includes(Buffer.from('"sticker-pack-name":"Gia"')));
    }
    assert.deepEqual(downloads, ["audio", "audio", "audio"]);
    failDownload = true;
    await handler({type:"notify",messages:[{
      key:{remoteJid:"6282222222222@s.whatsapp.net",id:"wm-audio-failed"},
      message:{extendedTextMessage:{text:".swm Gia",contextInfo:{quotedMessage:{stickerMessage:sticker}}}},
    }]});
    assert.equal(delivered.length, 3);
    assert.equal(replies.filter(reply => reply.sticker).length, 0);
    assert.ok(replies.some(reply => /Gagal mengganti watermark/.test(reply.text || "")));
  } finally { db.close(); }
});


test("sent audio sticker descriptors survive database reopen and stay scoped to the original chat", async () => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "aiko-sticker-cache-"));
  const filename = path.join(folder, "aiko.db");
  const source: ExtendedMessage = {
    stickerMessage: {
      mimetype: "image/webp",
      contextInfo: { quotedMessage: { conversation: "private quote" } },
      audioMessage: { mediaKey: Buffer.from([3, 4, 5]), directPath: "/audio/source", seconds: 7 },
    },
  };
  try {
    const db = new Database(filename);
    rememberSentAudioSticker(db, "original@g.us", "message-id", source);
    db.close();
    const reopened = new Database(filename);
    try {
      const sticker = findSentAudioSticker(reopened, "original@g.us", "message-id");
      assert.deepEqual(Buffer.from(sticker!.audioMessage!.mediaKey!), Buffer.from([3, 4, 5]));
      assert.equal(sticker!.audioMessage!.directPath, "/audio/source");
      assert.equal(sticker!.contextInfo, null);
      assert.equal(findSentAudioSticker(reopened, "different@g.us", "message-id"), undefined);
    } finally { reopened.close(); }
  } finally { await fs.rm(folder, { recursive: true, force: true }); }
});


test("30-second audio stickers stay synchronized, decodable, and below the 1 MB sound-sticker WebP budget", async () => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "aiko-sa-30-"));
  const input = path.join(folder, "input.mp4");
  try {
    await execFileAsync(ffmpeg.path, [
      "-nostdin", "-y", "-f", "lavfi", "-i", "testsrc2=duration=31:size=160x160:rate=8",
      "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=31",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", input,
    ], { timeout: 30000, windowsHide: true });
    const beforeRss = process.memoryUsage().rss;
    let peakRss = beforeRss;
    const sampleMemory = setInterval(() => {peakRss=Math.max(peakRss,process.memoryUsage().rss);},20);
    let result: AudioStickerPayload;
    try {result = await videoToAudioStickerAssets(await fs.readFile(input), "Aiko", "Stiker Audio Aiko", { maxSeconds: 30 });}
    finally {clearInterval(sampleMemory);}
    assert.ok(peakRss-beforeRss < 96*1024*1024, `Parent RSS increased by ${(peakRss-beforeRss)/1024/1024} MB`);
    const meta = await sharp(result.webp, { animated: true }).metadata();
    assert.equal(AUDIO_STICKER_VIDEO_MAX_SECONDS, 30);
    assert.equal(AUDIO_STICKER_STATIC_MAX_SECONDS, 30);
    assert.equal(result.audio.seconds, 30);
    assert.equal(meta.width, 512);
    assert.equal(meta.pageHeight, 512);
    assert.ok(result.webp.length <= 980_000, `Expected <=980KB, got ${result.webp.length}`);
    const animationMs = meta.delay!.reduce((sum, delay) => sum + delay, 0);
    assert.ok(Math.abs(animationMs - 30000) <= 150, String(animationMs));
    assertValidRfc7845OggOpus(result.audio.ogg);
    for (const page of [0, Math.floor(meta.pages! / 2), meta.pages! - 1]) {
      const {info} = await sharp(result.webp, {page, pages:1}).raw().toBuffer({resolveWithObject:true});
      assert.equal(info.width, 512);
      assert.equal(info.height, 512);
    }
  } finally { await fs.rm(folder, {recursive:true, force:true}); }
});

test("default 15-second 30fps video audio stickers run smoothly at >=15fps within 1 MB", async () => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "aiko-sa-smooth15-"));
  const input = path.join(folder, "motion16.mp4");
  try {
    await execFileAsync(ffmpeg.path, [
      "-nostdin", "-y", "-f", "lavfi", "-i", "testsrc=size=368x368:rate=30:duration=16",
      "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=16",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", input,
    ], { timeout: 30000, windowsHide: true });
    const result = await videoToAudioStickerAssets(await fs.readFile(input));
    const meta = await sharp(result.webp, { animated: true }).metadata();
    assert.equal(meta.width, 512);
    assert.equal(meta.pageHeight, 512);
    assert.equal(result.audio.seconds, 15);
    assert.ok(result.webp.length <= 980_000, `Expected <=980KB, got ${result.webp.length}`);
    assert.ok((meta.pages || 0) >= 220, `Expected smooth >=15fps (>=220 frames for 15s), got ${meta.pages}`);
    const animationMs = meta.delay!.reduce((sum, delay) => sum + delay, 0);
    assert.ok(Math.abs(animationMs - 15000) <= 150, String(animationMs));
    assertValidRfc7845OggOpus(result.audio.ogg);
  } finally { await fs.rm(folder, { recursive: true, force: true }); }
});

test("music Opus encoding limits downmix peaks and trims audio to 30 seconds", async () => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "aiko-sa-headroom-"));
  const input = path.join(folder, "input.wav");
  const output = path.join(folder, "output.ogg");
  const pcm = path.join(folder, "output.pcm");
  try {
    await execFileAsync(ffmpeg.path, [
      "-nostdin", "-y", "-f", "lavfi", "-i", "aevalsrc=0.9*sin(2*PI*440*t)+0.8*sin(2*PI*880*t):s=48000:d=32",
      "-c:a", "pcm_f32le", input,
    ], {timeout:30000, windowsHide:true});
    const audio = await transcodeToStickerOpus(await fs.readFile(input), AUDIO_STICKER_STATIC_MAX_SECONDS, "wav");
    assert.equal(audio.seconds, 30);
    assertValidRfc7845OggOpus(audio.ogg);
    await fs.writeFile(output, audio.ogg);
    await execFileAsync(ffmpeg.path, ["-nostdin", "-y", "-i", output, "-ar", "48000", "-ac", "1", "-f", "s16le", pcm], {timeout:15000, windowsHide:true});
    const samples = await fs.readFile(pcm);
    let peak = 0;
    for (let offset = 0; offset < samples.length; offset += 2) {
      peak = Math.max(peak, Math.abs(samples.readInt16LE(offset)) / 32768);
    }
    assert.ok(peak <= 0.98, String(peak));
    assert.ok(Math.abs(samples.length / 2 / 48000 - 30) < 0.02);
  } finally { await fs.rm(folder, {recursive:true, force:true}); }
});

test("animated sticker workers abort promptly, clean job files, and allow a subsequent request", async () => {
  const controller = new AbortController();
  const before = new Set((await fs.readdir(os.tmpdir())).filter(name=>name.startsWith("aiko-sticker-job-")));
  const input = Buffer.from("cancel-test-"+Math.random());
  const pending = videoToAudioStickerAssets(input,"Aiko","Test",undefined,controller.signal);
  setTimeout(()=>controller.abort(new Error("cancelled by test")),50);
  await assert.rejects(pending,/cancelled by test/);
  const after = (await fs.readdir(os.tmpdir())).filter(name=>name.startsWith("aiko-sticker-job-") && !before.has(name));
  for (const name of after) {
    const remaining = await fs.readFile(path.join(os.tmpdir(),name,"input")).catch(()=>Buffer.alloc(0));
    assert.notDeepEqual(remaining,input,"Cancelled job directory was not removed");
  }
  const mp4 = await makeSyntheticMp4(true);
  const result = await videoToAudioStickerAssets(mp4);
  assert.ok(result.webp.length > 0);
});
