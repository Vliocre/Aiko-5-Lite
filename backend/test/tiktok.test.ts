import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import ffmpeg from "@ffmpeg-installer/ffmpeg";
import {
  computeHdStatusVideoPlan,
  downloadTikTok,
  enhanceVideoForHdStatus,
  formatDownloadEta,
  isMp4FaststartClean,
  normalizeVideoForWhatsApp,
  parseFfmpegProbe,
  selectH264Level,
  TIKTOK_MP4_MAX_BYTES,
  tiktokLink,
} from "../src/bot/tiktok";

const runExec = promisify(execFile);

test("TikTok accepts single public video links and strips tracking", () => {
  assert.equal(tiktokLink("https://vm.tiktok.com/abc/?x=y")?.href, "https://vm.tiktok.com/abc/");
  for (const invalid of ["https://tiktok.com.evil.test/@a/video/1", "https://tiktok.com/@abc", "file:///video/1"])
    assert.equal(tiktokLink(invalid), undefined);
  assert.equal(formatDownloadEta(12), "~15 detik");
  assert.equal(formatDownloadEta(62), "~1 menit 5 detik");
  assert.equal(formatDownloadEta(120), "~2 menit");
});

test("short link downloads the highest resolution MP4 bytes unchanged", async t => {
  const link = tiktokLink("https://vt.tiktok.com/abcd")!;
  const canonical = "https://www.tiktok.com/@u/video/123";
  const share = "https://t.tiktok.com/i18n/share/video/123/";
  const hi = "https://v.tiktokcdn.com/large";
  const variants = [360, 1080].map(width => ({
    PlayAddr: { Width: width, Height: width, UrlList: [width === 360 ? "https://v.tiktokcdn.com/small" : hi] },
  }));
  const itemStruct = { id: "123", video: { bitrateInfo: variants } };
  const data = { __DEFAULT_SCOPE__: { "webapp.video-detail": { itemInfo: { itemStruct } } } };
  const bytes = Buffer.from("\x00\x00\x00\x18ftypisom");
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    calls.push(url.href);
    if (url.href === link.href) return Response.redirect(share);
    if (url.href === share) return Response.redirect(canonical);
    if (url.href === canonical) return new Response('<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__">'+JSON.stringify(data)+'</script>');
    return new Response(bytes);
  });
  assert.deepEqual(await downloadTikTok(link), { buffer: bytes, fileName: "TikTok-123.mp4" });
  assert.deepEqual(calls, [link.href, share, canonical, hi]);
});

test("unavailable posts and off-domain redirects stop before media fetch", async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.redirect("https://example.org/private"));
  const url = tiktokLink("https://vt.tiktok.com/abcd")!;
  await assert.rejects(downloadTikTok(url));
  assert.equal(fetch.mock.callCount(), 1);
  fetch.mock.mockImplementation(async () => new Response("<html/>"));
  await assert.rejects(downloadTikTok(url), /tidak ditemukan/);
});

test("rejects oversized downloads before accepting the file", async t => {
  const video = { playAddr: "https://v.tiktokcdn.com/large" };
  const data = { __DEFAULT_SCOPE__: { "webapp.video-detail": { itemInfo: { itemStruct: { id: "1", video } } } } };
  t.mock.method(globalThis, "fetch", async (url: URL) => url.hostname === "v.tiktokcdn.com"
    ? new Response("oversized", {headers: {"Content-Length": String(TIKTOK_MP4_MAX_BYTES + 1)}})
    : new Response('<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__">'+JSON.stringify(data)+'</script>'));
  await assert.rejects(downloadTikTok(tiktokLink("https://www.tiktok.com/@u/video/1")!), /terlalu besar/);
});

test("downloadTikTok falls back to TikWM API when TikTok returns a WAF shell", async t => {
  const link = tiktokLink("https://vt.tiktok.com/waf123/")!;
  const hdUrl = "https://v16-notes.tiktokcdn-us.com/hd-video.mp4";
  const bytes = Buffer.from("\x00\x00\x00\x18ftypisom");
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    if (url.hostname === "vt.tiktok.com") {
      return new Response('<html><script id="slardar-config">{"slardarClient":"SlardarWAF"}</script></html>');
    }
    if (url.hostname === "www.tikwm.com") {
      return new Response(JSON.stringify({ code: 0, data: { id: "999001", hdplay: hdUrl } }));
    }
    if (url.href === hdUrl) {
      return new Response(bytes);
    }
    return new Response("", { status: 404 });
  });
  const res = await downloadTikTok(link);
  assert.deepEqual(res, { buffer: bytes, fileName: "TikTok-999001.mp4" });
});

