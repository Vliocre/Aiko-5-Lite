import test from "node:test";
import assert from "node:assert/strict";
import { WASocket } from "@whiskeysockets/baileys";
import { Database } from "../src/db/database";
import { GroupSuspensionScheduler, suspendWarnMember } from "../src/bot/group-suspension";

test("warn suspension announces before kick and adds once after 24 hours", async () => {
  const db = new Database(":memory:");
  const group = "suspension@g.us";
  const user = "628123456789@s.whatsapp.net";
  db.updateGroupSettings(group, { name: "Testing" });
  const calls: string[] = [];
  let present = true;
  const sock = {
    sendMessage: async (_jid: string, body: { text: string }) => { calls.push(body.text); },
    groupMetadata: async () => ({ subject: "Testing", participants: present ? [{ id: user }] : [] }),
    groupParticipantsUpdate: async (_jid: string, _users: string[], action: string) => {
      calls.push(action);
      present = action === "add";
      return [{ status: "200" }];
    },
  } as unknown as WASocket;
  try {
    const start = Date.now();
    db.incrementWarn(user, group);
    await suspendWarnMember(sock, db, group, user);
    assert.match(calls[0], /Hukuman 1 hari/);
    assert.match(calls[0], /Jadwal masuk kembali:.*WIB/);
    assert.equal(calls[1], "remove");
    const rows = db.getSetting<{ returnAt: number }[]>("moderation:suspensions:" + group, []);
    assert.ok(rows[0].returnAt >= start + 24 * 60 * 60_000);
    assert.equal(db.getWarnCount(user, group), 0);
    const resumed = new GroupSuspensionScheduler(db, () => sock);
    await resumed.tick(rows[0].returnAt - 1);
    assert.equal(calls.length, 2);
    await resumed.tick(rows[0].returnAt);
    assert.equal(calls[2], "add");
    await resumed.tick(rows[0].returnAt + 60_000);
    assert.equal(calls.length, 3);
  } finally { db.close(); }
});

test("rejected kick retains warn and cancels automatic return", async () => {
  const db = new Database(":memory:");
  const user = "628123456789@s.whatsapp.net";
  const sock = {
    sendMessage: async () => {},
    groupParticipantsUpdate: async () => [{ status: "403" }],
  } as unknown as WASocket;
  try {
    db.incrementWarn(user, "g@g.us");
    await assert.rejects(suspendWarnMember(sock, db, "g@g.us", user), /menolak/);
    assert.equal(db.getWarnCount(user, "g@g.us"), 1);
    assert.deepEqual(db.getSetting("moderation:suspensions:g@g.us", []), []);
  } finally { db.close(); }
});

test("privacy-restricted member receives one invitation after sentence expires", async () => {
  const db = new Database(":memory:");
  const group = "privacy@g.us";
  const user = "628123456789@s.whatsapp.net";
  db.updateGroupSettings(group, { name: "Testing" });
  db.setSetting("moderation:suspensions:" + group, [{
    userId: user, phone: user, returnAt: 100, retryAt: 100, phase: "waiting",
  }]);
  const sent: string[] = [];
  const sock = {
    groupMetadata: async () => ({ subject: "Testing", participants: [] }),
    groupParticipantsUpdate: async () => [{ status: "403" }],
    groupInviteCode: async () => "test-invite",
    sendMessage: async (jid: string, body: { text: string }) => {
      assert.equal(jid, user);
      sent.push(body.text);
    },
  } as unknown as WASocket;
  try {
    const scheduler = new GroupSuspensionScheduler(db, () => sock);
    await scheduler.tick(99);
    assert.equal(sent.length, 0);
    await scheduler.tick(100);
    await scheduler.tick(200);
    assert.equal(sent.length, 1);
    assert.match(sent[0], /https:\/\/chat.whatsapp.com\/test-invite/);
  } finally { db.close(); }
});
