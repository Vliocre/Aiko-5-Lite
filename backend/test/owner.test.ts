import { test } from "node:test";
import assert from "node:assert/strict";
import { WASocket } from "@whiskeysockets/baileys";
import { isOwner, isOwnerOnlyMode, isAllowedChatSender, ownerJid, senderPhone } from "../src/bot/owner";
import { setupRouter } from "../src/bot/router";
import { buildSystemPrompt } from "../src/ai/deepseek";
import { Database } from "../src/db/database";

test("restricted group access follows current admin roles and remains scoped to the group", async () => {
  const previous = process.env.OWNER_ONLY_MODE;
  process.env.OWNER_ONLY_MODE = "true";
  const db = new Database(":memory:");
  db.updateGroupSettings("admins@g.us", {name: "Admins"});
  db.updateGroupSettings("other@g.us", {name: "Other"});
  let role: string | null = "admin";
  let offline = false;
  let handler: (packet: any) => Promise<void> = async () => {};
  const replies: any[] = [];
  let aiCalls = 0;
  const sock = {
    user: {id: "6281111111111@s.whatsapp.net"},
    ev: {on: (_: string, fn: typeof handler) => {handler = fn;}},
    groupMetadata: async (id: string) => {
      if (offline) throw new Error("offline");
      return {participants: [{id: "admin@lid", jid: "6288888888888@s.whatsapp.net", admin: id === "admins@g.us" ? role : null}]};
    },
    sendMessage: async (_: string, value: any) => {replies.push(value);},
    sendPresenceUpdate: async () => {},
  } as unknown as WASocket;
  setupRouter(sock, db, undefined, async () => {
    aiCalls++;
    return {reply: "Halo!", mood_change: 0, affection_change: 0, expression: "happy"};
  });
  let serial = 0;
  const send = async (text: string, chatId = "admins@g.us") => {
    const before = replies.length;
    await handler({type: "notify", messages: [{
      key: {id: String(++serial), remoteJid: chatId, participant: "admin@lid"},
      message: {extendedTextMessage: {text, contextInfo: {mentionedJid: ["6281111111111@s.whatsapp.net"]}}},
    }]});
    return replies.length > before ? replies.at(-1) : undefined;
  };
  try {
    assert.match((await send(".ping")).text, /Pong/);
    await send("Halo Aiko");
    assert.equal(aiCalls, 1);
    assert.match((await send(".aichat off")).text, /dimatikan/);
    assert.equal(db.getGroupSettings("admins@g.us").aiChatEnabled, false);
    assert.equal(db.getGroupSettings("other@g.us").aiChatEnabled, true);
    await send("Halo Aiko");
    await send(".vn Halo");
    assert.equal(aiCalls, 1, "disabled group must not spend tokens on text or voice");
    assert.match((await send(".ping")).text, /Pong/);
    await send(".aichat invalid");
    assert.equal(db.getGroupSettings("admins@g.us").aiChatEnabled, false);
    await send(".aichat on", "6288888888877@s.whatsapp.net");
    assert.equal(db.getGroupSettings("admins@g.us").aiChatEnabled, false);
    await send(".aichat on");
    assert.equal(db.getGroupSettings("admins@g.us").aiChatEnabled, true);
    assert.equal(await send(".owneronly off"), undefined);
    assert.equal(await send(".ping", "other@g.us"), undefined);
    assert.match((await send(".ping", "6288888888888@s.whatsapp.net")).text, /privat/);
    role = "superadmin";
    assert.match((await send(".ping")).text, /Pong/);
    role = null;
    await send(".aichat off");
    assert.equal(db.getGroupSettings("admins@g.us").aiChatEnabled, true);
    assert.equal(await send(".ping"), undefined);
    role = "admin";
    offline = true;
    assert.equal(await send(".ping"), undefined);
    assert.equal(aiCalls, 1);
  } finally {
    if (previous === undefined) delete process.env.OWNER_ONLY_MODE;
    else process.env.OWNER_ONLY_MODE = previous;
    db.close();
  }
});

