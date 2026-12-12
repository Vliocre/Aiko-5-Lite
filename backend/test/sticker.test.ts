import { test } from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import ffmpegInstaller from "@ffmpeg-installer/ffmpeg";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, unlinkSync, rmdirSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import {
  buildGifFramePlan,
  captionSticker,
  createMemeTextSvg,
  encodeVideoSticker,
  imageToSticker,
  isAnimatedWebpBuffer,
  isGifBuffer,
  MAX_ANIMATED_STICKER_BYTES,
  parseStickerWatermark,
  ptsTimesToFrameDelays,
  thinFramePlan,
  videoToSticker,
  watermarkSticker,
  emojiCache,
} from "../src/bot/sticker";
import { setupRouter } from "../src/bot/router";
import { Database } from "../src/db/database";

test("animated captions preserve moving frames, timing, loop and transparency", async () => {
  const frames = [];
  for (const background of ["#ee2222", "#2222ee"]) {
    frames.push(await sharp({create: {width: 120, height: 80, channels: 4, background}}).raw().toBuffer());
  }
  const input = await sharp(Buffer.concat(frames), {
    raw: {width: 120, height: 160, channels: 4, pageHeight: 80},
  }).webp({lossless: true, delay: [120, 240], loop: 3}).toBuffer();
  const output = await captionSticker(input, "ATAS | BAWAH");
  const meta = await sharp(output, {animated: true}).metadata();
  assert.equal(meta.pages, 2);
  assert.equal(meta.width, 512);
  assert.equal(meta.pageHeight, 512);
  assert.deepEqual(meta.delay, [120, 240]);
  assert.equal(meta.loop, 3);
  const images = [];
  for (let page = 0; page < 2; page++) {
    const {data, info} = await sharp(output, {page, pages: 1}).ensureAlpha().raw().toBuffer({resolveWithObject: true});
    assert.equal(data[3], 0);
    let captionPixels = 0;
    for (let y = 30; y < 80; y++) for (let x = 40; x < 472; x++)
      if (data[(y * info.width + x) * 4 + 3] > 0) captionPixels++;
    assert.ok(captionPixels > 100, "caption must appear on every frame");
    images.push(data);
  }
  const center = (256 * 512 + 256) * 4;
  assert.ok(images[0][center] > images[0][center + 2]);
  assert.ok(images[1][center + 2] > images[1][center]);
  assert.ok(output.includes(Buffer.from('"sticker-pack-name":')));
});

test("image stickers have a transparent 512x512 canvas and pack metadata", async () => {
  const input = await sharp({
    create: { width: 40, height: 80, channels: 3, background: "#ff4d8d" },
  })
    .png()
    .toBuffer();
  const sticker = await imageToSticker(input);
  const metadata = await sharp(sticker).metadata();
  assert.equal(metadata.width, 512);
  assert.equal(metadata.height, 512);
  assert.equal(metadata.format, "webp");
  assert.ok(sticker.includes(Buffer.from('"sticker-pack-name":')));
  assert.ok(sticker.includes(Buffer.from('"sticker-pack-publisher":')));
});

test("bundled FFmpeg converts video to an animated WebP sticker", async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "aiko-video-test-"));
  const input = path.join(directory, "input.mp4");
  try {
    execFileSync(
      ffmpegInstaller.path,
      [
        "-y",
        "-f",
        "lavfi",
        "-i",
        "color=c=pink:s=64x64:d=0.5",
        "-pix_fmt",
        "yuv420p",
        input,
      ],
      { stdio: "ignore", windowsHide: true },
    );
    const sticker = await videoToSticker(readFileSync(input));
    const metadata = await sharp(sticker, { animated: true }).metadata();
    assert.equal(metadata.width, 512);
    assert.equal(metadata.pageHeight || metadata.height, 512);
    assert.ok((metadata.pages || 1) > 1);
    assert.ok(sticker.includes(Buffer.from("AIKO.OS")));
  } finally {
    unlinkSync(input);
    rmdirSync(directory);
  }
});

