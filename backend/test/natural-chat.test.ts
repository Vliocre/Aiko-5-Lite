import { test } from "node:test";
import assert from "node:assert/strict";
import { Database } from "../src/db/database";
import {
  buildSystemPrompt,
  formatRemindersForPrompt,
} from "../src/ai/deepseek";
import {
  calculateTypingDelay,
  splitIntoChatBubbles,
  setupRouter,
} from "../src/bot/router";
import { ReminderScheduler } from "../src/bot/reminder-scheduler";
import { ReminderRecord } from "../src/db/types";
import { WASocket, proto } from "@whiskeysockets/baileys";
import {
  recordOwnerActivity,
  isAikoSulking,
  resolveSulking,
  isApologyOrPersuasion,
  detectSleepTogetherIntent,
  putAikoToSleep,
  isAikoSleeping,
  wakeUpAiko,
  getNext6AmWib,
  OwnerCheckin,
  isGoodnightFarewell,
} from "../src/bot/owner-checkin";

test("splitIntoChatBubbles handles single replies, array replies, double newlines, and custom delimiters", () => {
  // Single bubble
  assert.deepEqual(splitIntoChatBubbles("Halo, selamat pagi!"), [
    "Halo, selamat pagi!",
  ]);

  // Explicit replies array (from LLM)
  assert.deepEqual(
    splitIntoChatBubbles("ignored fallback", [
      "Semangat ngerjain tugasnya yaa! 🌸",
      "Nanti kalau udah beres kabarin aku",
    ]),
    [
      "Semangat ngerjain tugasnya yaa! 🌸",
      "Nanti kalau udah beres kabarin aku",
    ],
  );

  // Double newline separation
  assert.deepEqual(
    splitIntoChatBubbles(
      "Sip, aku temenin nugas! 🌸\n\nJangan lupa istirahat kalau capek.",
    ),
    [
      "Sip, aku temenin nugas! 🌸",
      "Jangan lupa istirahat kalau capek.",
    ],
  );

  // Triple pipe delimiter
  assert.deepEqual(
    splitIntoChatBubbles("Reaksi awal! ||| Kalimat lanjutannya"),
    ["Reaksi awal!", "Kalimat lanjutannya"],
  );
});

test("formatRemindersForPrompt formats recent user reminders for LLM context", () => {
  const dummyReminders: ReminderRecord[] = [
    {
      id: 1,
      userId: "user@s.whatsapp.net",
      targetChatId: "user@s.whatsapp.net",
      message: "ngerjain tugas agama",
      dueTime: Date.now() - 1000 * 60 * 15,
      dueDateStr: "22:00 WIB",
      status: "completed",
      createdAt: new Date().toISOString(),
    },
  ];

  const text = formatRemindersForPrompt(dummyReminders);
  assert.ok(text.includes("PENGINGAT TERBARU"));
  assert.ok(text.includes("ngerjain tugas agama"));
  assert.ok(text.includes("completed"));
});

test("buildSystemPrompt forbids unsolicited sleep assumptions and includes reminders context", () => {
  const db = new Database(":memory:");
  try {
    const reminders: ReminderRecord[] = [
      {
        id: 1,
        userId: "user@s.whatsapp.net",
        targetChatId: "user@s.whatsapp.net",
        message: "ngerjain tugas agama",
        dueTime: Date.now() - 1000 * 60 * 15,
        dueDateStr: "22:00 WIB",
        status: "completed",
        createdAt: new Date().toISOString(),
      },
    ];

    const prompt = buildSystemPrompt(
      db.getPersonaConfig(),
      db.getMoodState(),
      false,
      new Date("2026-10-19T15:16:00Z"), // 22:16 WIB
      [],
      [],
      false,
      reminders,
    );

    // Checks anti-sleep rule
    assert.match(prompt, /JANGAN PERNAH menyuruh, mengasumsikan, atau mendoakan pengguna tidur/);
    assert.match(prompt, /ngerjain tugas agama/);
    // Checks multi-bubble instructions
    assert.match(prompt, /replies/);
  } finally {
    db.close();
  }
});

