import { test } from "node:test";
import assert from "node:assert/strict";
import { WAMessage, WASocket } from "@whiskeysockets/baileys";
import sharp from "sharp";
import { Database } from "../src/db/database";
import { setupRouter } from "../src/bot/router";
import { getSchedule } from "../src/bot/group-schedule";
import { AIKO_VERSION, maxWarnings } from "../src/bot/group-commands";
import { recordGroupActivity, setActivityRankEnabled } from "../src/bot/group-activity";

test("global includes admins and owners, aggregates each user across groups and respects cooldown", async () => {
  const f = fixture();
  const previousOwner = process.env.OWNER_NUMBER;
  process.env.OWNER_NUMBER = "6282222222222";
  try {
    for (const groupId of ["test@g.us", "second@g.us"]) {
      setActivityRankEnabled(f.db, groupId, true);
      recordGroupActivity(f.db, {
        groupId, userId: "6282222222222@s.whatsapp.net", displayName: "Owner",
        isAdmin: true, messageText: "Halo semua",
      });
    }
    recordGroupActivity(f.db, {
      groupId: "test@g.us", userId: "6283333333333@s.whatsapp.net", displayName: "Member",
      isAdmin: false, messageText: "Halo juga",
    });
    const text = await f.send(".global", "member@lid");
    assert.match(text, /1\. Owner.*2 poin.*2 grup/);
    assert.match(text, /2\. Member.*1 poin/);
    assert.doesNotMatch(text, /@|6282222222222/);
    const before = f.attempts.length;
    await f.send(".global", "member@lid");
    assert.equal(f.attempts.length, before);
    f.db.setSetting("features:group_moderation_only", true);
    assert.match(await f.send(".global", "admin@lid"), /Leaderboard Global/);
    for (const command of [".rank", ".rank all", ".rank week", ".global", ".global"]) {
      const previous = f.attempts.length;
      await f.send(command, "admin@lid");
      assert.equal(f.attempts.length, previous + 1, "Owner command should bypass cooldown");
    }
  } finally {
    if (previousOwner === undefined) delete process.env.OWNER_NUMBER;
    else process.env.OWNER_NUMBER = previousOwner;
    f.db.close();
  }
});
import { getWibCalendarParts } from "../src/bot/group-activity";

interface MenuReply {
  text?: string;
  caption?: string;
  image?: { url: string };
  delete?: { remoteJid?: string | null; fromMe?: boolean | null; id?: string | null; participant?: string | null };
}

function fixture({ rejectImages = false, botIsAdmin = true } = {}) {
  const db = new Database(":memory:");
  db.updateGroupSettings("test@g.us", {name: "Test"});
  let handler: (packet: any) => Promise<void> = async () => {};
  const texts: string[] = [];
  const attempts: {message: MenuReply; quotedText?: string | null}[] = [];
  const deletedKeys: NonNullable<MenuReply["delete"]>[] = [];
  const kicks: string[] = [];
  const events: string[] = [];
  let failedKick = false;
  const socket = {
    user: {id: "6281111111111@s.whatsapp.net"},
    ev: {on: (_name: string, callback: typeof handler) => {handler = callback;}},
    groupMetadata: async () => ({participants: [
      {id: "6281111111111@s.whatsapp.net", ...(botIsAdmin ? { admin: "admin" } : {})},
      {id: "admin@lid", jid: "6282222222222@s.whatsapp.net", admin: "admin"},
      {id: "member@lid", jid: "6283333333333@s.whatsapp.net"},
    ]}),
    sendMessage: async (_id: string, message: MenuReply, options?: {quoted?: WAMessage}) => {
      attempts.push({message, quotedText: options?.quoted?.message?.extendedTextMessage?.text});
      if (message.delete) {
        deletedKeys.push(message.delete);
        return;
      }
      if (rejectImages && message.image) throw new Error("Cover upload failed");
      texts.push(message.text ?? message.caption ?? "");
    },
    groupParticipantsUpdate: async (_id: string, targets: string[]) => {
      kicks.push(...targets);
      return [{status: failedKick ? "403" : "200"}];
    },
  } as unknown as WASocket;
  setupRouter(socket, db, name => events.push(name), async () => {throw new Error("Commands must not invoke AI");});
  return {
    db, texts, attempts, deletedKeys, kicks, events,
    failKick: () => {failedKick = true;},
    send: async (
      text: string,
      sender = "admin@lid",
      chatId = "test@g.us",
      target?: string,
      extra?: {
        id?: string;
        stanzaId?: string;
        quotedParticipant?: string;
        quotedRemoteJid?: string;
        quotedText?: string;
      },
    ) => {
      const contextInfo: Record<string, unknown> = {};
      if (target) contextInfo.mentionedJid = [target];
      if (extra?.stanzaId) contextInfo.stanzaId = extra.stanzaId;
      if (extra?.quotedParticipant) contextInfo.participant = extra.quotedParticipant;
      if (extra?.quotedRemoteJid) contextInfo.remoteJid = extra.quotedRemoteJid;
      if (extra?.stanzaId || extra?.quotedText) {
        contextInfo.quotedMessage = { conversation: extra?.quotedText || "pesan target" };
      }
      await handler({type: "notify", messages: [{
        key: {remoteJid: chatId, participant: sender, id: extra?.id || `msg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`},
        pushName: "Test",
        message: {extendedTextMessage: {text, contextInfo}},
      }]});
      return texts.at(-1)!;
    },
  };
}

