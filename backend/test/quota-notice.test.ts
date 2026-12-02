import test from "node:test";
import assert from "node:assert/strict";
import { WASocket } from "@whiskeysockets/baileys";
import { Database } from "../src/db/database";
import { setupRouter } from "../src/bot/router";
import { formatGroupLeaderboardMessage, recordGroupActivity, setGroupQuotaEnabled } from "../src/bot/group-activity";

test("quota notice stays silent across router restarts and renews on the next quota day", async () => {
  const db = new Database(":memory:");
  db.updateGroupSettings("test@g.us", {name: "Test"});
  setGroupQuotaEnabled(db, "test@g.us", true);
  const messages: any[] = [];
  let handler: (packet: any) => Promise<void> = async () => {};
  const sock = {
    user: {id: "6281111111111@s.whatsapp.net"},
    ev: {on: (_: string, fn: typeof handler) => {handler = fn;}},
    groupMetadata: async () => ({participants: [{id: "6289999999999@s.whatsapp.net"}]}),
    sendMessage: async (_: string, content: any) => {messages.push(content);},
  } as unknown as WASocket;
  let serial = 0;
  // A rank-zero member has no media quota, so a valid media request reaches denial.
  const sendMedia = async () => handler({type: "notify", messages: [{
    key: {remoteJid: "test@g.us", participant: "6289999999999@s.whatsapp.net", id: String(++serial)},
    message: {imageMessage: {caption: ".s", mimetype: "image/jpeg", url: "unused"}},
  }]});
  try {
    setupRouter(sock, db);
    await sendMedia();
    assert.equal(messages.length, 1);
    assert.match(messages[0].text, /kuota|Rank/i);
    await sendMedia();
    assert.equal(messages.length, 1);
    setupRouter(sock, db);
    await sendMedia();
    assert.equal(messages.length, 1);
    db.setSetting("quota-notice:test@g.us:6289999999999@s.whatsapp.net:media", "2000-01-01");
    await sendMedia();
    assert.equal(messages.length, 2);
  } finally { db.close(); }
});

test("leaderboard contains display names and no mentions", () => {
  const db = new Database(":memory:");
  try {
    recordGroupActivity(db, {groupId: "test@g.us", userId: "6289999999999@s.whatsapp.net",
      displayName: "Budi", isAdmin: false, messageText: "Halo semuanya", nowMs: Date.now()});
    const board = formatGroupLeaderboardMessage(db, {groupId: "test@g.us",
      requesterUserId: "6289999999999@s.whatsapp.net", requesterIsAdmin: false, scope: "all"});
    assert.match(board.text, /Budi/);
    assert.doesNotMatch(board.text, /@|6289999999999/);
    assert.deepEqual(board.mentions, []);
  } finally { db.close(); }
});