test("ReminderScheduler saves outgoing reminder into conversation_history", async () => {
  const db = new Database(":memory:");
  const user = "user@s.whatsapp.net";
  const now = Date.now();

  db.createReminder(user, user, "ngerjain tugas agama", now - 500, "22:00 WIB");

  const sent: string[] = [];
  const fakeSock = {
    sendMessage: async (_to: string, content: { text: string }) => {
      sent.push(content.text);
    },
  } as unknown as WASocket;

  const scheduler = new ReminderScheduler(db, () => fakeSock);
  await scheduler.tick(now);

  assert.equal(sent.length, 1);
  const history = db.getHistory(user, 10);
  assert.equal(history.length, 1);
  assert.equal(history[0].role, "assistant");
  assert.ok(history[0].content.includes("ngerjain tugas agama"));
});

test("router sends multiple bubble chats when replies array is provided", async () => {
  const db = new Database(":memory:");
  let handler: Function = () => {};
  const sentMessages: string[] = [];

  const sock = {
    ev: {
      on: (_event: string, fn: Function) => {
        handler = fn;
      },
    },
    sendMessage: async (_id: string, payload: { text: string }) => {
      sentMessages.push(payload.text);
    },
    sendPresenceUpdate: async () => {},
  } as unknown as WASocket;

  setupRouter(
    sock,
    db,
    undefined,
    async () => ({
      reply: "Semangat ngerjain tugasnya yaa! 🌸\n\nNanti kalau beres kabarin aku",
      replies: [
        "Semangat ngerjain tugasnya yaa! 🌸",
        "Nanti kalau beres kabarin aku",
      ],
      mood_change: 1,
      affection_change: 0,
      expression: "happy",
    }),
  );

  await handler({
    type: "notify",
    messages: [
      {
        key: { remoteJid: "user@s.whatsapp.net" },
        pushName: "Tester",
        message: { conversation: "makacih" },
      },
    ],
  });

  assert.equal(sentMessages.length, 2);
  assert.equal(sentMessages[0], "Semangat ngerjain tugasnya yaa! 🌸");
  assert.equal(sentMessages[1], "Nanti kalau beres kabarin aku");
  db.close();
});

test("group double-bubble quotes only the first bubble and paces consecutive multi-bubble replies", async () => {
  const db = new Database(":memory:");
  db.updateGroupSettings("group@g.us", { name: "Test Group" });
  let handler: Function = () => {};
  const sent: Array<{ text: string; quoted: boolean }> = [];

  const sock = {
    user: { id: "628111@s.whatsapp.net" },
    ev: {
      on: (_event: string, fn: Function) => {
        handler = fn;
      },
    },
    sendMessage: async (_id: string, payload: { text: string }, options?: { quoted?: unknown }) => {
      sent.push({ text: payload.text, quoted: Boolean(options?.quoted) });
    },
    sendPresenceUpdate: async () => {},
  } as unknown as WASocket;

  setupRouter(
    sock,
    db,
    undefined,
    async () => ({
      reply: "hah? kok jadi nanya gitu ke aku 😳\n\nkamu ini admin, jangan bikin aku bingung dong wkwk",
      replies: [
        "hah? kok jadi nanya gitu ke aku 😳",
        "kamu ini admin, jangan bikin aku bingung dong wkwk",
      ],
      mood_change: 0,
      affection_change: 0,
      expression: "blush",
    }),
  );

  async function sendGroupMsg(id: string, text: string) {
    const before = sent.length;
    await handler({
      type: "notify",
      messages: [
        {
          key: { id, remoteJid: "group@g.us", participant: "628222@s.whatsapp.net" },
          pushName: "La mort (gia)",
          message: {
            extendedTextMessage: {
              text,
              contextInfo: { mentionedJid: ["628111@s.whatsapp.net"] },
            },
          },
        },
      ],
    });
    return sent.slice(before);
  }

  try {
    // Turn 1: 2 bubbles allowed -> ONLY first bubble quotes the user message
    const turn1 = await sendGroupMsg("m1", "aiko kamu suka aku gaa");
    assert.equal(turn1.length, 2);
    assert.equal(turn1[0].quoted, true);
    assert.equal(turn1[1].quoted, false);

    // Turn 2 & Turn 3: cooldown forces balanced single-bubble replies (merged naturally)
    const turn2 = await sendGroupMsg("m2", "aiko beneran gak nih");
    assert.equal(turn2.length, 1);
    assert.equal(turn2[0].quoted, true);
    assert.match(turn2[0].text, /hah\? kok jadi nanya gitu ke aku 😳 kamu ini admin/);

    const turn3 = await sendGroupMsg("m3", "aiko jawab jujur dong");
    assert.equal(turn3.length, 1);
    assert.equal(turn3[0].quoted, true);

    // Turn 4: cooldown expired -> 2 bubbles allowed again, still quoting only bubble 1
    const turn4 = await sendGroupMsg("m4", "aiko seriusan");
    assert.equal(turn4.length, 2);
    assert.equal(turn4[0].quoted, true);
    assert.equal(turn4[1].quoted, false);
  } finally {
    db.close();
  }
});