test("downloadTikTok prefers H.264 over HEVC at the same resolution", async t => {
  const link = tiktokLink("https://www.tiktok.com/@u/video/777")!;
  const hevcUrl = "https://v.tiktokcdn.com/1080-hevc.mp4";
  const h264Url = "https://v.tiktokcdn.com/1080-h264.mp4";
  const variants = [
    {
      Format: "mp4",
      CodecType: "h265_hvc1",
      GearName: "adapt_lowest_1080_1",
      Bitrate: 2_500_000,
      PlayAddr: { Width: 1080, Height: 1080, UrlList: [hevcUrl] },
    },
    {
      Format: "mp4",
      CodecType: "h264",
      GearName: "normal_1080_0",
      Bitrate: 1_900_000,
      PlayAddr: { Width: 1080, Height: 1080, UrlList: [h264Url] },
    },
  ];
  const data = { __DEFAULT_SCOPE__: { "webapp.video-detail": { itemInfo: { itemStruct: { id: "777", video: { bitrateInfo: variants } } } } } };
  const bytes = Buffer.from("\x00\x00\x00\x18ftypisom");
  const fetched: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    fetched.push(url.href);
    if (url.href === link.href) {
      return new Response('<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__">' + JSON.stringify(data) + "</script>");
    }
    return new Response(bytes);
  });

  await downloadTikTok(link);
  assert.deepEqual(fetched, [link.href, h264Url]);
});