test("JPEG meme stickers keep letterbox padding transparent", async () => {
  const input = await sharp({create: {
    width: 300, height: 298, channels: 3, background: "#6699aa",
  }}).jpeg().toBuffer();
  const result = await captionSticker(input, "DAUS");
  const {data, info} = await sharp(result).ensureAlpha().raw().toBuffer({resolveWithObject: true});
  assert.equal(data[3], 0, "top corner must remain transparent, not opaque black");
  assert.equal(data[(256 * info.width + 256) * info.channels + 3], 255);
});

test("captionSticker overlays meme text and outputs 512x512 WebP sticker with EXIF metadata", async () => {
  const input = await sharp({
    create: { width: 100, height: 100, channels: 3, background: "#336699" },
  })
    .png()
    .toBuffer();

  // Test single text at bottom (e.g. "DI BACA DONGO")
  const sticker = await captionSticker(input, "DI BACA DONGO");
  const metadata = await sharp(sticker).metadata();
  assert.equal(metadata.width, 512);
  assert.equal(metadata.height, 512);
  assert.equal(metadata.format, "webp");
  assert.ok(sticker.includes(Buffer.from('"sticker-pack-name":')));

  // Test split top and bottom text (e.g. "TEKS ATAS | TEKS BAWAH")
  const splitSticker = await captionSticker(input, "TEKS ATAS | TEKS BAWAH");
  const splitMeta = await sharp(splitSticker).metadata();
  assert.equal(splitMeta.width, 512);
  assert.equal(splitMeta.height, 512);

  // Test SVG generator output
  const svgBuf = await createMemeTextSvg("DI BACA DONGO");
  const svgStr = svgBuf.toString("utf-8");
  assert.ok(svgStr.includes("DI BACA DONGO"));
  assert.ok(svgStr.includes("Impact"));

  // Test custom font size flags
  const svgBesar = (await createMemeTextSvg("DI BACA DONGO --besar")).toString("utf-8");
  assert.ok(svgBesar.includes("font-size: 54px;"));
  assert.ok(!svgBesar.includes("--besar"));

  const svgKecil = (await createMemeTextSvg("DI BACA DONGO --kecil")).toString("utf-8");
  assert.ok(svgKecil.includes("font-size: 28px;"));

  const svgCustom = (await createMemeTextSvg("DI BACA DONGO --size 65")).toString("utf-8");
  assert.ok(svgCustom.includes("font-size: 65px;"));

  // Test caption with emoji embeds color emoji image
  emojiCache.set("1f639", "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==");
  const emojiSticker = await captionSticker(input, "DIKIRA LUCU😹");
  const emojiMeta = await sharp(emojiSticker).metadata();
  assert.equal(emojiMeta.width, 512);
  assert.equal(emojiMeta.height, 512);

  const emojiSvg = (await createMemeTextSvg("DIKIRA LUCU😹")).toString("utf-8");
  assert.ok(emojiSvg.includes("<image "));
  assert.ok(emojiSvg.includes("data:image/png;base64,"));
});

