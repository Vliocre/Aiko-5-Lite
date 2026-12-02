import { test } from "node:test";
import assert from "node:assert/strict";
import { Database } from "../src/db/database";
import {
  isLastChatRequest,
  pickRandomLifeStory,
  evaluateUserReactionToCurhat,
  applyCurhatReactionMood,
  shouldTriggerAikoAfk,
  formatAikoLifeEventForPrompt,
  formatAikoAfkForPrompt,
  AIKO_LIFE_STORIES,
  AikoLifeEvent,
} from "../src/bot/aiko-life";
import { setupRouter } from "../src/bot/router";
import { WASocket, proto } from "@whiskeysockets/baileys";

test("isLastChatRequest detects various last chat phrases and ignores normal chat", () => {
  assert.equal(isLastChatRequest("last chat di aku yah"), true);
  assert.equal(isLastChatRequest("last chat di aku ya"), true);
  assert.equal(isLastChatRequest("last chat di aku"), true);
  assert.equal(isLastChatRequest("last chat ya"), true);
  assert.equal(isLastChatRequest("last chat yaa"), true);
  assert.equal(isLastChatRequest("biar last chat di aku"), true);
  assert.equal(isLastChatRequest("pokoknya last chat di aku ya"), true);
  assert.equal(isLastChatRequest("last chat dong"), true);

  assert.equal(isLastChatRequest("halo sayang apa kabar"), false);
  assert.equal(isLastChatRequest("aku mau tidur"), false);
  assert.equal(isLastChatRequest("kemarin chat nya seru"), false);
});

test("Router reacts with heart emoji and sends NO text reply on last chat request", async () => {
  const db = new Database(":memory:");
  let handler: (packet: any) => Promise<void> = async () => {};
  const textReplies: string[] = [];
  const reactions: any[] = [];

  const sock = {
    user: { id: "628999:1@s.whatsapp.net", lid: "112233:1@lid" },
    ev: {
      on: (_event: string, callback: typeof handler) => {
        handler = callback;
      },
    },
    sendMessage: async (_id: string, message: any) => {
      if (message.text) textReplies.push(message.text);
      if (message.react) reactions.push(message.react);
    },
    sendPresenceUpdate: async () => {},
  } as unknown as WASocket;

  setupRouter(
    sock,
    db,
    undefined,
    async () => ({
      reply: "Ini tidak boleh terkirim",
      mood_change: 0,
      affection_change: 0,
      expression: "happy",
    }),
  );

  // Send "last chat di aku yah"
  await handler({
    type: "notify",
    messages: [
      {
        key: {
          remoteJid: "628111@s.whatsapp.net",
          id: "msg_last_chat_1",
        },
        message: {
          conversation: "last chat di aku yah",
        },
      },
    ],
  });

  // Must have reacted with ❤️
  assert.equal(reactions.length, 1);
  assert.equal(reactions[0].text, "❤️");
  assert.equal(reactions[0].key.id, "msg_last_chat_1");

  // Must NOT have sent any text message!
  assert.equal(textReplies.length, 0);
});

test("Aiko life stories cover sedih, senang, and susah categories", () => {
  const sedih = AIKO_LIFE_STORIES.filter((s) => s.category === "sedih");
  const senang = AIKO_LIFE_STORIES.filter((s) => s.category === "senang");
  const susah = AIKO_LIFE_STORIES.filter((s) => s.category === "susah");

  assert.ok(sedih.length >= 3);
  assert.ok(senang.length >= 3);
  assert.ok(susah.length >= 3);

  const picked = pickRandomLifeStory("sedih");
  assert.equal(picked.category, "sedih");
  assert.equal(picked.status, "waiting_response");
  assert.ok(picked.story.length > 20);
});