test("normalizeVideoForWhatsApp preserves compliant 8-bit H.264 untouched and converts unsupported codecs (e.g. mpeg4) to H.264 yuv420p", async () => {
  const sampleProbe = parseFfmpegProbe(
    "Stream #0:0(und): Audio: aac (HE-AACv2) (mp4a), 44100 Hz, stereo, 64 kb/s\n" +
      "Stream #0:1(und): Video: hevc (Main) (hvc1), yuv420p(tv, bt709), 1080x1080, 1462 kb/s, 60 fps, 60 tbr",
  );
  assert.equal(sampleProbe.videoCodec, "hevc");
  assert.equal(sampleProbe.pixelFormat, "yuv420p");
  assert.equal(sampleProbe.fps, 60);
  assert.equal(sampleProbe.videoBitrateKbps, 1462);
  assert.equal(sampleProbe.audioCodec, "aac");
  assert.equal(sampleProbe.audioProfile, "HE-AACv2");

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "aiko-tt-test-"));
  const legacyPath = path.join(dir, "mpeg4.mp4");
  const normPath = path.join(dir, "norm.mp4");
  try {
    // Preserve the original 60 fps when converting to H.264.
    await runExec(
      process.env.FFMPEG_PATH || ffmpeg.path,
      [
        "-nostdin", "-y",
        "-f", "lavfi", "-i", "testsrc=duration=1:size=320x320:rate=60",
        "-f", "lavfi", "-i", "sine=frequency=440:duration=1",
        "-c:v", "mpeg4", "-pix_fmt", "yuv420p", "-c:a", "aac",
        legacyPath,
      ],
      { timeout: 30_000, windowsHide: true },
    );
    const legacyBuf = await fs.readFile(legacyPath);
    const normalizedBuf = await normalizeVideoForWhatsApp(legacyBuf);
    assert.notEqual(normalizedBuf, legacyBuf);

    await fs.writeFile(normPath, normalizedBuf);
    let stderr = "";
    try {
      await runExec(process.env.FFMPEG_PATH || ffmpeg.path, ["-hide_banner", "-nostdin", "-i", normPath], {
        timeout: 15_000,
        windowsHide: true,
      });
    } catch (e: any) {
      stderr = String(e?.stderr || "");
    }
    const afterProbe = parseFfmpegProbe(stderr);
    assert.equal(afterProbe.videoCodec, "h264");
    assert.equal(afterProbe.pixelFormat, "yuv420p");
    assert.equal(afterProbe.audioCodec, "aac");
    assert.equal(afterProbe.fps, 60);
    assert.match(stderr, /320x320/);

    // Calling normalize on compliant 8-bit H.264 must pass through completely untouched
    const secondPass = await normalizeVideoForWhatsApp(normalizedBuf);
    assert.strictEqual(secondPass, normalizedBuf);
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

test("enhanceVideoForHdStatus bakes anamorphic SAR 3:4 & 90° rotation into upright square-pixel match-source HD", async () => {
  // 1. Verify exact plan math on real TikTok anamorphic 1080x1080 SAR 3:4 60fps metadata
  const anamorphicProbe = parseFfmpegProbe(
    "  Duration: 00:00:15.87, start: 0.000000, bitrate: 1033 kb/s\n" +
      "Stream #0:0(und): Video: hevc (Main) (hvc1), yuv420p(tv, bt709), 1080x1080, 959 kb/s, SAR 3:4 DAR 3:4, 60 fps, 60 tbr\n" +
      "Stream #0:1(und): Audio: aac (HE-AACv2) (mp4a), 44100 Hz, stereo, 64 kb/s",
  );
  assert.equal(anamorphicProbe.width, 1080);
  assert.equal(anamorphicProbe.height, 1080);
  assert.equal(anamorphicProbe.sarNum, 3);
  assert.equal(anamorphicProbe.sarDen, 4);
  assert.equal(anamorphicProbe.rotation, 0);
  const plan = computeHdStatusVideoPlan(anamorphicProbe);
  assert.equal(plan.width, 810);
  assert.equal(plan.height, 1080);
  assert.equal(plan.fps, 60);
  assert.equal(plan.h264Level, "4.1");
  assert.equal(plan.maxrateKbps, null);
  assert.ok(plan.estimatedSeconds >= 5 && plan.estimatedSeconds <= 30);

  // 2. Verify exact plan math on real rotated 1920x1080 (displaymatrix -90°) 60fps TikTok HEVC -> upright 1080x1920 60fps (never gepeng 1314x740!)
  const rotatedProbe = parseFfmpegProbe(
    "  Duration: 00:00:15.55, start: 0.000000, bitrate: 5248 kb/s\n" +
      "    Stream #0:0(und): Video: hevc (Main) (hvc1 / 0x31637668), yuv420p(tv, bt709), 1920x1080 [SAR 1:1 DAR 16:9], 5073 kb/s, 60 fps, 60 tbr\n" +
      "    Metadata:\n" +
      "      rotate          : 90\n" +
      "    Side data:\n" +
      "      displaymatrix: rotation of -90.00 degrees\n" +
      "    Stream #0:1(und): Audio: aac (LC) (mp4a / 0x6134706D), 48000 Hz, stereo, fltp, 180 kb/s",
  );
  assert.equal(rotatedProbe.width, 1920);
  assert.equal(rotatedProbe.height, 1080);
  assert.equal(rotatedProbe.rotation, 270);
  const rotatedPlan = computeHdStatusVideoPlan(rotatedProbe);
  assert.equal(rotatedPlan.width, 1080);
  assert.equal(rotatedPlan.height, 1920);
  assert.equal(rotatedPlan.fps, 60);
  assert.equal(rotatedPlan.h264Level, "4.2");
  assert.equal(rotatedPlan.maxrateKbps, null);
  assert.equal(selectH264Level(1080, 1920, 30), "4.1");
  assert.equal(selectH264Level(1080, 1920, 60), "4.2");
  assert.equal(selectH264Level(1440, 2560, 60), "5.1");

  // 3. End-to-end FFmpeg tests: anamorphic 320x320 SAR 3:4 + rotated 320x180 (rotate=90)
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "aiko-hd-status-test-"));
  const inPath = path.join(dir, "anamorphic.mp4");
  const outPath = path.join(dir, "enhanced.mp4");
  const rotInPath = path.join(dir, "rotated.mp4");
  const rotOutPath = path.join(dir, "rotated_hd.mp4");
  const rotNormPath = path.join(dir, "rotated_norm.mp4");
  try {
    await runExec(
      process.env.FFMPEG_PATH || ffmpeg.path,
      [
        "-nostdin", "-y",
        "-f", "lavfi", "-i", "testsrc=duration=1:size=320x320:rate=30,setsar=3/4",
        "-f", "lavfi", "-i", "sine=frequency=440:duration=1",
        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac",
        inPath,
      ],
      { timeout: 30_000, windowsHide: true },
    );
    const inBuf = await fs.readFile(inPath);
    let reportedEta = 0;
    const enhancedBuf = await enhanceVideoForHdStatus(inBuf, {
      onPlanReady: (p) => { reportedEta = p.estimatedSeconds; },
    });
    assert.ok(reportedEta >= 5);
    assert.equal(isMp4FaststartClean(enhancedBuf), true);
    await fs.writeFile(outPath, enhancedBuf);

    const probeFile = async (p: string) => {
      let stderr = "";
      try {
        await runExec(process.env.FFMPEG_PATH || ffmpeg.path, ["-hide_banner", "-nostdin", "-i", p], {
          timeout: 15_000,
          windowsHide: true,
        });
      } catch (e: any) {
        stderr = String(e?.stderr || "");
      }
      return parseFfmpegProbe(stderr);
    };

    const outProbe = await probeFile(outPath);
    assert.equal(outProbe.videoCodec, "h264");
    assert.equal(outProbe.pixelFormat, "yuv420p");
    assert.equal(outProbe.sarNum, 1);
    assert.equal(outProbe.sarDen, 1);
    // 3:4 aspect ratio preserved with short side >= 720 (720x960)
    assert.equal(outProbe.width, 720);
    assert.equal(outProbe.height, 960);
    assert.equal(outProbe.audioCodec, "aac");

    // Rotated 320x180 (tkhd displaymatrix 90°) -> must bake into upright portrait (720x1280 for HD Status, 180x320 for normalizeVideoForWhatsApp)
    const rotBasePath = path.join(dir, "rotated_base.mp4");
    await runExec(
      process.env.FFMPEG_PATH || ffmpeg.path,
      [
        "-nostdin", "-y",
        "-f", "lavfi", "-i", "testsrc=duration=1:size=320x180:rate=30",
        "-f", "lavfi", "-i", "sine=frequency=440:duration=1",
        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac",
        rotBasePath,
      ],
      { timeout: 30_000, windowsHide: true },
    );
    await runExec(
      process.env.FFMPEG_PATH || ffmpeg.path,
      [
        "-nostdin", "-y",
        "-i", rotBasePath,
        "-c", "copy",
        "-metadata:s:v:0", "rotate=90",
        rotInPath,
      ],
      { timeout: 15_000, windowsHide: true },
    );
    const rotSrcProbe = await probeFile(rotInPath);
    assert.ok(rotSrcProbe.rotation === 90 || rotSrcProbe.rotation === 270, `Expected quarter-turn rotation on fixture, got ${rotSrcProbe.rotation}`);
    const rotInBuf = await fs.readFile(rotInPath);

    const rotHdBuf = await enhanceVideoForHdStatus(rotInBuf);
    assert.equal(isMp4FaststartClean(rotHdBuf), true);
    await fs.writeFile(rotOutPath, rotHdBuf);
    const rotHdProbe = await probeFile(rotOutPath);
    assert.equal(rotHdProbe.width, 720);
    assert.equal(rotHdProbe.height, 1280);
    assert.equal(rotHdProbe.rotation, 0);

    const rotNormBuf = await normalizeVideoForWhatsApp(rotInBuf);
    assert.equal(isMp4FaststartClean(rotNormBuf), true);
    await fs.writeFile(rotNormPath, rotNormBuf);
    const rotNormProbe = await probeFile(rotNormPath);
    assert.equal(rotNormProbe.width, 180);
    assert.equal(rotNormProbe.height, 320);
    assert.equal(rotNormProbe.rotation, 0);
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});