test("sulking: 5 hours inactivity triggers sulk, and bujukan/apology resolves it", () => {
  const previous = { OWNER_NUMBER: process.env.OWNER_NUMBER };
  const owner = "6281234567890@s.whatsapp.net";
  process.env.OWNER_NUMBER = owner;
  const db = new Database(":memory:");
  try {
    const t0 = 1000000000;
    // Initial activity
    recordOwnerActivity(db, owner, t0);
    assert.equal(isAikoSulking(db).sulking, false);

    // 4 hours later (not yet 5 hours)
    recordOwnerActivity(db, owner, t0 + 4 * 3600000);
    assert.equal(isAikoSulking(db).sulking, false);

    // 5 hours of silence
    recordOwnerActivity(db, owner, t0 + 9 * 3600000);
    const sulk = isAikoSulking(db);
    assert.equal(sulk.sulking, true);
    assert.equal(sulk.reason, "long_silence");

    // Persuasion detection
    assert.ok(isApologyOrPersuasion("sayang maafin aku ya tadi lagi sibuk banget"));
    assert.ok(isApologyOrPersuasion("jangan ngambek dong sayang"));

    // Resolving sulk
    resolveSulking(db);
    assert.equal(isAikoSulking(db).sulking, false);
  } finally {
    db.close();
    if (previous.OWNER_NUMBER === undefined) delete process.env.OWNER_NUMBER;
    else process.env.OWNER_NUMBER = previous.OWNER_NUMBER;
  }
});

test("isGoodnightFarewell recognizes parting words and pure emojis, rejecting substantive questions", () => {
  assert.ok(isGoodnightFarewell("papay"));
  assert.ok(isGoodnightFarewell("papay ❤️"));
  assert.ok(isGoodnightFarewell("papayy"));
  assert.ok(isGoodnightFarewell("bye sayang"));
  assert.ok(isGoodnightFarewell("dadah sayang"));
  assert.ok(isGoodnightFarewell("iya sayang mimpi indah"));
  assert.ok(isGoodnightFarewell("selamat tidur juga ya sayang"));
  assert.ok(isGoodnightFarewell("met bobo ayang"));
  assert.ok(isGoodnightFarewell("goodnight suamiku tersayang"));
  assert.ok(isGoodnightFarewell("❤️"));
  assert.ok(isGoodnightFarewell("😴💤"));
  assert.ok(isGoodnightFarewell("😘🌸"));

  // Substantive questions or tasks must NOT be treated as simple farewells
  assert.equal(isGoodnightFarewell("sayang kamu masih bangun gak?"), false);
  assert.equal(isGoodnightFarewell("aku belum bisa tidur nih, temenin ya"), false);
  assert.equal(
    isGoodnightFarewell(
      "papay, eh tapi besok tolong bangunin aku jam 5 pagi ya ada ujian penting",
    ),
    false,
  );
});