test("owner phone normalization rejects placeholders and does not confuse LIDs with phone numbers", () => {
  const previous = process.env.OWNER_NUMBER;
  try {
    process.env.OWNER_NUMBER = "+62 812-3456-7890";
    assert.equal(ownerJid(), "6281234567890@s.whatsapp.net");
    assert.equal(ownerJid("081234567890"), ownerJid());
    assert.equal(ownerJid("6281234567890@s.whatsapp.net"), ownerJid());
    assert.equal(ownerJid("628xxxxxxxxxx@s.whatsapp.net"), undefined);
    assert.equal(ownerJid("6281234567890@lid"), undefined);
    assert.equal(isOwner("6281234567890:4@s.whatsapp.net"), true);
    assert.equal(isOwner("6281234567890@lid"), false);
    assert.equal(isOwner("6281234567891@s.whatsapp.net"), false);
    assert.equal(isOwner("mobile-owner"), false);
  } finally {
    if (previous === undefined) delete process.env.OWNER_NUMBER;
    else process.env.OWNER_NUMBER = previous;
  }
});

test("owner LID recognition correctly authenticates owner with privacy LID", async () => {
  const prevNumber = process.env.OWNER_NUMBER;
  const prevLid = process.env.OWNER_LID;
  try {
    process.env.OWNER_NUMBER = "6281234567890";
    process.env.OWNER_LID = "193295556829190@lid";
    assert.equal(isOwner("193295556829190@lid"), true);
    assert.equal(isOwner("193295556829190:1@lid"), true);
    assert.equal(isOwner("999999999999999@lid"), false);

    const socket = {} as unknown as WASocket;
    assert.equal(
      await senderPhone(socket, "193295556829190@lid"),
      "6281234567890@s.whatsapp.net",
    );
  } finally {
    if (prevNumber === undefined) delete process.env.OWNER_NUMBER;
    else process.env.OWNER_NUMBER = prevNumber;
    if (prevLid === undefined) delete process.env.OWNER_LID;
    else process.env.OWNER_LID = prevLid;
  }
});

test("sender identity resolves server phone aliases and group LIDs, with unresolved identities unchanged", async () => {
  const socket = {
    groupMetadata: async () => ({participants: [
      {id: "998877@lid", jid: "6281234567890@s.whatsapp.net"},
      {id: "112233@lid", jid: "6289999999999@s.whatsapp.net"},
    ]}),
  } as unknown as WASocket;
  assert.equal(await senderPhone(socket, "998877:2@lid", "test@g.us"), "6281234567890@s.whatsapp.net");
  assert.equal(await senderPhone(socket, "112233@lid", "test@g.us"), "6289999999999@s.whatsapp.net");
  assert.equal(await senderPhone(socket, "998877@lid", undefined, "6281234567890@s.whatsapp.net"), "6281234567890@s.whatsapp.net");
  assert.equal(await senderPhone(socket, "123456@lid", "test@g.us"), "123456@lid");
  assert.equal(await senderPhone(socket, "123456@lid", undefined, "6281234567890@lid"), "123456@lid");
  const offline = {groupMetadata: async () => {throw new Error("offline");}} as unknown as WASocket;
  assert.equal(await senderPhone(offline, "998877@lid", "test@g.us"), "998877@lid");
});