test("parseStickerWatermark & watermarkSticker replace EXIF cleanly on static and animated WebP without duplicating EXIF chunks", async () => {
  assert.deepEqual(parseStickerWatermark("kira"), { packName: "kira", author: "" });
  assert.deepEqual(parseStickerWatermark("  kira   "), { packName: "kira", author: "" });
  assert.deepEqual(parseStickerWatermark("kira | Aiko Pack"), { packName: "kira", author: "Aiko Pack" });
  assert.deepEqual(parseStickerWatermark("kira |"), { packName: "kira", author: "" });
  assert.equal(parseStickerWatermark("   "), null);

  // 1. Static sticker originally tagged as Aiko / Stiker Aiko -> replaced cleanly with kira / Milik kira
  const srcImg = await sharp({
    create: { width: 80, height: 80, channels: 4, background: { r: 220, g: 120, b: 180, alpha: 0.7 } },
  })
    .png()
    .toBuffer();
  const originalSticker = await imageToSticker(srcImg);
  const originalSnapshot = Buffer.from(originalSticker);
  const spec = parseStickerWatermark("Gia")!;
  const singleName = await watermarkSticker(originalSticker, spec.packName, spec.author);
  assert.ok(singleName.includes(Buffer.from('"sticker-pack-name":"Gia"')));
  assert.ok(singleName.includes(Buffer.from('"sticker-pack-publisher":""')));
  assert.ok(!singleName.includes(Buffer.from("Milik Gia")));

  assert.ok(originalSticker.includes(Buffer.from('"sticker-pack-publisher":"Stiker Aiko"')));

  const retagged = await watermarkSticker(originalSticker, "kira", "Milik kira");
  // Input buffer must NOT be mutated in-place
  assert.deepEqual(originalSticker, originalSnapshot);
  // Old EXIF stripped completely, new EXIF present once
  assert.ok(!retagged.includes(Buffer.from("Stiker Aiko")));
  assert.ok(retagged.includes(Buffer.from('"sticker-pack-name":"kira"')));
  assert.ok(retagged.includes(Buffer.from('"sticker-pack-publisher":"Milik kira"')));
  const exifOccurrences = retagged.toString("latin1").split("EXIF").length - 1;
  assert.equal(exifOccurrences, 1);

  const staticMeta = await sharp(retagged).metadata();
  assert.equal(staticMeta.format, "webp");
  assert.equal(staticMeta.width, 512);
  assert.equal(staticMeta.height, 512);

  // 2. Animated WebP sticker -> preserves all frames, delays, and loop while replacing EXIF
  const frames = [];
  for (const background of ["#ee2222", "#22ee44"]) {
    frames.push(await sharp({ create: { width: 120, height: 80, channels: 4, background } }).raw().toBuffer());
  }
  const animInput = await sharp(Buffer.concat(frames), {
    raw: { width: 120, height: 160, channels: 4, pageHeight: 80 },
  })
    .webp({ lossless: true, delay: [120, 240], loop: 3 })
    .toBuffer();
  const animWithOldExif = await watermarkSticker(animInput, "OldPack", "OldAuthor");
  const animRetagged = await watermarkSticker(animWithOldExif, "kira", "Milik kira");
  assert.ok(!animRetagged.includes(Buffer.from("OldAuthor")));
  assert.ok(animRetagged.includes(Buffer.from('"sticker-pack-name":"kira"')));
  assert.ok(animRetagged.includes(Buffer.from('"sticker-pack-publisher":"Milik kira"')));

  const animMeta = await sharp(animRetagged, { animated: true }).metadata();
  assert.equal(animMeta.pages, 2);
  assert.deepEqual(animMeta.delay, [120, 240]);
  assert.equal(animMeta.loop, 3);
});

test("videoToSticker converts animated GIF89a and high-motion MP4 GIF into 512x512 transparent WebP strictly under 500 KB", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "aiko-gif-sticker-test-"));
  const gifPath = path.join(dir, "sample.gif");
  const mp4Path = path.join(dir, "tenor.mp4");
  try {
    // 1. Real animated GIF89a (2s, 320x240 landscape -> must preserve transparent letterbox on 512x512)
    execFileSync(
      ffmpegInstaller.path,
      ["-y", "-f", "lavfi", "-i", "testsrc2=duration=2:size=320x240:rate=15", gifPath],
      { stdio: "ignore", windowsHide: true },
    );
    const gifBuf = readFileSync(gifPath);
    assert.equal(isGifBuffer(gifBuf), true);
    const gifSticker = await videoToSticker(gifBuf, "Aiko", "Stiker Aiko");
    assert.ok(gifSticker.length <= MAX_ANIMATED_STICKER_BYTES, `GIF sticker ${gifSticker.length} exceeded 500 KB cap`);
    assert.equal(isAnimatedWebpBuffer(gifSticker), true);
    const gifMeta = await sharp(gifSticker, { animated: true }).metadata();
    assert.equal(gifMeta.width, 512);
    assert.equal(gifMeta.pageHeight || gifMeta.height, 512);
    assert.ok((gifMeta.pages || 1) > 5);
    // Top-left corner of letterboxed 4:3 GIF on 512x512 canvas must be transparent (alpha = 0)
    const { data } = await sharp(gifSticker, { page: 0, pages: 1 }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    assert.equal(data[3], 0, "GIF letterbox padding must remain transparent");

    // 2. High-motion 5s Tenor-like MP4 GIF (480x270 20fps) -> must auto-fit strictly <= 495 KB
    execFileSync(
      ffmpegInstaller.path,
      ["-y", "-f", "lavfi", "-i", "testsrc2=duration=5:size=480x270:rate=20", "-c:v", "libx264", "-pix_fmt", "yuv420p", mp4Path],
      { stdio: "ignore", windowsHide: true },
    );
    const mp4Buf = readFileSync(mp4Path);
    const mp4Sticker = await videoToSticker(mp4Buf);
    assert.ok(mp4Sticker.length <= MAX_ANIMATED_STICKER_BYTES, `MP4 GIF sticker ${mp4Sticker.length} exceeded 500 KB cap`);
    assert.equal(isAnimatedWebpBuffer(mp4Sticker), true);
    const mp4Meta = await sharp(mp4Sticker, { animated: true }).metadata();
    assert.equal(mp4Meta.width, 512);
    assert.equal(mp4Meta.pageHeight || mp4Meta.height, 512);
    assert.ok((mp4Meta.pages || 1) > 10);
  } finally {
    try { unlinkSync(gifPath); } catch {}
    try { unlinkSync(mp4Path); } catch {}
    try { rmdirSync(dir); } catch {}
  }
});