test("December group maintenance restricts commands with throttled notices and keeps moderation available", async () => {
  const f = fixture();
  try {
    f.db.setSetting("features:group_moderation_only", true);
    for (const command of [".rank", ".me", ".aiko", ".tt https://vt.tiktok.com/test", ".ig", ".s", ".vn"]) {
      const before = f.attempts.length;
      await f.send(command, "member@lid");
      assert.equal(f.attempts.length, before + (command === ".rank" ? 1 : 0));
    }
    assert.match(f.texts[0], /dibatasi untuk pembaruan besok/);
    await f.send(".settutup 22:00");
    assert.equal(getSchedule(f.db, "test@g.us").enabled, true);
    const before = f.attempts.length;
    await f.send("halo");
    assert.equal(f.attempts.length, before);
    await f.send(".me", "admin@lid");
    assert.equal(f.attempts.length, before + 1);
    const previousOwner = process.env.OWNER_NUMBER;
    try {
      process.env.OWNER_NUMBER = "6282222222222";
      assert.match(await f.send(".aiko", "admin@lid"), /Menu/);
      assert.match(await f.send(".ping", "admin@lid"), /Pong/);
      assert.equal(f.db.getSetting("features:group_moderation_only", false), true);
    } finally {
      if (previousOwner === undefined) delete process.env.OWNER_NUMBER;
      else process.env.OWNER_NUMBER = previousOwner;
    }
    f.db.setSetting("features:group_moderation_only", false);
    assert.match(await f.send(".aiko"), /Menu/);
  } finally {
    f.db.close();
  }
});

