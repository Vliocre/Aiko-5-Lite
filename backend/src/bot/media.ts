import sharp from "sharp";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import ffmpeg from "@ffmpeg-installer/ffmpeg";
import { visionConfiguration } from '../ai/vision-config';

export interface VisualInput {
  kind: "image" | "sticker" | "video";
  frames: string[];
}
const run = promisify(execFile);
export const MAX_MEDIA_BYTES = 20 * 1024 * 1024;
export function visionConfigured(): boolean {
  return Boolean(visionConfiguration());
}
async function jpegFrame(buffer: Buffer, page = 0): Promise<string> {
  const jpeg = await sharp(buffer, {
    page,
    pages: 1,
    limitInputPixels: 20_000_000,
  })
    .rotate()
    .resize(768, 768, { fit: "inside", withoutEnlargement: true })
    .flatten({ background: "#ffffff" })
    .jpeg({ quality: 75 })
    .toBuffer();
  return "data:image/jpeg;base64," + jpeg.toString("base64");
}
export async function prepareVisual(
  buffer: Buffer,
  kind: VisualInput["kind"],
): Promise<VisualInput> {
  if (buffer.length > MAX_MEDIA_BYTES)
    throw new Error("Media maksimal 20 MB ya.");
  if (kind !== "video") {
    const metadata = await sharp(buffer, {
      limitInputPixels: 20_000_000,
    }).metadata();
    const pages = metadata.pages || 1;
    const selected =
      kind === "sticker" && pages > 1
        ? [...new Set([0, Math.floor(pages / 2), pages - 1])]
        : [0];
    return {
      kind,
      frames: await Promise.all(
        selected.map((page) => jpegFrame(buffer, page)),
      ),
    };
  }
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "aiko-vision-"));
  try {
    const input = path.join(directory, "input.mp4");
    await fs.writeFile(input, buffer);
    await run(
      process.env.FFMPEG_PATH || ffmpeg.path,
      [
        "-nostdin",
        "-y",
        "-i",
        input,
        "-t",
        "12",
        "-vf",
        "fps=1/3:round=up,scale=768:768:force_original_aspect_ratio=decrease",
        "-frames:v",
        "4",
        path.join(directory, "frame-%02d.jpg"),
      ],
      { timeout: 20000, maxBuffer: 1024 * 1024, windowsHide: true },
    );
    const files = (await fs.readdir(directory))
      .filter((file) => /^frame-\d+\.jpg$/.test(file))
      .sort();
    if (!files.length)
      throw new Error("Video belum bisa dibaca. Coba kirim video lain ya.");
    return {
      kind,
      frames: await Promise.all(
        files.map(async (file) =>
          jpegFrame(await fs.readFile(path.join(directory, file))),
        ),
      ),
    };
  } finally {
    for (const file of await fs.readdir(directory))
      await fs.unlink(path.join(directory, file));
    await fs.rmdir(directory);
  }
}