test("private LID lookup trusts only approved server pairs and refreshes after configuration changes", async () => {
  const previous = process.env.ALLOWED_CHAT_NUMBERS;
  let lookups = 0;
  const socket = {
    onWhatsApp: async (...phones: string[]) => {
      lookups++;
      assert.deepEqual(phones, [lookups === 1 ? "6281111222233@s.whatsapp.net" : "6281111222244@s.whatsapp.net"]);
      return [
        { jid: "6281111222233@s.whatsapp.net", exists: true, lid: "555555555555555@lid" },
        { jid: "6289999999999@s.whatsapp.net", exists: true, lid: "666666666666666@lid" },
        { jid: "6281111222233@s.whatsapp.net", exists: false, lid: "777777777777777@lid" },
      ];
    },
  } as unknown as WASocket;
  try {
    process.env.ALLOWED_CHAT_NUMBERS = "081111222233";
    const results = await Promise.all([
      senderPhone(socket, "555555555555555@lid"),
      senderPhone(socket, "555555555555555:2@lid"),
    ]);
    assert.deepEqual(results, ["6281111222233@s.whatsapp.net", "6281111222233@s.whatsapp.net"]);
    assert.equal(lookups, 1, "concurrent messages share one lookup");
    assert.equal(await senderPhone(socket, "666666666666666@lid"), "666666666666666@lid");
    assert.equal(await senderPhone(socket, "777777777777777@lid"), "777777777777777@lid");
    assert.equal(lookups, 1);
    process.env.ALLOWED_CHAT_NUMBERS = "081111222244";
    assert.equal(await senderPhone(socket, "555555555555555@lid"), "555555555555555@lid");
    assert.equal(lookups, 2);
    const offline = { onWhatsApp: async () => { throw new Error("offline"); } } as unknown as WASocket;
    assert.equal(await senderPhone(offline, "555555555555555@lid"), "555555555555555@lid");

    // Baileys v7 native signalRepository.lidMapping.getLIDsForPNs path
    process.env.ALLOWED_CHAT_NUMBERS = "081111222255";
    let lidLookups = 0;
    const v7Sock = {
      signalRepository: {
        lidMapping: {
          getLIDsForPNs: async (phones: string[]) => {
            lidLookups++;
            assert.deepEqual(phones, ["6281111222255@s.whatsapp.net"]);
            return [
              { pn: "6281111222255@s.whatsapp.net", lid: "888888888888888@lid" },
              { pn: "6289999999999@s.whatsapp.net", lid: "999999999999999@lid" },
            ];
          },
        },
      },
      onWhatsApp: async () => [{ jid: "6281111222255@s.whatsapp.net", exists: true }],
    } as unknown as WASocket;
    assert.equal(await senderPhone(v7Sock, "888888888888888@lid"), "6281111222255@s.whatsapp.net");
    assert.equal(await senderPhone(v7Sock, "999999999999999@lid"), "999999999999999@lid");
    assert.equal(lidLookups, 1);
  } finally {
    if (previous === undefined) delete process.env.ALLOWED_CHAT_NUMBERS;
    else process.env.ALLOWED_CHAT_NUMBERS = previous;
  }
});

test("relationship prompt applies only to verified owner and does not expose their number", () => {
  const db = new Database(":memory:");
  try {
    const owner = buildSystemPrompt(db.getPersonaConfig(), db.getMoodState(), true);
    const other = buildSystemPrompt(db.getPersonaConfig(), db.getMoodState(), false);
    assert.match(owner, /dia suamimu/);
    assert.match(other, /Jangan menyebutnya suami/);
    assert.doesNotMatch(other, /dia suamimu/);
    assert.match(owner, /Hubungan ini virtual/);
    assert.doesNotMatch(owner, /6281234567890/);
  } finally { db.close(); }
});

test("isOwnerOnlyMode respects environment and database toggle", () => {
  const db = new Database(":memory:");
  const prevEnv = process.env.OWNER_ONLY_MODE;
  try {
    process.env.OWNER_ONLY_MODE = "true";
    assert.equal(isOwnerOnlyMode(db), true);

    process.env.OWNER_ONLY_MODE = "false";
    assert.equal(isOwnerOnlyMode(db), false);

    delete process.env.OWNER_ONLY_MODE;
    // Database explicit setting overrides test default
    db.setSetting("features:owner_only", true);
    assert.equal(isOwnerOnlyMode(db), true);

    db.setSetting("features:owner_only", false);
    assert.equal(isOwnerOnlyMode(db), false);
  } finally {
    if (prevEnv === undefined) delete process.env.OWNER_ONLY_MODE;
    else process.env.OWNER_ONLY_MODE = prevEnv;
    db.close();
  }
});