test("aiko menu shows live mood, version, per-group schedule and configurable warning limit without AI", async () => {
  const f = fixture();
  try {
    await f.send(".settutup 22:00");
    await f.send(".setbuka 07:00");
    await f.send(".setwarn 5");
    for (const alias of [".aiko", ".menu", ".help"]) {
      const previousCount = f.attempts.length;
      const text = await f.send(alias, "member@lid");
      assert.equal(f.attempts.length, previousCount + 1);
      const reply = f.attempts.at(-1)!;
      assert.ok(reply.message.image);
      assert.equal(reply.message.caption, text);
      assert.equal(reply.quotedText, alias);
      for (const topic of ["tool", "grup"]) {
        assert.ok(text.includes(`.aiko ${topic}`), topic);
      }
      assert.match(text, /^\*Menu Aiko 5 Sakura\*/);
      assert.ok(text.includes(`Mood: ${f.db.getMoodState().mood}`));
      assert.match(text, /Tutup: 22:00 WIB/);
      assert.match(text, /Buka: 07:00 WIB/);
      assert.match(text, /Batas warn: 5/);
      assert.match(text, /Respon: \d+ ms/);
      assert.match(text, /Runtime: /);
    }
    const dmMenu = await f.send(".aiko", "member@lid", "6283333333333@s.whatsapp.net");
    const dmReply = f.attempts.at(-1)!;
    assert.ok(dmReply.message.image);
    const cover = await sharp(dmReply.message.image.url).metadata();
    assert.equal(cover.format, "jpeg");
    assert.ok(cover.width > cover.height);
    assert.equal(dmReply.quotedText, undefined);
    assert.match(dmMenu, /\.aiko stiker/);
    assert.match(dmMenu, /^\*Update terbaru · Roleplay 1\.0\*/);
    assert.match(await f.send(".upd"), /24 November 2026 · Roleplay 1\.0/);
    assert.match(await f.send(".rp Mulai cerita"), /chat pribadi/);
    assert.doesNotMatch(dmMenu, /\.aiko grup\b|\.warn\b|22:00 WIB/);
    const pingText = await f.send(".ping", "member@lid");
    assert.match(pingText, /Pong!/);
    assert.match(pingText, /Kecepatan respon: \*\d+ ms\*/);
    const speedText = await f.send(".speed", "member@lid");
    assert.match(speedText, /Pong!/);
    assert.match(speedText, /Kecepatan respon: \*\d+ ms\*/);
    for (const alias of [".allcom", ".allcmd"]) {
      const allComText = await f.send(alias, "member@lid");
      for (const expected of [
        /\.warn\b/,
        /\.setantilink\b/,
        /\.ig\b/,
        /\.sa\b/,
        /\.rr\b/,
        /\.tt\b/,
        /\.me\b/,
        /\.rank\b/,
        /\.daget\b/,
        /\.sw\b/,
        /\.cancel\b/,
        /\.report\b/,
        /\.allcom\b/,
      ]) {
        assert.match(allComText, expected);
      }
      assert.doesNotMatch(allComText, /\.vn\b/);
      const dmAllCom = await f.send(alias, "member@lid", "6283333333333@s.whatsapp.net");
      assert.match(dmAllCom, /\.allcom\b/);
    }
    assert.equal(f.kicks.length, 0);
    assert.ok(f.events.includes("group_update"));
  } finally {f.db.close();}
});

test("downloader maintenance mode restricts .ig, .tt, .tiktok, .ttm to owner, shows unlock time, and auto-unlocks on expiry", async () => {
  const prevOwner = process.env.OWNER_NUMBER;
  process.env.OWNER_NUMBER = "6282222222222";
  const f = fixture();
  try {
    // Schedule maintenance active until 22:00 WIB (future timestamp so test stays deterministic on any date)
    const future22 = Date.parse("2099-11-28T22:00:00+07:00");
    f.db.setSetting("features:downloader_maintenance", true);
    f.db.setSetting("features:downloader_maintenance_until", future22);

    // Non-owner in group and DM gets pembaruan notice mentioning owner (vlio) and 22:00 WIB
    for (const cmd of [".ig https://www.instagram.com/reel/abc/", ".tt https://vt.tiktok.com/abc/", ".tiktok https://vt.tiktok.com/abc/", ".ttm https://vt.tiktok.com/abc/", ".sw https://vt.tiktok.com/abc/", ".sw"]) {
      const grpReply = await f.send(cmd, "member@lid", "test@g.us");
      assert.match(grpReply, /pembaruan oleh owner \(vlio\)/i);
      assert.match(grpReply, /22:00 WIB/);
      const dmReply = await f.send(cmd, "member@lid", "6283333333333@s.whatsapp.net");
      assert.match(dmReply, /pembaruan oleh owner \(vlio\)/i);
    }

    // Owner (6282222222222 via admin@lid) bypasses maintenance and reaches command validation
    const ownerIgUsage = await f.send(".ig", "admin@lid", "test@g.us");
    assert.doesNotMatch(ownerIgUsage, /pembaruan/i);
    assert.match(ownerIgUsage, /Kirim \.ig/i);

    const ownerSwUsage = await f.send(".sw bukan-link", "admin@lid", "test@g.us");
    assert.doesNotMatch(ownerSwUsage, /pembaruan/i);
    assert.match(ownerSwUsage, /\.sw <link tiktok\/instagram>/i);

    const ownerSwGroupNoArgs = await f.send(".sw", "admin@lid", "test@g.us");
    assert.doesNotMatch(ownerSwGroupNoArgs, /pembaruan/i);
    assert.match(ownerSwGroupNoArgs, /\.sw <link tiktok\/instagram>/i);

    const ownerTtUsage = await f.send(".tt", "admin@lid", "test@g.us");
    assert.doesNotMatch(ownerTtUsage, /pembaruan/i);
    assert.match(ownerTtUsage, /Kirim \.tt/i);

    // Auto-unlocks automatically once untilMs has passed
    f.db.setSetting("features:downloader_maintenance_until", Date.now() - 1000);
    const memberAfterExpiry = await f.send(".tt", "member@lid", "test@g.us");
    assert.doesNotMatch(memberAfterExpiry, /pembaruan/i);
    assert.match(memberAfterExpiry, /Kirim \.tt/i);

    const memberSwNoArgsAfterExpiry = await f.send(".sw", "member@lid", "6283333333333@s.whatsapp.net");
    assert.doesNotMatch(memberSwNoArgsAfterExpiry, /pembaruan/i);
    assert.match(memberSwNoArgsAfterExpiry, /\.sw <link tiktok\/instagram>/i);

    // Owner can toggle maintenance manually back on & off
    const onMsg = await f.send(".maintenancedl on", "admin@lid", "test@g.us");
    assert.match(onMsg, /DIAKTIFKAN/);
    const memberAfterOn = await f.send(".ig", "member@lid", "test@g.us");
    assert.match(memberAfterOn, /pembaruan oleh owner \(vlio\)/i);

    const offMsg = await f.send(".maintenancedl off", "admin@lid", "test@g.us");
    assert.match(offMsg, /DINONAKTIFKAN/);
    const memberAfterOff = await f.send(".ig", "member@lid", "test@g.us");
    assert.match(memberAfterOff, /Kirim \.ig/i);
  } finally {
    if (prevOwner === undefined) delete process.env.OWNER_NUMBER;
    else process.env.OWNER_NUMBER = prevOwner;
    f.db.close();
  }
});