test("sleep mode: parting farewell 'papay ❤️' does not trigger morning apology", async () => {
  const previous = {
    OWNER_NUMBER: process.env.OWNER_NUMBER,
    OWNER_CHECKIN_ENABLED: process.env.OWNER_CHECKIN_ENABLED,
  };
  const owner = "6281234567890@s.whatsapp.net";
  process.env.OWNER_NUMBER = owner;
  process.env.OWNER_CHECKIN_ENABLED = "true";
  const db = new Database(":memory:");
  try {
    const tSleep = Date.UTC(2026, 9, 19, 16, 0, 0); // 23:00 WIB
    putAikoToSleep(db, tSleep);

    let handler: Function = () => {};
    const sentMessages: string[] = [];
    const sock = {
      ev: { on: (_event: string, fn: Function) => { handler = fn; } },
      sendMessage: async (_id: string, payload: { text: string }) => {
        sentMessages.push(payload.text);
      },
      sendPresenceUpdate: async () => {},
    } as unknown as WASocket;
    setupRouter(sock, db);

    // Owner sends "papay ❤️" right after sleeping
    await handler({
      type: "notify",
      messages: [
        {
          key: { remoteJid: owner, participant: owner },
          messageTimestamp: Math.floor((tSleep + 5000) / 1000),
          message: { conversation: "papay ❤️" },
        },
      ],
    });

    // Should NOT reply while sleeping
    assert.equal(sentMessages.length, 0);

    // Morning wake-up at 06:00 WIB
    const tWake = getNext6AmWib(tSleep);
    const morningSent: string[] = [];
    const checkinSock = {
      sendMessage: async (_id: string, payload: { text: string }) => {
        morningSent.push(payload.text);
      },
    } as unknown as WASocket;

    const checkin = new OwnerCheckin(db, () => checkinSock);
    await checkin.tick(tWake + 1000);

    // Aiko sends warm morning greeting WITHOUT apology!
    assert.equal(morningSent.length, 1);
    assert.doesNotMatch(morningSent[0], /ketiduran/i);
    assert.doesNotMatch(morningSent[0], /maaf/i);
    assert.match(morningSent[0], /selamat pagi|pagi/i);
    assert.equal(isAikoSleeping(db, tWake + 1000), false);
  } finally {
    db.close();
    for (const [k, v] of Object.entries(previous)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
});

test("sleep mode: substantive chats during sleep trigger morning apology", async () => {
  const previous = {
    OWNER_NUMBER: process.env.OWNER_NUMBER,
    OWNER_CHECKIN_ENABLED: process.env.OWNER_CHECKIN_ENABLED,
  };
  const owner = "6281234567890@s.whatsapp.net";
  process.env.OWNER_NUMBER = owner;
  process.env.OWNER_CHECKIN_ENABLED = "true";
  const db = new Database(":memory:");
  try {
    // 1. Detect sleep intent
    assert.ok(detectSleepTogetherIntent("aku mau tidur dulu yah, kamu juga tidur"));
    assert.ok(detectSleepTogetherIntent("aku tidur dulu ya, kamu tidur juga"));

    // 2. Put Aiko to sleep at 23:00 WIB (16:00 UTC)
    const tSleep = Date.UTC(2026, 9, 19, 16, 0, 0); // 23:00 WIB
    putAikoToSleep(db, tSleep);
    assert.ok(isAikoSleeping(db, tSleep + 1000));

    // 3. Router does not reply while Aiko is sleeping
    let handler: Function = () => {};
    const sentMessages: string[] = [];
    const sock = {
      ev: { on: (_event: string, fn: Function) => { handler = fn; } },
      sendMessage: async (_id: string, payload: { text: string }) => {
        sentMessages.push(payload.text);
      },
      sendPresenceUpdate: async () => {},
    } as unknown as WASocket;
    setupRouter(sock, db);

    // Owner chats substantive question at 01:00 WIB (while sleeping)
    const tMidSleep = tSleep + 2 * 3600000;
    await handler({
      type: "notify",
      messages: [
        {
          key: { remoteJid: owner, participant: owner },
          messageTimestamp: Math.floor(tMidSleep / 1000),
          message: { conversation: "sayang kamu masih bangun gak?" },
        },
      ],
    });

    // Should NOT reply!
    assert.equal(sentMessages.length, 0);

    // 4. Morning wake-up at 06:00 WIB
    const tWake = getNext6AmWib(tSleep);
    const morningSent: string[] = [];
    const checkinSock = {
      sendMessage: async (_id: string, payload: { text: string }) => {
        morningSent.push(payload.text);
      },
    } as unknown as WASocket;

    const checkin = new OwnerCheckin(db, () => checkinSock);
    await checkin.tick(tWake + 1000);

    // Aiko sends morning greeting with apology for falling asleep!
    assert.equal(morningSent.length, 1);
    assert.match(morningSent[0], /ketiduran/i);
    assert.match(morningSent[0], /selamat pagi|pagi/i);
    assert.equal(isAikoSleeping(db, tWake + 1000), false);
  } finally {
    db.close();
    for (const [k, v] of Object.entries(previous)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
});

