import { test } from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import ffmpeg from "@ffmpeg-installer/ffmpeg";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, unlinkSync, rmdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { prepareVisual, MAX_MEDIA_BYTES } from "../src/bot/media";
import { videoToSticker } from "../src/bot/sticker";

test("photo is encoded as a bounded JPEG image, not merely its caption", async () => {
  const input = await sharp({
    create: { width: 1024, height: 600, channels: 3, background: "#ff4d8d" },
  })
    .png()
    .toBuffer();
  const output = await prepareVisual(input, "image");
  assert.equal(output.frames.length, 1);
  assert.match(output.frames[0], /^data:image\/jpeg;base64,/);
  const meta = await sharp(
    Buffer.from(output.frames[0].split(",")[1], "base64"),
  ).metadata();
  assert.equal(meta.width, 768);
  await assert.rejects(
    prepareVisual(Buffer.alloc(MAX_MEDIA_BYTES + 1), "image"),
    /20 MB/,
  );
});

test("short video and animated sticker both produce real visual frames", async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "aiko-media-test-"));
  const input = path.join(directory, "input.mp4");
  try {
    execFileSync(
      ffmpeg.path,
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
    const video = readFileSync(input);
    const frames = await prepareVisual(video, "video");
    assert.ok(frames.frames.length >= 1 && frames.frames.length <= 4);
    const sticker = await prepareVisual(await videoToSticker(video), "sticker");
    assert.ok(sticker.frames.length > 1 && sticker.frames.length <= 3);
  } finally {
    unlinkSync(input);
    rmdirSync(directory);
  }
});
