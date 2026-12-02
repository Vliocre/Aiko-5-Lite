import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, unlinkSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { WASocket } from "@whiskeysockets/baileys";
import { Database } from "../src/db/database";
import { OwnerCheckin, recordOwnerActivity } from "../src/bot/owner-checkin";
import { setupRouter } from "../src/bot/router";

const OWNER = "6281234567890@s.whatsapp.net";
const STATE = "owner-checkin:" + OWNER;
const HOUR = 3600000;
const START = Date.UTC(2026, 9, 17);

async function withConfig(run: () => Promise<void>) {
  const previous = {OWNER_NUMBER: process.env.OWNER_NUMBER,
    OWNER_CHECKIN_ENABLED: process.env.OWNER_CHECKIN_ENABLED,
    OWNER_CHECKIN_HOURS: process.env.OWNER_CHECKIN_HOURS};
  process.env.OWNER_NUMBER = OWNER;
  process.env.OWNER_CHECKIN_ENABLED = "true";
  process.env.OWNER_CHECKIN_HOURS = "5";
  try { await run(); } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
}

function fixture(db = new Database(":memory:")) {
  const messages: {jid: string; text: string}[] = [];
  let connected = true;
  let fail = false;
  let attempts = 0;
  const sock = {
    user: {id: "6281111111111@s.whatsapp.net"},
    sendMessage: async (jid: string, payload: {text: string}) => {
      attempts++;
      if (fail) throw new Error("offline");
      messages.push({jid, text: payload.text});
    },
  } as unknown as WASocket;
  const socket = () => connected ? sock : null;
  return {db, messages, sock, socket, scheduler: new OwnerCheckin(db, socket),
    connected: (value: boolean) => {connected = value;},
    fail: (value: boolean) => {fail = value;}, attempts: () => attempts};
}

test("one private check-in after five hours, no repeat until a fresh owner interaction", async () => withConfig(async () => {
  const f = fixture();
  try {
    await f.scheduler.tick(START + 10 * HOUR);
    recordOwnerActivity(f.db, "6289999999999@s.whatsapp.net", START);
    assert.equal(f.db.getSetting(STATE, null), null);
    recordOwnerActivity(f.db, OWNER, START, "owner@lid");
    await f.scheduler.tick(START + 5 * HOUR - 1);
    assert.equal(f.messages.length, 0);
    await Promise.all([f.scheduler.tick(START + 5 * HOUR), f.scheduler.tick(START + 5 * HOUR)]);
    assert.equal(f.messages.length, 1);
    assert.equal(f.messages[0].jid, OWNER);
    assert.ok(f.messages[0].text.length < 150);
    assert.deepEqual(f.db.getHistory("owner@lid"), [{role: "assistant", content: f.messages[0].text}]);
    assert.equal(f.db.getTotalTokensUsed(), 0);
    await new OwnerCheckin(f.db, f.socket).tick(START + 20 * HOUR);
    assert.equal(f.messages.length, 1);
    recordOwnerActivity(f.db, OWNER, START + 21 * HOUR);
    recordOwnerActivity(f.db, OWNER, START); // Delayed messages cannot move the clock back.
    await f.scheduler.tick(START + 26 * HOUR);
    assert.equal(f.messages.length, 2);
  } finally {f.db.close();}
}));

test("offline, switches, owner changes and sending failures do not consume the pending check-in", async () => withConfig(async () => {
  const f = fixture();
  const due = START + 5 * HOUR;
  try {
    recordOwnerActivity(f.db, OWNER, START);
    f.connected(false);
    await f.scheduler.tick(due);
    f.connected(true);
    process.env.OWNER_CHECKIN_ENABLED = "false";
    await f.scheduler.tick(due);
    process.env.OWNER_CHECKIN_ENABLED = "true";
    f.db.setSetting("features", {privateChat: false});
    await f.scheduler.tick(due);
    f.db.setSetting("features", {aiChat: false});
    await f.scheduler.tick(due);
    f.db.setSetting("features", {});
    process.env.OWNER_NUMBER = "6289999999999";
    await f.scheduler.tick(due);
    process.env.OWNER_NUMBER = OWNER;
    f.sock.user!.id = OWNER;
    await f.scheduler.tick(due);
    f.sock.user!.id = "6281111111111@s.whatsapp.net";
    assert.equal(f.attempts(), 0);
    f.fail(true);
    await f.scheduler.tick(due);
    assert.equal(f.attempts(), 1);
    await f.scheduler.tick(due + 60000);
    assert.equal(f.attempts(), 1);
    f.fail(false);
    await f.scheduler.tick(due + 5 * 60000);
    assert.equal(f.messages.length, 1);
    await f.scheduler.tick(due + HOUR);
    assert.equal(f.messages.length, 1);
  } finally {f.db.close();}
}));