test("router .s supports WhatsApp gifPlayback video (>6s auto-trimmed), .gif document caption, and quoted .gif document with isAnimated flag", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "aiko-gif-router-"));
  const gifPath = path.join(dir, "anim.gif");
  const db = new Database(":memory:");
  try {
    execFileSync(
      ffmpegInstaller.path,
      ["-y", "-f", "lavfi", "-i", "testsrc2=duration=1:size=160x160:rate=10", gifPath],
      { stdio: "ignore", windowsHide: true },
    );
    const gifBuf = readFileSync(gifPath);
    const animWebp = await videoToSticker(gifBuf);

    const sent: any[] = [];
    let upsertHandler: any;
    const sock: any = {
      user: { id: "6281111111111:1@s.whatsapp.net" },
      ev: {
        on(event: string, fn: any) {
          if (event === "messages.upsert") upsertHandler = fn;
        },
      },
      sendPresenceUpdate: async () => {},
      sendMessage: async (_jid: string, payload: any) => {
        sent.push(payload);
        return { key: { id: `OUT_${sent.length}` } };
      },
      groupMetadata: async () => ({
        id: "test@g.us",
        subject: "GIF Test",
        participants: [{ id: "admin@lid", phoneNumber: "6282222222222@s.whatsapp.net", admin: "admin" }],
      }),
    };

    const receivedStickerInputs: any[] = [];
    setupRouter(
      sock,
      db,
      undefined,
      async () => "ok",
      undefined,
      async (content) => {
        receivedStickerInputs.push(content);
        return animWebp;
      },
    );

    // 1. Direct WhatsApp GIF (videoMessage with gifPlayback: true, 9s) with caption .s
    await upsertHandler({
      type: "notify",
      messages: [{
        key: { remoteJid: "test@g.us", participant: "admin@lid", id: "GIF_1" },
        pushName: "Admin",
        message: {
          videoMessage: { caption: ".s", gifPlayback: true, seconds: 9, mimetype: "video/mp4" },
        },
      }],
    });
    assert.equal(receivedStickerInputs.length, 1);
    assert.ok(Buffer.isBuffer(sent.at(-1)?.sticker));
    assert.equal(sent.at(-1)?.isAnimated, true);

    // 2. Direct .gif file sent as document with caption .s
    await upsertHandler({
      type: "notify",
      messages: [{
        key: { remoteJid: "test@g.us", participant: "admin@lid", id: "GIF_2" },
        pushName: "Admin",
        message: {
          documentMessage: { caption: ".s", mimetype: "image/gif", fileName: "funny.gif" },
        },
      }],
    });
    assert.equal(receivedStickerInputs.length, 2);
    assert.equal(sent.at(-1)?.isAnimated, true);

    // 3. Reply .s to a quoted .gif document
    await upsertHandler({
      type: "notify",
      messages: [{
        key: { remoteJid: "test@g.us", participant: "admin@lid", id: "GIF_3" },
        pushName: "Admin",
        message: {
          extendedTextMessage: {
            text: ".s",
            contextInfo: {
              stanzaId: "QUOTED_GIF",
              quotedMessage: {
                documentMessage: { mimetype: "image/gif", fileName: "cat.gif" },
              },
            },
          },
        },
      }],
    });
    assert.equal(receivedStickerInputs.length, 3);
    assert.equal(sent.at(-1)?.isAnimated, true);
  } finally {
    db.close();
    try { unlinkSync(gifPath); } catch {}
    try { rmdirSync(dir); } catch {}
  }
});



