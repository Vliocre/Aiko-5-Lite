import { test } from "node:test";
import assert from "node:assert/strict";
import { WASocket } from "@whiskeysockets/baileys";
import { Database } from "../src/db/database";
import {
  analyzeUserMood,
  detectCurhatOrMoodIntent,
  formatMoodDiaryForPrompt,
  formatWeeklyMoodReport,
  recordMoodAndBuildReply,
} from "../src/ai/mood-diary";
import { buildSystemPrompt } from "../src/ai/deepseek";
import { setupRouter } from "../src/bot/router";

test("Database user mood & diary operations: add, get history, delete, clear", () => {
  const db = new Database(":memory:");
  try {
    const user = "628123456789@s.whatsapp.net";
    const id1 = db.addUserMood(user, "Sedih & Berat", 1, "Hari ini rasanya gagal dan sedih");
    const id2 = db.addUserMood(user, "Lelah & Cemas", 2, "Capek banget banyak tugas kampus");
    const id3 = db.addUserMood(user, "Sangat Bahagia", 5, "Bahagia banget hari ini lulus sidang!");

    assert.ok(id1 > 0);
    assert.ok(id2 > id1);
    assert.ok(id3 > id2);

    const history = db.getUserMoodHistory(user, 7, 10);
    assert.equal(history.length, 3);
    assert.equal(history[0].moodLabel, "Sangat Bahagia");
    assert.equal(history[0].moodScore, 5);
    assert.equal(history[2].moodScore, 1);

    const deleted = db.deleteUserMood(user, id2);
    assert.equal(deleted, true);
    assert.equal(db.getUserMoodHistory(user, 7, 10).length, 2);

    const cleared = db.clearUserMoods(user);
    assert.equal(cleared, 2);
    assert.equal(db.getUserMoodHistory(user, 7, 10).length, 0);
  } finally {
    db.close();
  }
});

test("analyzeUserMood classifies 5 emotional tiers with empathy and motivation", () => {
  const sad = analyzeUserMood("aku lagi sedih banget dan pengen nangis");
  assert.equal(sad.score, 1);
  assert.equal(sad.label, "Sedih & Berat");
  assert.ok(sad.encouragement.includes("Aiko"));

  const tired = analyzeUserMood("hari ini capek dan overthinking terus");
  assert.equal(tired.score, 2);
  assert.equal(tired.label, "Lelah & Cemas");

  const neutral = analyzeUserMood("hari ini berjalan seperti biasanya");
  assert.equal(neutral.score, 3);
  assert.equal(neutral.label, "Biasa & Netral");

  const good = analyzeUserMood("hari ini perasaan aku tenang dan nyaman");
  assert.equal(good.score, 4);
  assert.equal(good.label, "Senang & Tenang");

  const great = analyzeUserMood("aku bahagia banget hari ini berhasil menang lomba!");
  assert.equal(great.score, 5);
  assert.equal(great.label, "Sangat Bahagia");
});

test("detectCurhatOrMoodIntent detects natural venting while ignoring short casual chat", () => {
  const c1 = detectCurhatOrMoodIntent("Aiko aku mau curhat soal masalah kerjaan hari ini yang bikin capek");
  assert.equal(c1.isCurhat, true);
  assert.equal(c1.moodScore, 2);

  const c2 = detectCurhatOrMoodIntent("hari ini aku sedih banget karena kecewa");
  assert.equal(c2.isCurhat, true);
  assert.equal(c2.moodScore, 1);

  const c3 = detectCurhatOrMoodIntent("halo aiko lagi ngapain?");
  assert.equal(c3.isCurhat, false);
});

test("formatWeeklyMoodReport calculates weekly average, visual bar, dominant mood, and trend", () => {
  const db = new Database(":memory:");
  try {
    const user = "628111@s.whatsapp.net";
    const emptyReport = formatWeeklyMoodReport([]);
    assert.ok(emptyReport.includes("Belum ada catatan suasana hati"));

    recordMoodAndBuildReply(db, user, "kemarin rasanya sedih dan kecewa", "curhat");
    recordMoodAndBuildReply(db, user, "hari ini udah mulai tenang dan lega", "diary");
    recordMoodAndBuildReply(db, user, "sore ini bahagia banget dapet kabar baik!", "mood");

    const history = db.getUserMoodHistory(user, 7, 30);
    const report = formatWeeklyMoodReport(history);
    assert.ok(report.includes("REKAP MOOD & JURNAL 7 HARI"));
    assert.ok(report.includes("Total Catatan: *3 jurnal*"));
    assert.ok(report.includes("3.3 / 5.0"));
    assert.ok(report.includes("Membaik & Lebih Positif"));
  } finally {
    db.close();
  }
});

test("buildSystemPrompt injects mood diary context and activates curhat empathetic mode", () => {
  const db = new Database(":memory:");
  try {
    const user = "628111@s.whatsapp.net";
    db.addUserMood(user, "Lelah & Cemas", 2, "Banyak deadline menumpuk");
    const history = db.getUserMoodHistory(user, 7, 5);

    const promptBlock = formatMoodDiaryForPrompt(history, true);
    assert.ok(promptBlock.includes("MODE TEMAN CURHAT AKTIF"));
    assert.ok(promptBlock.includes("Banyak deadline menumpuk"));

    const fullPrompt = buildSystemPrompt(
      db.getPersonaConfig(),
      db.getMoodState(),
      false,
      new Date(),
      [],
      history,
      true,
    );
    assert.ok(fullPrompt.includes("KONTEKS SUASANA HATI & JURNAL CURHAT PENGGUNA"));
    assert.ok(fullPrompt.includes("MODE TEMAN CURHAT AKTIF"));
  } finally {
    db.close();
  }
});

test("Router handles .curhat, .diary, .mood, .moodku, and .hapusmood commands", async () => {
  const db = new Database(":memory:");
  try {
    let handler: (packet: any) => Promise<void> = async () => {};
    const texts: string[] = [];
    const socket = {
      user: { id: "6281111111111@s.whatsapp.net" },
      ev: { on: (_name: string, cb: typeof handler) => { handler = cb; } },
      sendMessage: async (_id: string, message: { text: string }) => {
        texts.push(message.text);
      },
    } as unknown as WASocket;

    setupRouter(socket, db, undefined, async () => {
      throw new Error("Commands must not invoke AI");
    });

    const send = async (text: string) => {
      await handler({
        type: "notify",
        messages: [
          {
            key: { remoteJid: "6282222222222@s.whatsapp.net" },
            pushName: "User",
            message: { conversation: text },
          },
        ],
      });
      return texts.at(-1)!;
    };

    const curhatReply = await send(".curhat hari ini aku capek banget banyak kerjaan");
    assert.match(curhatReply, /TEMAN CURHAT AIKO/);
    assert.match(curhatReply, /Lelah & Cemas/);
    assert.match(curhatReply, /Pesan Empati Aiko/);

    const diaryReply = await send(".diary malam ini akhirnya selesai semua dan rasanya tenang");
    assert.match(diaryReply, /CATATAN JURNAL HARIAN/);
    assert.match(diaryReply, /Senang & Tenang/);

    const moodReport = await send(".moodku");
    assert.match(moodReport, /REKAP MOOD & JURNAL 7 HARI/);
    assert.match(moodReport, /Total Catatan: \*2 jurnal\*/);

    const delReply = await send(".hapusmood 1");
    assert.match(delReply, /berhasil dihapus/);
  } finally {
    db.close();
  }
});