test("HD Status keeps compatible 1080p60 video bitstreams instead of re-encoding", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "aiko-hd-copy-"));
  const input = path.join(directory, "input.mp4");
  const output = path.join(directory, "output.mp4");
  const binary = process.env.FFMPEG_PATH || ffmpeg.path;
  try {
    await runExec(binary, [
      "-nostdin", "-y", "-f", "lavfi", "-i", "color=c=blue:size=1080x1920:rate=60:duration=1",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", input,
    ], {timeout:30000, windowsHide:true});
    const bytes = await fs.readFile(input);
    let eta = 0;
    const result = await enhanceVideoForHdStatus(bytes, {
      onPlanReady: plan => {
        assert.equal(plan.width, 1080);
        assert.equal(plan.height, 1920);
        assert.equal(plan.fps, 60);
        eta = plan.estimatedSeconds;
      },
    });
    await fs.writeFile(output, result);
    assert.ok(eta <= 10);
    assert.equal(isMp4FaststartClean(result), true);
    async function videoHash(file: string) {
      const {stdout} = await runExec(binary, [
        "-nostdin", "-i", file, "-map", "0:v:0", "-c:v", "copy", "-f", "hash", "-hash", "sha256", "-",
      ], {timeout:15000, windowsHide:true});
      return stdout.trim();
    }
    assert.equal(await videoHash(input), await videoHash(output));
  } finally {
    await fs.rm(directory, {recursive:true, force:true});
  }
});