test("menu topics show the matching command guide and respect the chat context", async () => {
  const f = fixture();
  try {
    const guides: [string, RegExp[]][] = [
      [".help StIkEr", [/\.s\b/, /\.sticker\b/, /\.caption\b/]],
      [".menu cerita", [/\.curhat\b/, /\.moodku\b/]],
      [".aiko memori", [/\.ingat\b/, /\.lupa\b/]],
      [".aiko harian", [/\.remind\b/, /\.uang\b/]],
    ];
    for (const [command, patterns] of guides) {
      const text = await f.send(command, "member@lid");
      for (const pattern of patterns) assert.match(text, pattern);
      const reply = f.attempts.at(-1)!;
      assert.equal(reply.message.text, text);
      assert.equal(reply.quotedText, command);
      assert.match(text, /\.aiko\b/);
    }
    f.db.setSetting("antilink:test@g.us", true);
    f.db.setSetting("antilink-mode:test@g.us", "kick");
    const groupGuide = await f.send(".aiko grup", "member@lid");
    assert.match(groupGuide, /\.allowlink\b/);
    assert.match(groupGuide, /^Anti-link:[^\n]*kick/im);
    const privateGuide = await f.send(".aiko grup", "member@lid", "6283333333333@s.whatsapp.net");
    assert.match(privateGuide, /grup/i);
    assert.doesNotMatch(privateGuide, /\.allowlink|\.warn\b/);
    const unknownTopic = await f.send(".aiko nonsense");
    assert.match(unknownTopic, /\.aiko\b/);
    assert.equal(f.attempts.at(-1)!.message.text, unknownTopic);
  } finally {f.db.close();}
});

test("the menu caption is delivered as a quoted text reply if the cover upload fails", async () => {
  const f = fixture({rejectImages: true});
  try {
    await f.send(".aiko");
    assert.equal(f.attempts.length, 2);
    const [cover, fallback] = f.attempts;
    assert.ok(cover.message.image);
    assert.match(cover.message.caption!, /\.aiko tool/);
    assert.equal(fallback.message.image, undefined);
    assert.equal(fallback.message.text, cover.message.caption);
    assert.equal(fallback.quotedText, ".aiko");
    assert.equal(f.texts.length, 1);
  } finally {f.db.close();}
});