test("check-in interval is configurable and incoming activity during send keeps its new timer", async () => withConfig(async () => {
  const f = fixture();
  try {
    process.env.OWNER_CHECKIN_HOURS = "2";
    recordOwnerActivity(f.db, OWNER, START);
    await f.scheduler.tick(START + 2 * HOUR - 1);
    assert.equal(f.messages.length, 0);
    f.sock.sendMessage = (async () => {
      recordOwnerActivity(f.db, OWNER, START + 2 * HOUR);
    }) as WASocket["sendMessage"];
    await f.scheduler.tick(START + 2 * HOUR);
    const state = f.db.getSetting<any>(STATE, null);
    assert.equal(state.lastActivity, START + 2 * HOUR);
    assert.equal(state.notifiedFor, 0);
  } finally {f.db.close();}
}));

test("SQLite restart preserves due time and successful notification status", async () => withConfig(async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "aiko-checkin-"));
  const filename = path.join(directory, "checkin.db");
  let db = new Database(filename);
  try {
    recordOwnerActivity(db, OWNER, START);
    db.close();
    db = new Database(filename);
    const f = fixture(db);
    await f.scheduler.tick(START + 5 * HOUR);
    assert.equal(f.messages.length, 1);
    db.close();
    db = new Database(filename);
    const restarted = fixture(db);
    await restarted.scheduler.tick(START + 20 * HOUR);
    assert.equal(restarted.messages.length, 0);
  } finally {
    db.close();
    for (const file of readdirSync(directory)) unlinkSync(path.join(directory, file));
    rmdirSync(directory);
  }
}));

test("router counts owner private chats and addressed group messages, never other senders or ordinary group talk", async () => withConfig(async () => {
  const db = new Database(":memory:");
  db.updateGroupSettings("test@g.us", {name: "Test"});
  db.setSetting("features", {aiChat: false});
  let handler: (packet: any) => Promise<void> = async () => {};
  const sock = {
    user: {id: "6281111111111@s.whatsapp.net", lid: "bot@lid"},
    ev: {on: (_event: string, callback: typeof handler) => {handler = callback;}},
    groupMetadata: async () => ({participants: [{id: "owner@lid", jid: OWNER}]}),
    sendMessage: async () => {},
  } as unknown as WASocket;
  setupRouter(sock, db);
  let timestamp = Math.floor(Date.now() / 1000) - 100;
  async function send(chatId: string, participant: string, text: string, contextInfo?: any, keyAliases = {}) {
    timestamp++;
    await handler({type: "notify", messages: [{
      key: {remoteJid: chatId, participant, ...keyAliases}, messageTimestamp: timestamp,
      message: {extendedTextMessage: {text, contextInfo}},
    }]});
    return timestamp * 1000;
  }
  try {
    const first = await send(OWNER, "", "hai");
    assert.equal(db.getSetting<any>(STATE, null).lastActivity, first);
    await send("test@g.us", "owner@lid", "ngobrol sama teman");
    await send("test@g.us", "other@lid", "aiko hai");
    assert.equal(db.getSetting<any>(STATE, null).lastActivity, first);
    const mention = await send("test@g.us", "owner@lid", "hai", {mentionedJid: ["bot@lid"]});
    assert.equal(db.getSetting<any>(STATE, null).lastActivity, mention);
    const reply = await send("test@g.us", "owner@lid", "iya", {participant: "bot@lid", quotedMessage: {conversation: "hai"}});
    assert.equal(db.getSetting<any>(STATE, null).lastActivity, reply);
    const command = await send("test@g.us", "owner@lid", ".aiko");
    assert.equal(db.getSetting<any>(STATE, null).lastActivity, command);
    const privateLid = await send("owner@lid", "", "hai lagi", undefined, {senderPn: OWNER});
    assert.equal(db.getSetting<any>(STATE, null).lastActivity, privateLid);
    assert.equal(db.getSetting<any>(STATE, null).privateChatKey, "owner@lid");
  } finally {db.close();}
}));