test("GIF stickers keep the first 15 seconds with correct frame timing and size", async () => {
  const pixels = Buffer.concat([Buffer.alloc(32 * 32 * 3, 40), Buffer.alloc(32 * 32 * 3, 180)]);
  const gif = await sharp(pixels, { raw: {width:32, height:64, channels:3, pageHeight:32} })
    .gif({delay:[7500,8500], loop:0}).toBuffer();
  const sticker = await videoToSticker(gif);
  const meta = await sharp(sticker, {animated:true}).metadata();
  assert.equal(meta.width, 512);
  assert.equal(meta.pageHeight, 512);
  assert.ok(sticker.length <= MAX_ANIMATED_STICKER_BYTES);
  const duration = meta.delay!.reduce((sum, delay) => sum + delay, 0);
  assert.ok(Math.abs(duration - 15000) <= 100, String(duration));
});

test("30fps GIF89a with 15s maxSeconds preserves all original frames and delays instead of throttling to 6fps", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "aiko-gif30-test-"));
  const gifPath = path.join(dir, "smooth30.gif");
  try {
    execFileSync(
      ffmpegInstaller.path,
      ["-y", "-f", "lavfi", "-i", "testsrc2=duration=2:size=256x256:rate=30", gifPath],
      { stdio: "ignore", windowsHide: true },
    );
    const gifBuf = readFileSync(gifPath);
    const inputMeta = await sharp(gifBuf, { animated: true }).metadata();
    const sticker = await videoToSticker(gifBuf, "Aiko", "Stiker Aiko", 15);
    const outMeta = await sharp(sticker, { animated: true }).metadata();
    assert.ok(sticker.length <= MAX_ANIMATED_STICKER_BYTES);
    assert.equal(isAnimatedWebpBuffer(sticker), true);
    assert.equal(outMeta.width, 512);
    assert.equal(outMeta.pageHeight, 512);
    assert.equal(outMeta.pages, inputMeta.pages);
    assert.deepEqual(outMeta.delay, inputMeta.delay);
  } finally {
    try { unlinkSync(gifPath); } catch {}
    try { rmdirSync(dir); } catch {}
  }
});

test("variable-delay GIF89a preserves exact delays and lossless pixels when within 500 KB", async () => {
  const expectedDelays = [30, 30, 30, 30, 400, 30, 30, 30, 500, 40];
  const palette: Array<{ r: number; g: number; b: number }> = expectedDelays.map((_, i) => ({
    r: (20 + i * 23) % 256,
    g: (230 - i * 19) % 256,
    b: (60 + i * 17) % 256,
  }));
  const rawFrames: Buffer[] = [];
  for (const color of palette) {
    rawFrames.push(
      await sharp({ create: { width: 128, height: 128, channels: 4, background: { ...color, alpha: 1 } } })
        .raw()
        .toBuffer(),
    );
  }
  const gif = await sharp(Buffer.concat(rawFrames), {
    raw: { width: 128, height: 128 * expectedDelays.length, channels: 4, pageHeight: 128 },
  })
    .gif({ delay: expectedDelays, loop: 0 })
    .toBuffer();

  const sticker = await encodeVideoSticker(gif, "Aiko", "Stiker Aiko", 15);
  const meta = await sharp(sticker, { animated: true }).metadata();
  assert.ok(sticker.length <= MAX_ANIMATED_STICKER_BYTES);
  assert.equal(meta.pages, expectedDelays.length);
  assert.deepEqual(meta.delay, expectedDelays);

  // Verify lossless pixel preservation against decoded source GIF frames
  for (const page of [0, 4, 9]) {
    const src = await sharp(gif, { page, pages: 1 }).ensureAlpha().raw().toBuffer();
    const out = await sharp(sticker, { page, pages: 1 }).ensureAlpha().raw().toBuffer();
    const srcCenter = (64 * 128 + 64) * 4;
    const outCenter = (256 * 512 + 256) * 4;
    assert.deepEqual(
      [out[outCenter], out[outCenter + 1], out[outCenter + 2], out[outCenter + 3]],
      [src[srcCenter], src[srcCenter + 1], src[srcCenter + 2], src[srcCenter + 3]],
      `frame ${page} center pixel should be lossless`,
    );
  }
});

