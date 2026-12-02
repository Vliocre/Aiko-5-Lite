import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import ffmpeg from "@ffmpeg-installer/ffmpeg";
import sharp from "sharp";
import { WASocket } from "@whiskeysockets/baileys";
import { Database } from "../src/db/database";
import { setupRouter } from "../src/bot/router";
import {
  imageToSquare,
  parseRatioSquareMode,
  videoToSquare,
} from "../src/bot/ratio";

const execFileAsync = promisify(execFile);

async function makeTestVideo(
  width: number,
  height: number,
  withAudio: boolean,
): Promise<Buffer> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "aiko-rr-test-"));
  const outPath = path.join(dir, "in.mp4");
  const args = withAudio
    ? [
        "-nostdin",
        "-y",
        "-f",
        "lavfi",
        "-i",
        `testsrc=size=${width}x${height}:rate=24:duration=1.5`,
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440:duration=1.5",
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
        `testsrc=size=${width}x${height}:rate=24:duration=1.5`,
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

async function probeMp4Buffer(buf: Buffer): Promise<{
  width: number;
  height: number;
  videoCodec: string;
  pixFmt: string;
  hasAudio: boolean;
}> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "aiko-rr-probe-"));
  const mp4Path = path.join(dir, "out.mp4");
  try {
    await fs.writeFile(mp4Path, buf);
    let stderr = "";
    try {
      await execFileAsync(process.env.FFMPEG_PATH || ffmpeg.path, ["-hide_banner", "-i", mp4Path], {
        timeout: 10_000,
        windowsHide: true,
      });
    } catch (err) {
      stderr = String((err as any)?.stderr || "");
    }
    const lines = stderr.split(/\r?\n/);
    const vLine = lines.find((l) => /Stream\s+#\d+:\d+.*Video:/.test(l)) || "";
    const aLine = lines.find((l) => /Stream\s+#\d+:\d+.*Audio:/.test(l)) || "";
    const dim = vLine.match(/,\s*(\d{2,5})x(\d{2,5})\b/);
    const codec = vLine.match(/Video:\s*([a-z0-9_]+)/i);
    const pix = vLine.match(/,\s*(yuv[a-z0-9]+)/i);
    return {
      width: dim ? Number(dim[1]) : 0,
      height: dim ? Number(dim[2]) : 0,
      videoCodec: codec ? codec[1].toLowerCase() : "",
      pixFmt: pix ? pix[1].toLowerCase() : "",
      hasAudio: Boolean(aLine),
    };
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

test("parseRatioSquareMode maps default and optional mode aliases cleanly", () => {
  assert.equal(parseRatioSquareMode(""), "crop");
  assert.equal(parseRatioSquareMode("crop"), "crop");
  assert.equal(parseRatioSquareMode("potong"), "crop");
  assert.equal(parseRatioSquareMode("blur"), "blur");
  assert.equal(parseRatioSquareMode("fit"), "black");
  assert.equal(parseRatioSquareMode("hitam"), "black");
  assert.equal(parseRatioSquareMode("putih"), "white");
  assert.equal(parseRatioSquareMode("white"), "white");
  assert.equal(parseRatioSquareMode("stretch"), "stretch");
  assert.equal(parseRatioSquareMode("gepeng"), "stretch");
  assert.equal(parseRatioSquareMode("unknown-mode"), "crop");
});

test("imageToSquare converts landscape and portrait photos into exact 1:1 squares across all modes", async () => {
  const wideJpg = await sharp({
    create: { width: 640, height: 360, channels: 3, background: { r: 220, g: 80, b: 120 } },
  })
    .jpeg()
    .toBuffer();

  const cropped = await imageToSquare(wideJpg, "crop");
  const cropMeta = await sharp(cropped.buffer).metadata();
  assert.equal(cropMeta.width, 360);
  assert.equal(cropMeta.height, 360);
  assert.equal(cropped.mimetype, "image/jpeg");

  const blurred = await imageToSquare(wideJpg, "blur");
  const blurMeta = await sharp(blurred.buffer).metadata();
  assert.equal(blurMeta.width, 640);
  assert.equal(blurMeta.height, 640);

  const whitePad = await imageToSquare(wideJpg, "white");
  const whiteTopPx = await sharp(whitePad.buffer)
    .extract({ left: 10, top: 10, width: 1, height: 1 })
    .raw()
    .toBuffer();
  assert.ok(whiteTopPx[0] > 245 && whiteTopPx[1] > 245 && whiteTopPx[2] > 245, "Top bar must be white");

  const blackPad = await imageToSquare(wideJpg, "black");
  const blackTopPx = await sharp(blackPad.buffer)
    .extract({ left: 10, top: 10, width: 1, height: 1 })
    .raw()
    .toBuffer();
  assert.ok(blackTopPx[0] < 10 && blackTopPx[1] < 10 && blackTopPx[2] < 10, "Top bar must be black");

  const stretched = await imageToSquare(wideJpg, "stretch");
  const stretchMeta = await sharp(stretched.buffer).metadata();
  assert.equal(stretchMeta.width, 640);
  assert.equal(stretchMeta.height, 640);

  // Transparent PNG preserves PNG format in crop mode
  const alphaPng = await sharp({
    create: { width: 200, height: 400, channels: 4, background: { r: 100, g: 200, b: 255, alpha: 0.5 } },
  })
    .png()
    .toBuffer();
  const cropAlpha = await imageToSquare(alphaPng, "crop");
  const alphaMeta = await sharp(cropAlpha.buffer).metadata();
  assert.equal(cropAlpha.mimetype, "image/png");
  assert.equal(alphaMeta.width, 200);
  assert.equal(alphaMeta.height, 200);
});

test("videoToSquare converts 16:9 and 9:16 videos (with and without audio) to 1:1 H.264 MP4", async () => {
  const wideWithAudio = await makeTestVideo(320, 180, true);
  const tallSilent = await makeTestVideo(180, 320, false);

  const cropped = await videoToSquare(wideWithAudio, "crop");
  const cropProbe = await probeMp4Buffer(cropped.buffer);
  assert.equal(cropProbe.width, 180);
  assert.equal(cropProbe.height, 180);
  assert.equal(cropProbe.videoCodec, "h264");
  assert.equal(cropProbe.pixFmt, "yuv420p");
  assert.equal(cropProbe.hasAudio, true);

  const blurred = await videoToSquare(wideWithAudio, "blur");
  const blurProbe = await probeMp4Buffer(blurred.buffer);
  assert.equal(blurProbe.width, 320);
  assert.equal(blurProbe.height, 320);
  assert.equal(blurProbe.videoCodec, "h264");
  assert.equal(blurProbe.hasAudio, true);

  const fitted = await videoToSquare(tallSilent, "black");
  const fitProbe = await probeMp4Buffer(fitted.buffer);
  assert.equal(fitProbe.width, 320);
  assert.equal(fitProbe.height, 320);
  assert.equal(fitProbe.hasAudio, false);

  const stretched = await videoToSquare(tallSilent, "stretch");
  const stretchProbe = await probeMp4Buffer(stretched.buffer);
  assert.equal(stretchProbe.width, 320);
  assert.equal(stretchProbe.height, 320);
});

test(".rr command routes photo/video 1:1 conversion, validates duration limit, and shows usage guide", async () => {
  const db = new Database(":memory:");
  db.updateGroupSettings("test@g.us", { name: "Test" });

  const wideImg = await sharp({
    create: { width: 400, height: 200, channels: 3, background: { r: 80, g: 160, b: 220 } },
  })
    .jpeg()
    .toBuffer();
  const wideVid = await makeTestVideo(320, 180, true);

  let handler: (packet: any) => Promise<void> = async () => {};
  const sent: any[] = [];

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
      sent.push(content);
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
    undefined,
    async (_media, kind) => (kind === "video" ? wideVid : wideImg),
  );

  try {
    // 1. Bare .rr -> usage text
    await handler({
      type: "notify",
      messages: [{
        key: { remoteJid: "test@g.us", participant: "admin@lid", id: "RR_HELP" },
        pushName: "Admin",
        message: { conversation: ".rr" },
      }],
    });
    assert.match(sent.at(-1)?.text || "", /rasionya menjadi \*1:1\*/i);

    // 2. Photo with .rr -> 1:1 image
    await handler({
      type: "notify",
      messages: [{
        key: { remoteJid: "test@g.us", participant: "admin@lid", id: "RR_IMG" },
        pushName: "Admin",
        message: { imageMessage: { caption: ".rr", mimetype: "image/jpeg" } },
      }],
    });
    assert.ok(Buffer.isBuffer(sent.at(-1)?.image), "Must send 1:1 image buffer");
    const imgOutMeta = await sharp(sent.at(-1).image).metadata();
    assert.equal(imgOutMeta.width, imgOutMeta.height);

    // 3. Video reply with .rr blur -> 1:1 MP4
    await handler({
      type: "notify",
      messages: [{
        key: { remoteJid: "test@g.us", participant: "admin@lid", id: "RR_VID" },
        pushName: "Admin",
        message: {
          extendedTextMessage: {
            text: ".rr blur",
            contextInfo: {
              stanzaId: "VID_SRC",
              participant: "admin@lid",
              quotedMessage: { videoMessage: { seconds: 2, mimetype: "video/mp4" } },
            },
          },
        },
      }],
    });
    assert.ok(Buffer.isBuffer(sent.at(-1)?.video), "Must send 1:1 video buffer");
    const vidOutProbe = await probeMp4Buffer(sent.at(-1).video);
    assert.equal(vidOutProbe.width, vidOutProbe.height);
    assert.equal(vidOutProbe.hasAudio, true);

    // 4. Over-60s video rejected cleanly
    await handler({
      type: "notify",
      messages: [{
        key: { remoteJid: "test@g.us", participant: "admin@lid", id: "RR_LONG" },
        pushName: "Admin",
        message: { videoMessage: { caption: ".rr", seconds: 95, mimetype: "video/mp4" } },
      }],
    });
    assert.match(sent.at(-1)?.text || "", /maksimal 60 detik/i);
  } finally {
    db.close();
  }
});
