import { test } from "node:test";
import assert from "node:assert/strict";
import { Database } from "../src/db/database";
import { setupRouter } from "../src/bot/router";
import { proto, WASocket } from "@whiskeysockets/baileys";

test("group chat recognizes phone and LID mentions, wrapped messages, captions and replies", async () => {
  const oldVisionKey = process.env.VISION_API_KEY;
  process.env.VISION_API_KEY = "test-only";
  const db = new Database(":memory:");
  db.updateGroupSettings("group@g.us", { name: "Test group" });
  let handler: (packet: any) => Promise<void> = async () => {};
  const replies: string[] = [];
  let aiCalls = 0;
  const sock = {
    user: { id: "628111:7@s.whatsapp.net", lid: "987654:3@lid" },
    ev: {
      on: (_event: string, callback: typeof handler) => {
        handler = callback;
      },
    },
    sendMessage: async (_id: string, message: { text: string }) => {
      replies.push(message.text);
    },
    sendPresenceUpdate: async () => {},
    groupMetadata: async () => ({
      participants: [{ id: "987654@lid", jid: "628111@s.whatsapp.net" }],
    }),
  } as unknown as WASocket;
  setupRouter(
    sock,
    db,
    undefined,
    async () => {
      aiCalls++;
      return {
        reply: "Hai dari grup!",
        mood_change: 0,
        affection_change: 0,
        expression: "happy",
      };
    },
    async (_media, kind) => ({ kind, frames: ["data:image/jpeg;base64,test"] }),
  );
  async function send(message: proto.IMessage) {
    await handler({
      type: "notify",
      messages: [
        {
          key: {
            remoteJid: "group@g.us",
            participant: "628222@s.whatsapp.net",
          },
          message,
        },
      ],
    });
  }
  try {
    await send({
      extendedTextMessage: {
        text: "@628111 hai",
        contextInfo: { mentionedJid: ["628111@s.whatsapp.net"] },
      },
    });
    await send({
      extendedTextMessage: {
        text: "@987654 hai",
        contextInfo: { mentionedJid: ["987654@lid"] },
      },
    });
    await send({
      ephemeralMessage: {
        message: {
          extendedTextMessage: {
            text: "@987654 hey",
            contextInfo: { mentionedJid: ["987654@lid"] },
          },
        },
      },
    });
    await send({
      imageMessage: {
        caption: "@987654 lihat ini",
        contextInfo: { mentionedJid: ["987654@lid"] },
      },
    });
    await send({
      extendedTextMessage: {
        text: "Lanjut cerita dong",
        contextInfo: {
          participant: "987654@lid",
          quotedMessage: { conversation: "Hai" },
        },
      },
    });
    assert.equal(aiCalls, 5);
    // Don't respond merely because another group member is mentioned or quoted.
    await send({
      extendedTextMessage: {
        text: "@123456 hai",
        contextInfo: { mentionedJid: ["123456@lid"] },
      },
    });
    await send({
      extendedTextMessage: {
        text: "Hai",
        contextInfo: { quotedMessage: { conversation: "Other user" } },
      },
    });
    await send({ conversation: "Obrolan biasa" });
    assert.equal(aiCalls, 5);
    // Metadata can supply the bot's LID when older credentials don't have it yet.
    delete sock.user!.lid;
    await send({
      extendedTextMessage: {
        text: "@987654 hai",
        contextInfo: { mentionedJid: ["987654@lid"] },
      },
    });
    assert.equal(aiCalls, 6);
    db.updateGroupSettings("group@g.us", { aiChatEnabled: false });
    await send({
      extendedTextMessage: {
        text: "@987654 hai",
        contextInfo: { mentionedJid: ["987654@lid"] },
      },
    });
    assert.equal(aiCalls, 6);
    assert.equal(replies.length, 6);
  } finally {
    if (oldVisionKey === undefined) delete process.env.VISION_API_KEY;
    else process.env.VISION_API_KEY = oldVisionKey;
    db.close();
  }
});

test("bare photo uploads stay silent, captioned media reach vision and group stickers require a bot reply", async () => {
  const db = new Database(":memory:");
  const oldKey = process.env.VISION_API_KEY;
  process.env.VISION_API_KEY = "test-only";
  db.updateGroupSettings("group@g.us", { name: "Test group" });
  let handler: (event: any) => Promise<void> = async () => {};
  const kinds: string[] = [];
  const replies: string[] = [];
  const sock = {
    user: { id: "628111@s.whatsapp.net", lid: "999@lid" },
    ev: {
      on: (_event: string, fn: typeof handler) => {
        handler = fn;
      },
    },
    sendMessage: async (_id: string, payload: { text: string }) => {
      replies.push(payload.text);
    },
    sendPresenceUpdate: async () => {},
  } as unknown as WASocket;
  setupRouter(
    sock,
    db,
    undefined,
    async (...args) => {
      kinds.push(args[6]!.kind);
      return {
        reply: "aku lihat gambarnya",
        mood_change: 0,
        affection_change: 0,
        expression: "happy",
      };
    },
    async (_media, kind) => ({ kind, frames: ["data:image/jpeg;base64,test"] }),
  );
  const send = async (message: proto.IMessage, group = false) =>
    handler({
      type: "notify",
      messages: [
        {
          key: {
            remoteJid: group ? "group@g.us" : "user@s.whatsapp.net",
            participant: "user@s.whatsapp.net",
          },
          message,
        },
      ],
    });
  try {
    await send({ imageMessage: {} });
    await send({ videoMessage: {} });
    assert.deepEqual(kinds, []);
    assert.deepEqual(replies, []);
    await send({ imageMessage: { caption: "Ini apa?" } });
    await send({ stickerMessage: {} });
    await send({ videoMessage: { caption: "Ceritakan videonya" } });
    assert.deepEqual(kinds, ["image", "sticker", "video"]);
    await send({ stickerMessage: {} }, true);
    assert.equal(kinds.length, 3);
    await send(
      {
        stickerMessage: {
          contextInfo: {
            participant: "999@lid",
            quotedMessage: { conversation: "hai" },
          },
        },
      },
      true,
    );
    assert.equal(kinds.length, 4);
    db.setSetting("media-replies:group@g.us", false);
    await send(
      {
        stickerMessage: {
          contextInfo: {
            participant: "999@lid",
            quotedMessage: { conversation: "hai" },
          },
        },
      },
      true,
    );
    assert.equal(kinds.length, 4);
    delete process.env.VISION_API_KEY;
    await send({ imageMessage: { caption: "Ini apa?" } });
    assert.match(replies.at(-1)!, /belum bisa lihat isinya/);
    assert.equal(kinds.length, 4);
  } finally {
    if (oldKey === undefined) delete process.env.VISION_API_KEY;
    else process.env.VISION_API_KEY = oldKey;
    db.close();
  }
});