test("WhatsApp-style 25fps MP4 GIF with 15s maxSeconds preserves native 75 frames and 40ms timing", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "aiko-mp4-25fps-"));
  const mp4Path = path.join(dir, "tenor25.mp4");
  try {
    execFileSync(
      ffmpegInstaller.path,
      [
        "-y",
        "-f",
        "lavfi",
        "-i",
        "testsrc2=duration=3:size=480x270:rate=25",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        mp4Path,
      ],
      { stdio: "ignore", windowsHide: true },
    );
    const mp4Buf = readFileSync(mp4Path);
    const sticker = await encodeVideoSticker(mp4Buf, "Aiko", "Stiker Aiko", 15);
    const meta = await sharp(sticker, { animated: true }).metadata();
    assert.ok(sticker.length <= MAX_ANIMATED_STICKER_BYTES);
    assert.equal(isAnimatedWebpBuffer(sticker), true);
    assert.equal(meta.width, 512);
    assert.equal(meta.pageHeight, 512);
    assert.equal(meta.pages, 75);
    const totalMs = meta.delay!.reduce((sum, d) => sum + d, 0);
    assert.ok(Math.abs(totalMs - 3000) <= 50, String(totalMs));
    assert.equal(meta.delay![0], 40);
    const { data } = await sharp(sticker, { page: 0, pages: 1 }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    assert.equal(data[3], 0, "16:9 MP4 letterbox padding must remain transparent");
  } finally {
    try { unlinkSync(mp4Path); } catch {}
    try { rmdirSync(dir); } catch {}
  }
});

test("compliant 512x512 animated WebP passes through with zero re-encoding", async () => {
  const delays = [40, 140, 40];
  const colors = ["#e03131", "#2f9e44", "#1971c2"];
  const frames: Buffer[] = [];
  for (const background of colors) {
    frames.push(await sharp({ create: { width: 512, height: 512, channels: 4, background } }).raw().toBuffer());
  }
  const inputWebp = await sharp(Buffer.concat(frames), {
    raw: { width: 512, height: 512 * frames.length, channels: 4, pageHeight: 512 },
  })
    .webp({ lossless: true, delay: delays, loop: 0 })
    .toBuffer();

  const sticker = await encodeVideoSticker(inputWebp, "ExactPack", "ExactAuthor", 15);
  const meta = await sharp(sticker, { animated: true }).metadata();
  assert.equal(meta.width, 512);
  assert.equal(meta.pageHeight, 512);
  assert.equal(meta.pages, 3);
  assert.deepEqual(meta.delay, delays);
  assert.ok(sticker.includes(Buffer.from('"sticker-pack-name":"ExactPack"')));
});

test("frame timing helpers preserve VFR timestamps, 15s trimming, and exact duration under thinning", () => {
  // Non-zero start_time + VFR spacing
  const vfrDelays = ptsTimesToFrameDelays([1.2, 1.23, 1.26, 1.66, 1.7], 5, 0.7, 25);
  assert.deepEqual(vfrDelays, [30, 30, 400, 40, 200]);

  // GIF 15s trim + zero-delay normalization
  const trimmed = buildGifFramePlan([0, 7500, 9000], 3, 15000, 120);
  assert.deepEqual(trimmed.indices, [0, 1, 2]);
  assert.deepEqual(trimmed.delays, [100, 7500, 7400]);

  // Thinning preserves exact total animation duration
  const indices = Array.from({ length: 10 }, (_, i) => i);
  const delays = [30, 30, 30, 30, 400, 30, 30, 30, 500, 40];
  const thinned = thinFramePlan(indices, delays, 4);
  assert.equal(thinned.indices.length, 4);
  assert.equal(
    thinned.delays.reduce((s, d) => s + d, 0),
    delays.reduce((s, d) => s + d, 0),
  );
});