test("evaluateUserReactionToCurhat classifies supportive, indifferent, and unclear responses", () => {
  const sampleEvent: AikoLifeEvent = {
    id: "dimarahin_mama",
    category: "sedih",
    title: "Dimarahin Mama",
    story: "Tadi dimarahin mama...",
    status: "waiting_response",
    sharedAt: Date.now(),
  };

  // 1. Supportive
  assert.equal(
    evaluateUserReactionToCurhat("kenapa sayang? sini cerita, ada aku kok jangan sedih ya", sampleEvent),
    "supportive",
  );
  assert.equal(
    evaluateUserReactionToCurhat("sabar yaa peluk dari jauh, jangan dipikirin lagi", sampleEvent),
    "supportive",
  );
  assert.equal(
    evaluateUserReactionToCurhat("mending pake yang soft pink aja sayang, pasti cantik banget", sampleEvent),
    "supportive",
  );

  // 2. Indifferent / Dry text
  assert.equal(evaluateUserReactionToCurhat("o", sampleEvent), "indifferent");
  assert.equal(evaluateUserReactionToCurhat("ya", sampleEvent), "indifferent");
  assert.equal(evaluateUserReactionToCurhat("trs", sampleEvent), "indifferent");
  assert.equal(evaluateUserReactionToCurhat("hmm", sampleEvent), "indifferent");
  assert.equal(evaluateUserReactionToCurhat("bodo amat", sampleEvent), "indifferent");

  // 3. Unclear / nonsensical
  assert.equal(evaluateUserReactionToCurhat("wkwk", sampleEvent), "unclear");
  assert.equal(evaluateUserReactionToCurhat("asdfghj", sampleEvent), "unclear");
});

test("applyCurhatReactionMood adjusts mood and affection correctly", () => {
  const db = new Database(":memory:");
  db.updateMoodState({ mood: 0, affection: 50, expression: "neutral" });

  // 1. Supportive reaction to sad curhat -> Mood & Affection increase!
  const res1 = applyCurhatReactionMood(db, "sedih", "supportive");
  assert.ok(res1.moodChange > 0);
  assert.ok(res1.affectionChange > 0);
  assert.equal(db.getMoodState().expression, "happy");
  assert.ok(db.getMoodState().mood > 0);
  assert.ok(db.getMoodState().affection > 50);

  // 2. Indifferent dry text reaction -> Mood & Affection drop, pout!
  const res2 = applyCurhatReactionMood(db, "sedih", "indifferent");
  assert.ok(res2.moodChange < 0);
  assert.ok(res2.affectionChange < 0);
  assert.equal(db.getMoodState().expression, "pout");
});

test("AFK helper and prompt formatters generate authentic narrative contexts", () => {
  const db = new Database(":memory:");

  // Non-owner cannot trigger AFK
  const nonOwnerAfk = shouldTriggerAikoAfk(db, false, false);
  assert.equal(nonOwnerAfk.shouldAfk, false);

  // Group cannot trigger AFK
  const groupAfk = shouldTriggerAikoAfk(db, true, true);
  assert.equal(groupAfk.shouldAfk, false);

  // Format AFK for prompt
  const afkPrompt = formatAikoAfkForPrompt("tadi kebelet ke kamar mandi bentar hehe");
  assert.ok(afkPrompt.includes("tadi kebelet ke kamar mandi"));
  assert.ok(afkPrompt.includes("STATUS REALISTIS"));

  // Format Curhat reaction for prompt
  const event: AikoLifeEvent = {
    id: "test",
    category: "sedih",
    title: "Test",
    story: "Tadi sedih banget",
    status: "waiting_response",
    sharedAt: Date.now(),
  };

  const supportivePrompt = formatAikoLifeEventForPrompt(event, "supportive");
  assert.ok(supportivePrompt.includes("SANGAT PEDULI & PERHATIAN"));

  const indifferentPrompt = formatAikoLifeEventForPrompt(event, "indifferent");
  assert.ok(indifferentPrompt.includes("DRY TEXT / CUEK"));
});

test("Router handles .curhataiko command and initiates Aiko life story", async () => {
  const db = new Database(":memory:");
  let handler: (packet: any) => Promise<void> = async () => {};
  const replies: string[] = [];

  const sock = {
    user: { id: "628999:1@s.whatsapp.net", lid: "112233:1@lid" },
    ev: {
      on: (_event: string, callback: typeof handler) => {
        handler = callback;
      },
    },
    sendMessage: async (_id: string, message: { text: string }) => {
      replies.push(message.text);
    },
    sendPresenceUpdate: async () => {},
  } as unknown as WASocket;

  setupRouter(
    sock,
    db,
    undefined,
    async () => ({
      reply: "Fallback",
      mood_change: 0,
      affection_change: 0,
      expression: "happy",
    }),
  );

  // Send ".curhataiko sedih"
  await handler({
    type: "notify",
    messages: [
      {
        key: {
          remoteJid: "628111@s.whatsapp.net",
        },
        message: {
          conversation: ".curhataiko sedih",
        },
      },
    ],
  });

  assert.equal(replies.length, 1);
  assert.ok(replies[0].length > 20);
});