test("restricted chat allows owner and approved numbers without granting owner permissions", async () => {
  const db = new Database(":memory:");
  const prevOwner = process.env.OWNER_NUMBER;
  const prevMode = process.env.OWNER_ONLY_MODE;
  const prevAllowed = process.env.ALLOWED_CHAT_NUMBERS;
  try {
    process.env.OWNER_NUMBER = "6281234567890@s.whatsapp.net";
    process.env.OWNER_ONLY_MODE = "true";
    process.env.ALLOWED_CHAT_NUMBERS = "081111222233,invalid,123456789012345@lid";
    assert.equal(isAllowedChatSender("6281111222233:2@s.whatsapp.net"), true);
    assert.equal(isAllowedChatSender("6281111222234@s.whatsapp.net"), false);
    assert.equal(isAllowedChatSender("123456789012345@lid"), false);
    assert.equal(isAllowedChatSender(""), false);

    let handler: (packet: any) => Promise<void> = async () => {};
    const sentMessages: Array<{ to: string; text: string }> = [];
    let aiCalls = 0;

    const sock = {
      ev: {
        on: (_event: string, cb: typeof handler) => {
          handler = cb;
        },
      },
      sendMessage: async (id: string, content: { text: string }) => {
        sentMessages.push({ to: id, text: content.text });
      },
      sendPresenceUpdate: async () => {},
      onWhatsApp: async () => [{
        jid: "6281111222233@s.whatsapp.net", exists: true, lid: "555555555555555@lid",
      }],
    } as unknown as WASocket;

    setupRouter(sock, db, undefined, async () => {
      aiCalls++;
      return {
        reply: "Halo sayang!",
        mood_change: 0,
        affection_change: 0,
        expression: "happy",
      };
    });

    // 1. Non-owner sends a DM
    await handler({
      messages: [
        {
          key: { id: "msg-stranger-1", remoteJid: "6289999999999@s.whatsapp.net", fromMe: false },
          message: { conversation: "Hai Aiko!" },
        },
      ],
      type: "notify",
    });

    assert.equal(aiCalls, 0, "AI chat must not be called for non-owner in owner-only mode");
    assert.equal(sentMessages.length, 1);
    assert.match(sentMessages[0].text, /khusus untuk owner secara privat/i);

    // 2. Non-owner sends second DM immediately (rate-limited notice, zero AI calls)
    await handler({
      messages: [
        {
          key: { id: "msg-stranger-2", remoteJid: "6289999999999@s.whatsapp.net", fromMe: false },
          message: { conversation: "Halo lagi?" },
        },
      ],
      type: "notify",
    });
    assert.equal(aiCalls, 0);
    assert.equal(sentMessages.length, 1); // No duplicate spam reply

    // 3. Verified owner sends a DM
    await handler({
      messages: [
        {
          key: { id: "msg-owner-1", remoteJid: "6281234567890@s.whatsapp.net", fromMe: false },
          message: { conversation: "Halo Aiko sayang" },
        },
      ],
      type: "notify",
    });
    assert.equal(aiCalls, 1, "AI chat must be called for verified owner");

    await handler({
      type: "notify",
      messages: [{
        key: { id: "approved-phone", remoteJid: "6281111222233@s.whatsapp.net" },
        message: { conversation: "Hai Aiko" },
      }],
    });
    assert.equal(aiCalls, 2);
    assert.equal(isOwner("6281111222233@s.whatsapp.net"), false);

    await handler({
      type: "notify",
      messages: [{
        key: { id: "approved-lid", remoteJid: "555555555555555@lid", senderPn: "6281111222233@s.whatsapp.net" },
        message: { conversation: "Halo lagi" },
      }],
    });
    assert.equal(aiCalls, 3, "WhatsApp's verified phone envelope must resolve approved LIDs");

    await handler({
      type: "notify",
      messages: [{
        key: { id: "approved-lid-no-phone", remoteJid: "555555555555555@lid" },
        message: { conversation: "Hai tanpa phone envelope" },
      }],
    });
    assert.equal(aiCalls, 4, "Approved LIDs must resolve even without a phone envelope");

    await handler({
      type: "notify",
      messages: [{
        key: { id: "approved-admin-denied", remoteJid: "6281111222233@s.whatsapp.net" },
        message: { conversation: ".owneronly off" },
      }],
    });
    assert.equal(aiCalls, 4);
    assert.match(sentMessages.at(-1)!.text, /Hanya pemilik\/owner/);
    assert.equal(db.getSetting("features:owner_only", null), null);

    const beforeBlockedReaction = sentMessages.length;
    await handler({
      type: "notify",
      messages: [{
        key: { id: "stranger-reaction-denied", remoteJid: "6289999999999@s.whatsapp.net" },
        message: { conversation: "last chat di aku yah" },
      }],
    });
    assert.equal(sentMessages.length, beforeBlockedReaction);
    assert.equal(aiCalls, 4);
  } finally {
    if (prevOwner === undefined) delete process.env.OWNER_NUMBER;
    else process.env.OWNER_NUMBER = prevOwner;
    if (prevMode === undefined) delete process.env.OWNER_ONLY_MODE;
    else process.env.OWNER_ONLY_MODE = prevMode;
    if (prevAllowed === undefined) delete process.env.ALLOWED_CHAT_NUMBERS;
    else process.env.ALLOWED_CHAT_NUMBERS = prevAllowed;
    db.close();
  }
});