test("schedule commands enforce admin access and validate times before persisting shared dashboard settings", async () => {
  const f = fixture();
  try {
    await f.send(".settutup 22:00", "member@lid");
    assert.equal(getSchedule(f.db, "test@g.us").enabled, false);
    await f.send(".setbuka 07:00", "member@lid");
    assert.equal(getSchedule(f.db, "test@g.us").openEnabled, false);
    await f.send(".settutup 22:00");
    await f.send(".setbuka 07:00");
    assert.match(await f.send(".setbuka 22:00"), /berbeda/);
    assert.equal(getSchedule(f.db, "test@g.us").openTime, "07:00");
    for (const command of [".settutup 24:00", ".settutup 7:00", ".setbuka", ".setbuka 08:00 extra"]) {
      await f.send(command);
      assert.equal(getSchedule(f.db, "test@g.us").closeTime, "22:00");
      assert.equal(getSchedule(f.db, "test@g.us").openTime, "07:00");
    }
    await f.send(".settutup off");
    assert.equal(getSchedule(f.db, "test@g.us").enabled, false);
    assert.equal(getSchedule(f.db, "test@g.us").openEnabled, true);
    await f.send(".setbuka off");
    assert.equal(getSchedule(f.db, "test@g.us").openEnabled, false);
    assert.match(await f.send(".settutup 21:00", "admin@lid", "6282222222222@s.whatsapp.net"), /dipakai di grup/);
  } finally {f.db.close();}
});

test("maxwarn is per group, validated, and only kicks on a new warning at the configured limit", async () => {
  const f = fixture();
  try {
    assert.equal(maxWarnings(f.db, "test@g.us"), 3);
    await f.send(".setwarn 2", "member@lid");
    assert.equal(maxWarnings(f.db, "test@g.us"), 3);
    await f.send(".setwarn 2");
    assert.equal(maxWarnings(f.db, "test@g.us"), 2);
    assert.equal(maxWarnings(f.db, "another@g.us"), 3);
    for (const value of ["0", "101", "-1", "2.5", "NaN", "2 extra", ""]) {
      await f.send(".setwarn " + value);
      assert.equal(maxWarnings(f.db, "test@g.us"), 2);
    }
    // Seed 50 EXP for member@lid (6283333333333@s.whatsapp.net) so we verify -15 EXP penalty per warn
    const wib = getWibCalendarParts(Date.now());
    f.db.upsertGroupMemberActivity({
      groupId: "test@g.us",
      userId: "6283333333333@s.whatsapp.net",
      displayName: "Member",
      isAdmin: false,
      totalPoints: 50,
      weeklyPoints: 40,
      monthlyPoints: 50,
      totalMessages: 25,
      weeklyMessages: 20,
      monthlyMessages: 25,
      currentStreak: 3,
      bestStreak: 3,
      lastActiveDate: wib.dateKey,
      lastPointAt: Date.now(),
      motwWins: 0,
      motmWins: 0,
      weekKey: wib.weekKey,
      monthKey: wib.monthKey,
    });
    const warn1Reply = await f.send(".warn", "admin@lid", "test@g.us", "member@lid");
    assert.match(warn1Reply, /1\/2/);
    assert.doesNotMatch(warn1Reply, /Penalti EXP|15 poin/i);
    assert.equal(f.db.getGroupMemberActivity("test@g.us", "6283333333333@s.whatsapp.net")?.totalPoints, 35);
    assert.equal(f.db.getGroupMemberActivity("test@g.us", "6283333333333@s.whatsapp.net")?.weeklyPoints, 25);
    assert.equal(f.db.getGroupMemberActivity("test@g.us", "6283333333333@s.whatsapp.net")?.monthlyPoints, 35);
    assert.equal(f.kicks.length, 0);
    await f.send(".warn", "admin@lid", "test@g.us", "member@lid");
    assert.deepEqual(f.kicks, ["member@lid"]);
    assert.equal(f.db.getWarnCount("member@lid", "test@g.us"), 0);
    assert.equal(f.db.getGroupMemberActivity("test@g.us", "6283333333333@s.whatsapp.net")?.totalPoints, 20);
    f.failKick();
    await f.send(".setwarn 1");
    await f.send(".warn", "admin@lid", "test@g.us", "member@lid");
    assert.equal(f.db.getWarnCount("member@lid", "test@g.us"), 1);
    assert.equal(f.db.getGroupMemberActivity("test@g.us", "6283333333333@s.whatsapp.net")?.totalPoints, 5);
    assert.match(f.texts.at(-1)!, /gagal kick/);
  } finally {f.db.close();}
});

test("about command explains Aiko 3.0 Lotus evolution from Sena with stability and intelligence improvements", async () => {
  const f = fixture();
  try {
    for (const cmd of [".about", ".tentang", ".info"]) {
      const text = await f.send(cmd, "member@lid");
      assert.ok(text.includes("AIKO") && text.includes("LOTUS"));
      assert.ok(text.includes("Sena"));
      assert.match(text, /Stabil/i);
      assert.match(text, /Pintar/i);
    }
  } finally {
    f.db.close();
  }
});

