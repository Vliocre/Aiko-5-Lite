import test from "node:test";
import assert from "node:assert/strict";
import { WASocket } from "@whiskeysockets/baileys";
import { Database } from "../src/db/database";
import { setupRouter } from "../src/bot/router";
import {
  completeHdQualityReport,
  listHdQualityReports,
  rememberHdStatusResult,
  saveHdQualityReport,
} from "../src/bot/hd-report";

test("text reports reach owner and done privately notifies the reporter, with retry on failure", async t => {
  const oldOwner = process.env.OWNER_NUMBER;
  process.env.OWNER_NUMBER = "6281111111111";
  const owner = "6281111111111@s.whatsapp.net";
  const reporter = "6282222222222@s.whatsapp.net";
  const group = "report-test@g.us";
  const db = new Database(":memory:");
  t.after(() => {
    db.close();
    if (oldOwner === undefined) delete process.env.OWNER_NUMBER;
    else process.env.OWNER_NUMBER = oldOwner;
  });
  db.setSetting("features:owner_only", false);
  db.updateGroupSettings(group, { name: "Grup Laporan" });
  const sent: Array<{ jid: string; text: string }> = [];
  let failPrivateMessage = false;
  let handler: (event: any) => Promise<void> = async () => {};
  const sock = {
    user: { id: "6283333333333@s.whatsapp.net" },
    ev: { on: (_event: string, fn: typeof handler) => { handler = fn; } },
    groupMetadata: async () => ({ participants: [
      { id: reporter }, { id: owner, admin: "admin" },
      { id: "6283333333333@s.whatsapp.net", admin: "admin" },
    ] }),
    sendMessage: async (jid: string, payload: {text?: string}) => {
      if (failPrivateMessage && jid === reporter) throw new Error("DM unavailable");
      if (payload.text) sent.push({jid, text: payload.text});
    },
    sendPresenceUpdate: async () => {},
    readMessages: async () => {},
  } as unknown as WASocket;
  setupRouter(sock, db);
  let sequence = 0;
  async function send(text: string, user = reporter) {
    await handler({ type: "notify", messages: [{
      key: { remoteJid: group, participant: user, id: String(++sequence) },
      pushName: user === owner ? "Owner" : "Dina",
      message: { conversation: text },
    }] });
  }
  rememberHdStatusResult(db, {
    chatId: group, senderId: reporter, messageId: "old-video", command: ".sw",
    platform: "tiktok", sourceUrl: "https://www.tiktok.com/@user/video/1234567890123456789",
  });
  await send(".report stiker audio gagal difavoritkan");
  const first = listHdQualityReports(db)[0];
  assert.equal(first.command, ".report");
  assert.equal(first.note, "stiker audio gagal difavoritkan");
  assert.equal(first.sourceUrl, undefined);
  assert.equal(first.reporterId, reporter);
  assert.ok(sent.some(item => item.jid === owner && /Laporan Masalah Aiko/.test(item.text)));
  await send(".report pengingat tidak terkirim");
  assert.equal(listHdQualityReports(db).length, 2);
  await send(".report pengingat tidak terkirim");
  assert.equal(listHdQualityReports(db).length, 2);
  await send(`.reports done ${first.id}`);
  assert.equal(listHdQualityReports(db).length, 2);
  assert.ok(!sent.some(item => item.jid === reporter));
  await send(`.reports done ${first.id}`, owner);
  assert.equal(listHdQualityReports(db).length, 1);
  assert.ok(sent.some(item => item.jid === reporter && item.text.includes("#RPT-" + first.id) && item.text.includes(first.note!)));
  const noticeCount = sent.filter(item => item.jid === reporter).length;
  await send(`.reports done ${first.id}`, owner);
  assert.equal(sent.filter(item => item.jid === reporter).length, noticeCount);
  const second = listHdQualityReports(db)[0];
  failPrivateMessage = true;
  await send(`.reports done ${second.id}`, owner);
  assert.equal(listHdQualityReports(db).length, 1);
  assert.ok(sent.some(item => item.jid === group && /Laporan tetap tersimpan/.test(item.text)));
  failPrivateMessage = false;
  await send(`.reports done #RPT-${second.id}`, owner);
  assert.equal(listHdQualityReports(db).length, 0);
  await send(".report");
  assert.equal(listHdQualityReports(db)[0].command, ".sw");
  const count = listHdQualityReports(db).length;
  await send(".report " + "a".repeat(2001));
  assert.equal(listHdQualityReports(db).length, count);
});

test("concurrent completion only sends one notice and failed sends keep legacy reports retryable", async () => {
  const db = new Database(":memory:");
  try {
    const saved = saveHdQualityReport(db, {
      reporterId: "6282222222222@s.whatsapp.net", reporterName: "Dina",
      chatId: "group@g.us", chatLabel: "Grup", command: ".sw", platform: "upload",
    });
    assert.equal(saved.status, "saved");
    const id = listHdQualityReports(db)[0].id;
    await assert.rejects(completeHdQualityReport(db, id, async () => { throw new Error("offline"); }));
    assert.equal(listHdQualityReports(db).length, 1);
    let finish!: () => void;
    let notices = 0;
    const pending = completeHdQualityReport(db, id, async () => {
      notices++;
      await new Promise<void>(resolve => { finish = resolve; });
    });
    assert.equal(await completeHdQualityReport(db, id, async () => { notices++; }), "in_progress");
    finish();
    assert.equal(await pending, "completed");
    assert.equal(notices, 1);
    assert.equal(listHdQualityReports(db).length, 0);
  } finally { db.close(); }
});