test(".del enforces admin/owner access, deletes quoted messages in groups and DMs, and blocks cross-chat abuse", async () => {
  const f = fixture({ botIsAdmin: true });
  try {
    // 1. Group menu documents .del
    const groupGuide = await f.send(".aiko grup", "member@lid");
    assert.match(groupGuide, /\.del\b/);

    // 2. Without replying to a message -> asks user to reply
    const noReply = await f.send(".del", "admin@lid");
    assert.match(noReply, /Balas pesan/i);
    assert.equal(f.deletedKeys.length, 0);

    // 3. Ordinary member in group -> denied
    const beforeDenied = f.attempts.length;
    await f.send(".del", "member@lid", "test@g.us", undefined, {
      stanzaId: "MSG_MEMBER_1",
      quotedParticipant: "member@lid",
    });
    assert.equal(f.attempts.length, beforeDenied);
    assert.equal(f.deletedKeys.length, 0);

    // 4. Cross-chat remoteJid mismatch -> blocked
    const crossChat = await f.send(".del", "admin@lid", "test@g.us", undefined, {
      stanzaId: "MSG_OTHER_CHAT",
      quotedParticipant: "member@lid",
      quotedRemoteJid: "other@g.us",
    });
    assert.match(crossChat, /obrolan lain/i);
    assert.equal(f.deletedKeys.length, 0);

    // 5. Admin deletes member message when bot is admin -> revokes target + trigger message
    await f.send(".del", "admin@lid", "test@g.us", undefined, {
      id: "CMD_DEL_1",
      stanzaId: "MSG_SPAM_1",
      quotedParticipant: "member@lid",
    });
    assert.equal(f.deletedKeys.length, 2);
    assert.deepEqual(f.deletedKeys[0], {
      remoteJid: "test@g.us",
      fromMe: false,
      id: "MSG_SPAM_1",
      participant: "member@lid",
    });
    assert.equal(f.deletedKeys[1].id, "CMD_DEL_1");

    // 6. Private DM: deleting bot's own message works
    f.deletedKeys.length = 0;
    await f.send(".hapus", "6283333333333@s.whatsapp.net", "6283333333333@s.whatsapp.net", undefined, {
      stanzaId: "BOT_DM_1",
      quotedParticipant: "6281111111111@s.whatsapp.net",
    });
    assert.equal(f.deletedKeys.length, 1);
    assert.deepEqual(f.deletedKeys[0], {
      remoteJid: "6283333333333@s.whatsapp.net",
      fromMe: true,
      id: "BOT_DM_1",
    });

    // 7. Private DM: deleting user's own message is honestly declined
    f.deletedKeys.length = 0;
    const dmUserDenied = await f.send(
      ".del",
      "6283333333333@s.whatsapp.net",
      "6283333333333@s.whatsapp.net",
      undefined,
      {
        stanzaId: "USER_DM_1",
        quotedParticipant: "6283333333333@s.whatsapp.net",
      },
    );
    assert.match(dmUserDenied, /pesanku sendiri/i);
    assert.equal(f.deletedKeys.length, 0);
  } finally {
    f.db.close();
  }

  // 8. Non-admin bot in group: refuses member message delete, but still deletes bot's own message
  const nonAdmin = fixture({ botIsAdmin: false });
  try {
    const needBotAdmin = await nonAdmin.send(".del", "admin@lid", "test@g.us", undefined, {
      stanzaId: "MSG_MEMBER_2",
      quotedParticipant: "member@lid",
    });
    assert.match(needBotAdmin, /admin grup dulu/i);
    assert.equal(nonAdmin.deletedKeys.length, 0);

    await nonAdmin.send(".del", "admin@lid", "test@g.us", undefined, {
      stanzaId: "MSG_BOT_OWN_1",
      quotedParticipant: "6281111111111@s.whatsapp.net",
    });
    assert.equal(nonAdmin.deletedKeys.length, 1);
    assert.deepEqual(nonAdmin.deletedKeys[0], {
      remoteJid: "test@g.us",
      fromMe: true,
      id: "MSG_BOT_OWN_1",
    });
  } finally {
    nonAdmin.db.close();
  }
});
