import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { WASocket } from "@whiskeysockets/baileys";
import { Database } from "../src/db/database";
import { setupRouter } from "../src/bot/router";
import {
  DEFAULT_GROUP_RANK_TIERS,
  GroupActivityScheduler,
  buildMemberProfileSnapshot,
  consumeGroupFeatureQuota,
  formatMemberProfileMessage,
  getMemberDailyLimits,
  getWibCalendarParts,
  recordGroupActivity,
  resolveRankProgress,
  setGroupQuotaEnabled,
} from "../src/bot/group-activity";
import {
  formatMemberProfileCaption,
  renderRpgProfileCard,
} from "../src/bot/group-profile-card";
import { imageToSticker, stickerToPng, watermarkSticker } from "../src/bot/sticker";
import { senderPhone } from "../src/bot/owner";
import {
  clearDagetSticker,
  saveDagetStickerFromBuffer,
} from "../src/bot/group-daget";

test("5-tier rank ladder, anti-spam cooldown, daily WIB streak, and admin exclusion work accurately", () => {
  const db = new Database(":memory:");
  const groupId = "group@g.us";
  try {
    // Verify default 5 ranks requested by user
    assert.deepEqual(
      DEFAULT_GROUP_RANK_TIERS.map((t) => t.name),
      ["Rakyat Jelata", "Prajurit", "Ksatria", "Bangsawan", "Sepuh 1", "Sepuh 2", "Sepuh 3", "Sepuh 4", "Sepuh 5", "Leluhur", "Penghuni Abadi"],
    );
    assert.equal(resolveRankProgress(0, DEFAULT_GROUP_RANK_TIERS).current.name, "Rakyat Jelata");
    assert.equal(resolveRankProgress(75, DEFAULT_GROUP_RANK_TIERS).current.name, "Prajurit");
    assert.equal(resolveRankProgress(250, DEFAULT_GROUP_RANK_TIERS).current.name, "Ksatria");
    assert.equal(resolveRankProgress(600, DEFAULT_GROUP_RANK_TIERS).current.name, "Bangsawan");
    assert.equal(resolveRankProgress(1200, DEFAULT_GROUP_RANK_TIERS).current.name, "Sepuh 1");
    for (const tier of DEFAULT_GROUP_RANK_TIERS.slice(4)) {
      assert.equal(resolveRankProgress(tier.minPoints, DEFAULT_GROUP_RANK_TIERS).current.name, tier.name);
      assert.notEqual(resolveRankProgress(tier.minPoints - 1, DEFAULT_GROUP_RANK_TIERS).current.name, tier.name);
    }
    assert.equal(resolveRankProgress(3000, DEFAULT_GROUP_RANK_TIERS).next, null);

    // Day 1: 2026-11-23 10:00 WIB (03:00 UTC)
    const day1 = Date.UTC(2026, 10, 23, 3, 0, 0);
    // 1-char spam rejected
    assert.equal(
      recordGroupActivity(db, {
        groupId,
        userId: "628111@s.whatsapp.net",
        displayName: "Rafli",
        isAdmin: false,
        messageText: "p",
        nowMs: day1,
      }).credited,
      false,
    );

    // Clean message earns +1 point, streak = 1
    const r1 = recordGroupActivity(db, {
      groupId,
      userId: "628111@s.whatsapp.net",
      displayName: "Rafli",
      isAdmin: false,
      messageText: "halo semua",
      nowMs: day1,
    });
    assert.equal(r1.pointsAdded, 1);
    assert.equal(r1.record?.currentStreak, 1);

    // Rapid spam 5 seconds later earns 0 points (15s cooldown)
    const rSpam = recordGroupActivity(db, {
      groupId,
      userId: "628111@s.whatsapp.net",
      displayName: "Rafli",
      isAdmin: false,
      messageText: "lagi dong",
      nowMs: day1 + 5_000,
    });
    assert.equal(rSpam.pointsAdded, 0);
    assert.equal(rSpam.record?.totalPoints, 1);

    // After 16 seconds earns +1 point
    const r2 = recordGroupActivity(db, {
      groupId,
      userId: "628111@s.whatsapp.net",
      displayName: "Rafli",
      isAdmin: false,
      messageText: "udah lewat cooldown",
      nowMs: day1 + 16_000,
    });
    assert.equal(r2.pointsAdded, 1);
    assert.equal(r2.record?.totalPoints, 2);

    // Day 2 consecutive WIB day -> streak = 2 (+1 base + 2 daily streak bonus = +3 points)
    const day2 = Date.UTC(2026, 10, 24, 3, 0, 0);
    const rDay2 = recordGroupActivity(db, {
      groupId,
      userId: "628111@s.whatsapp.net",
      displayName: "Rafli",
      isAdmin: false,
      messageText: "pagi semua",
      nowMs: day2,
    });
    assert.equal(rDay2.streakIncreased, true);
    assert.equal(rDay2.pointsAdded, 3);
    assert.equal(rDay2.record?.currentStreak, 2);
    assert.equal(rDay2.record?.bestStreak, 2);
    assert.equal(rDay2.record?.totalPoints, 5);

    // Skipping 2 days resets currentStreak to 1 but keeps bestStreak = 2
    const day5 = Date.UTC(2026, 10, 27, 3, 0, 0);
    const rDay5 = recordGroupActivity(db, {
      groupId,
      userId: "628111@s.whatsapp.net",
      displayName: "Rafli",
      isAdmin: false,
      messageText: "muncul lagi",
      nowMs: day5,
    });
    assert.equal(rDay5.record?.currentStreak, 1);
    assert.equal(rDay5.record?.bestStreak, 2);

    // Admin chats a lot, yet MUST be excluded from non-admin MOTW/MOTM leaderboard
    for (let i = 0; i < 5; i++) {
      recordGroupActivity(db, {
        groupId,
        userId: "628999@s.whatsapp.net",
        displayName: "Pak Admin",
        isAdmin: true,
        messageText: "pengumuman admin " + i,
        nowMs: day5 + i * 20_000,
      });
    }
    const wib = getWibCalendarParts(day5);
    const weekBoard = db.getGroupActivityLeaderboard(groupId, "week", wib.weekKey, 10, false);
    assert.equal(weekBoard.length, 1);
    assert.equal(weekBoard[0].userId, "628111@s.whatsapp.net");
  } finally {
    db.close();
  }
});

test("GroupActivityScheduler announces MOTW on Sunday 20:00 WIB and MOTM on 1st 08:00 WIB idempotently", async () => {
  const db = new Database(":memory:");
  const groupId = "group@g.us";
  db.updateGroupSettings(groupId, { name: "Lincoln Family" });

  // Seed activity during week of Sunday 2026-11-29 (Nov 2026)
  const fridayMs = Date.UTC(2026, 10, 27, 5, 0, 0); // Fri Nov 27 12:00 WIB
  for (let i = 0; i < 4; i++) {
    recordGroupActivity(db, {
      groupId,
      userId: "628101@s.whatsapp.net",
      displayName: "Budi",
      isAdmin: false,
      messageText: "chat budi " + i,
      nowMs: fridayMs + i * 20_000,
    });
  }
  recordGroupActivity(db, {
    groupId,
    userId: "628102@s.whatsapp.net",
    displayName: "Siti",
    isAdmin: false,
    messageText: "chat siti",
    nowMs: fridayMs,
  });
  // Admin has more messages than Budi, must NOT win MOTW/MOTM
  for (let i = 0; i < 10; i++) {
    recordGroupActivity(db, {
      groupId,
      userId: "628999@s.whatsapp.net",
      displayName: "Boss Admin",
      isAdmin: true,
      messageText: "chat admin " + i,
      nowMs: fridayMs + i * 20_000,
    });
  }

  const sent: Array<{ to: string; text: string; mentions?: string[] }> = [];
  const fakeSock = {
    sendMessage: async (to: string, payload: any) => {
      sent.push({ to, text: payload.text, mentions: payload.mentions });
    },
  } as unknown as WASocket;

  const scheduler = new GroupActivityScheduler(db, () => fakeSock);

  try {
    // Sunday 2026-11-29 19:59 WIB (12:59 UTC) -> too early, must NOT announce
    await scheduler.tick(Date.UTC(2026, 10, 29, 12, 59, 0));
    assert.equal(sent.length, 0);

    // Sunday 2026-11-29 20:00 WIB (13:00 UTC) -> announces MOTW (Budi wins, NOT Boss Admin!)
    await scheduler.tick(Date.UTC(2026, 10, 29, 13, 0, 0));
    assert.equal(sent.length, 1);
    assert.match(sent[0].text, /MEMBER OF THE WEEK/);
    assert.match(sent[0].text, /Budi/);
    assert.doesNotMatch(sent[0].text, /Boss Admin/);

    // Calling again at Sunday 20:05 WIB must NOT duplicate announcement
    await scheduler.tick(Date.UTC(2026, 10, 29, 13, 5, 0));
    assert.equal(sent.length, 1);

    // Tuesday 2026-12-01 08:00 WIB (01:00 UTC) -> announces MOTM for 2026-11 idempotently
    await scheduler.tick(Date.UTC(2026, 11, 1, 1, 0, 0));
    assert.equal(sent.length, 2);
    assert.match(sent[1].text, /MEMBER OF THE MONTH \(2026-11\)/);
    assert.match(sent[1].text, /Budi/);

    await scheduler.tick(Date.UTC(2026, 11, 1, 2, 0, 0));
    assert.equal(sent.length, 2);

    const budi = db.getGroupMemberActivity(groupId, "628101@s.whatsapp.net");
    assert.equal(budi?.motwWins, 1);
    assert.equal(budi?.motmWins, 1);
  } finally {
    db.close();
  }
});

test("Owner-Only member whitelist allows ONLY .me, .rank, and .daget; .daget handles atomic slots, DM rollback, and stickers", async () => {
  const db = new Database(":memory:");
  const groupId = "group@g.us";
  db.updateGroupSettings(groupId, { name: "Family Group" });
  db.setSetting("features:owner_only", true);

  let handler: (event: any) => Promise<void> = async () => {};
  const sent: Array<{ to: string; text?: string; hasSticker?: boolean; hasImage?: boolean }> = [];
  let failDmForJid = "";
  let aiCalls = 0;

  const sock = {
    user: { id: "628111:1@s.whatsapp.net", lid: "bot@lid" },
    ev: {
      on: (_event: string, fn: typeof handler) => {
        handler = fn;
      },
    },
    groupMetadata: async () => ({
      participants: [
        { id: "bot@lid", jid: "628111@s.whatsapp.net", admin: "admin" },
        { id: "admin@lid", jid: "628222@s.whatsapp.net", admin: "admin" },
        { id: "m1@lid", jid: "628301@s.whatsapp.net", admin: null },
        { id: "m2@lid", jid: "628302@s.whatsapp.net", admin: null },
        { id: "m3@lid", jid: "628303@s.whatsapp.net", admin: null },
      ],
    }),
    sendMessage: async (to: string, payload: any) => {
      if (failDmForJid && to === failDmForJid) {
        throw new Error("DM delivery blocked");
      }
      sent.push({
        to,
        text: payload.text || payload.caption,
        hasSticker: Boolean(payload.sticker),
        hasImage: Buffer.isBuffer(payload.image) && payload.image.length > 0,
      });
    },
    sendPresenceUpdate: async () => {},
  } as unknown as WASocket;

  setupRouter(sock, db, undefined, async () => {
    aiCalls++;
    return { reply: "ai reply", mood_change: 0, affection_change: 0, expression: "happy" };
  });

  let counter = 0;
  async function sendGroup(text: string, participant: string, pn: string, pushName: string) {
    const before = sent.length;
    await handler({
      type: "notify",
      messages: [
        {
          key: {
            id: `g-${++counter}`,
            remoteJid: groupId,
            participant,
            participantPn: pn,
          },
          pushName,
          message: { conversation: text },
        },
      ],
    });
    return sent.slice(before);
  }

  // Backup existing sticker if any
  const stickerPath = path.resolve(__dirname, "../assets/daget-sticker.webp");
  const prevSticker = await fs.readFile(stickerPath).catch(() => null);

  try {
    // 1. Member 1 chats casually in group -> recorded silently even under Owner-Only
    const chatRes = await sendGroup("halo semuanya apakabar", "m1@lid", "628301@s.whatsapp.net", "Dina");
    assert.equal(chatRes.length, 0);
    assert.equal(aiCalls, 0);

    // Give Member 1 one warn to verify .me displays warn count
    db.incrementWarn("628301@s.whatsapp.net", groupId);

    // 2. Member 1 CAN run .me and .rank under Owner-Only mode (.me sends RPG 2D image card + caption)
    const meRes = await sendGroup(".me", "m1@lid", "628301@s.whatsapp.net", "Dina");
    assert.equal(meRes.length, 1);
    assert.equal(meRes[0].hasImage, true);
    assert.match(meRes[0].text || "", /Rakyat Jelata/);
    assert.match(meRes[0].text || "", /Streak: \*1 hari\*/);
    assert.match(meRes[0].text || "", /Pelanggaran: \*1\/3 warn\*/);

    const rankRes = await sendGroup(".rank", "m1@lid", "628301@s.whatsapp.net", "Dina");
    assert.equal(rankRes.length, 1);
    assert.match(rankRes[0].text || "", /Member of the Week/);
    assert.match(rankRes[0].text || "", /Dina/);

    // 3. Member 1 is BLOCKED from other commands (.aiko, .s, .setranks) under Owner-Only mode
    const blockedRes = await sendGroup(".aiko", "m1@lid", "628301@s.whatsapp.net", "Dina");
    assert.equal(blockedRes.length, 0);
    for (const cmd of [".top", ".lb", ".t", ".me", ".rank week"]) {
      assert.deepEqual(await sendGroup(cmd, "m1@lid", "628301@s.whatsapp.net", "Dina"), []);
    }
    const rankNow = Date.now();
    const originalNow = Date.now;
    try {
      Date.now = () => rankNow + 4 * 60_000;
      assert.deepEqual(await sendGroup(".rank month", "m1@lid", "628301@s.whatsapp.net", "Dina"), []);
      Date.now = () => rankNow + 5 * 60_000;
      assert.equal((await sendGroup(".rank month", "m1@lid", "628301@s.whatsapp.net", "Dina")).length, 1);
    } finally {
      Date.now = originalNow;
    }

    // 4. .daget when no campaign exists -> unavailable message
    const emptyDaget = await sendGroup(".daget", "m1@lid", "628301@s.whatsapp.net", "Dina");
    assert.equal(emptyDaget.length, 1);
    assert.match(emptyDaget[0].text || "", /belum tersedia/i);

    // 5. Configure a real WebP sticker and create a 2-slot DANA Kaget campaign
    const tinyPng = await sharp({
      create: { width: 64, height: 64, channels: 4, background: { r: 255, g: 120, b: 160, alpha: 1 } },
    })
      .png()
      .toBuffer();
    await saveDagetStickerFromBuffer(db, tinyPng, false);

    const camp = db.createDagetCampaign({
      groupId,
      title: "Dana Kaget Jumat",
      links: ["https://link.dana.id/kaget?c=TEST12345"],
      maxSlots: 2,
    });

    // Member 1 claims slot 1/2 -> DM link + group message (1/2) + WebP sticker
    const claim1 = await sendGroup(".daget", "m1@lid", "628301@s.whatsapp.net", "Dina");
    assert.equal(claim1.length, 3);
    assert.equal(claim1[0].to, "628301@s.whatsapp.net");
    assert.match(claim1[0].text || "", /https:\/\/link\.dana\.id\/kaget\?c=TEST12345/);
    assert.equal(claim1[1].to, groupId);
    assert.match(claim1[1].text || "", /\(1\/2\)/);
    assert.equal(claim1[2].to, groupId);
    assert.equal(claim1[2].hasSticker, true);

    // Member 1 cannot claim twice
    const dupClaim = await sendGroup(".daget", "m1@lid", "628301@s.whatsapp.net", "Dina");
    assert.equal(dupClaim.length, 1);
    assert.match(dupClaim[0].text || "", /sudah pernah klaim/i);

    // Member 2 DM fails -> slot is rolled back cleanly (still 1/2!)
    failDmForJid = "628302@s.whatsapp.net";
    const failDmRes = await sendGroup(".daget", "m2@lid", "628302@s.whatsapp.net", "Eko");
    assert.equal(failDmRes.length, 1);
    assert.match(failDmRes[0].text || "", /Gagal mengirim link/i);
    assert.equal(db.getDagetCampaign(camp.id)?.claimedCount, 1);

    // Member 2 retries with DM restored -> succeeds with slot 2/2 (exhausts campaign)
    failDmForJid = "";
    const claim2 = await sendGroup(".daget", "m2@lid", "628302@s.whatsapp.net", "Eko");
    assert.equal(claim2.length, 3);
    assert.equal(claim2[0].to, "628302@s.whatsapp.net");
    assert.match(claim2[1].text || "", /\(2\/2\)/);
    assert.match(claim2[1].text || "", /habis/i);
    assert.equal(claim2[2].hasSticker, true);

    // Member 3 sees exhausted notice
    const exhaustedRes = await sendGroup(".daget", "m3@lid", "628303@s.whatsapp.net", "Fajar");
    assert.equal(exhaustedRes.length, 1);
    assert.match(exhaustedRes[0].text || "", /sudah habis \(2\/2\)/i);

    // Admin adds +1 slot from backend -> Member 3 can now claim slot 3/3!
    db.addDagetSlots(camp.id, 1);
    const claim3 = await sendGroup(".daget", "m3@lid", "628303@s.whatsapp.net", "Fajar");
    assert.equal(claim3.length, 3);
    assert.equal(claim3[0].to, "628303@s.whatsapp.net");
    assert.match(claim3[1].text || "", /\(3\/3\)/);
  } finally {
    await clearDagetSticker(db);
    if (prevSticker) {
      await fs.writeFile(stickerPath, prevSticker).catch(() => {});
    }
    db.close();
  }
});

test("LID/phone deduplication merges split leaderboard rows and prevents future duplicates", async () => {
  const db = new Database(":memory:");
  const groupId = "group@g.us";
  const nowMs = Date.UTC(2026, 10, 23, 10, 0, 0);
  try {
    // Simulate split historical rows: same person recorded once under @lid and once under @s.whatsapp.net
    recordGroupActivity(db, {
      groupId,
      userId: "69308474462289@lid",
      displayName: "Andika",
      isAdmin: false,
      messageText: "chat dari lid",
      nowMs,
    });
    recordGroupActivity(db, {
      groupId,
      userId: "6285122900137@s.whatsapp.net",
      displayName: "Andika",
      isAdmin: false,
      messageText: "chat dari phone",
      nowMs: nowMs + 30_000,
    });

    const wib = getWibCalendarParts(nowMs);
    assert.equal(db.getGroupActivityLeaderboard(groupId, "week", wib.weekKey, 10, false).length, 2);

    // Mock socket with Baileys 6.7+ participant.phoneNumber field
    const sock = {
      groupMetadata: async () => ({
        participants: [
          { id: "69308474462289@lid", phoneNumber: "6285122900137@s.whatsapp.net", admin: null },
        ],
      }),
    } as unknown as WASocket;

    // Resolving senderPhone persists alias AND auto-merges duplicate activity row
    const resolved = await senderPhone(sock, "69308474462289@lid", groupId, undefined, db);
    assert.equal(resolved, "6285122900137@s.whatsapp.net");

    const mergedBoard = db.getGroupActivityLeaderboard(groupId, "week", wib.weekKey, 10, false);
    assert.equal(mergedBoard.length, 1);
    assert.equal(mergedBoard[0].userId, "6285122900137@s.whatsapp.net");
    assert.equal(mergedBoard[0].totalPoints, 2);
    assert.equal(mergedBoard[0].weeklyPoints, 2);

    // Even if future message arrives without groupMetadata, persistent lid_phone_map resolves immediately
    const offlineSock = {
      groupMetadata: async () => {
        throw new Error("rate limit");
      },
    } as unknown as WASocket;
    const cachedResolved = await senderPhone(offlineSock, "69308474462289@lid", groupId, undefined, db);
    assert.equal(cachedResolved, "6285122900137@s.whatsapp.net");
  } finally {
    db.close();
  }
});

test("group quotas enforce AI (admin 5x / member 1x / owner unlimited), rank media (+2/tier), and 7-day 5x MOTW bonus", async () => {
  const db = new Database(":memory:");
  const groupId = "group@g.us";
  db.updateGroupSettings(groupId, { name: "Quota Group" });
  setGroupQuotaEnabled(db, groupId, true);

  const day1 = Date.UTC(2026, 10, 23, 5, 0, 0); // 12:00 WIB
  const day2 = day1 + 24 * 3600 * 1000;
  const day9 = day1 + 8 * 24 * 3600 * 1000; // Past 7-day expiry

  const member = "628401@s.whatsapp.net";
  const admin = "628402@s.whatsapp.net";
  const owner = "628403@s.whatsapp.net";

  try {
    // 1. Member AI daily quota: 1x/day, resets next WIB day
    assert.equal(
      consumeGroupFeatureQuota(db, { groupId, userId: member, isOwner: false, isAdmin: false, kind: "ai", nowMs: day1 }).allowed,
      true,
    );
    const aiDenied = consumeGroupFeatureQuota(db, { groupId, userId: member, isOwner: false, isAdmin: false, kind: "ai", nowMs: day1 });
    assert.equal(aiDenied.allowed, false);
    assert.match(aiDenied.denialMessage || "", /1\/1/);

    // Next WIB day -> resets cleanly!
    assert.equal(
      consumeGroupFeatureQuota(db, { groupId, userId: member, isOwner: false, isAdmin: false, kind: "ai", nowMs: day2 }).allowed,
      true,
    );

    // 2. Admin AI daily quota: 5x/day, 6th denied
    for (let i = 0; i < 5; i++) {
      assert.equal(
        consumeGroupFeatureQuota(db, { groupId, userId: admin, isOwner: false, isAdmin: true, kind: "ai", nowMs: day1 }).allowed,
        true,
      );
    }
    const adminDenied = consumeGroupFeatureQuota(db, { groupId, userId: admin, isOwner: false, isAdmin: true, kind: "ai", nowMs: day1 });
    assert.equal(adminDenied.allowed, false);
    assert.match(adminDenied.denialMessage || "", /5\/5/);

    // 3. Owner AI & Media: always unlimited
    for (let i = 0; i < 7; i++) {
      assert.equal(
        consumeGroupFeatureQuota(db, { groupId, userId: owner, isOwner: true, isAdmin: true, kind: "ai", nowMs: day1 }).source,
        "unlimited",
      );
    }

    // 4. Rank media limits: Rakyat Jelata 0x, Prajurit 2x, Ksatria 4x, Bangsawan 6x, Kaisar 8x
    const checkMediaLimit = (pts: number, expectedLimit: number) => {
      db.upsertGroupMemberActivity({
        groupId,
        userId: member,
        displayName: "UjiRank",
        isAdmin: false,
        totalPoints: pts,
        weeklyPoints: pts,
        monthlyPoints: pts,
        totalMessages: pts,
        weeklyMessages: pts,
        monthlyMessages: pts,
        currentStreak: 1,
        bestStreak: 1,
        lastActiveDate: "2026-11-23",
        lastPointAt: day1,
        motwWins: 0,
        motmWins: 0,
        weekKey: "2026-W48",
        monthKey: "2026-11",
      });
      assert.equal(
        getMemberDailyLimits(db, groupId, member, { isOwner: false, isAdmin: false }).mediaDailyLimit,
        expectedLimit,
      );
    };
    checkMediaLimit(0, 0);
    checkMediaLimit(75, 2);
    checkMediaLimit(250, 4);
    checkMediaLimit(600, 6);
    checkMediaLimit(1200, 8);

    // Back to Rakyat Jelata (0x daily media) -> denied cleanly with rank-up hint
    checkMediaLimit(10, 0);
    const media0Denied = consumeGroupFeatureQuota(db, { groupId, userId: member, isOwner: false, isAdmin: false, kind: "media", nowMs: day1 });
    assert.equal(media0Denied.allowed, false);
    assert.match(media0Denied.denialMessage || "", /Rakyat Jelata.*0x\/hari.*Prajurit/s);

    // 5. MOTW 5x Bonus Pass (valid 7 days, does NOT reset daily)
    db.grantMotwBonusPass({ groupId, userId: member, periodKey: "2026-W47", uses: 5, nowMs: day1 });

    // Check .me profile shows MOTW bonus clearly
    const meCard = formatMemberProfileMessage(db, {
      groupId,
      userId: member,
      displayName: "UjiRank",
      isAdmin: false,
      nowMs: day1,
    });
    assert.match(meCard, /Bonus MOTW: \*5x tersisa\*/);

    // Use 2 MOTW bonuses on Day 1 for media (since daily limit is 0)
    const b1 = consumeGroupFeatureQuota(db, { groupId, userId: member, isOwner: false, isAdmin: false, kind: "media", nowMs: day1 });
    assert.equal(b1.allowed, true);
    assert.equal(b1.source, "motw_bonus");
    assert.equal(b1.motwRemaining, 4);

    const b2 = consumeGroupFeatureQuota(db, { groupId, userId: member, isOwner: false, isAdmin: false, kind: "ai", nowMs: day1 });
    assert.equal(b2.allowed, true);
    assert.equal(b2.source, "motw_bonus");
    assert.equal(b2.motwRemaining, 3);

    // Day 2: remaining 3 bonuses PERSIST (not reset!) and still usable for media
    const b3 = consumeGroupFeatureQuota(db, { groupId, userId: member, isOwner: false, isAdmin: false, kind: "media", nowMs: day2 });
    assert.equal(b3.allowed, true);
    assert.equal(b3.source, "motw_bonus");
    assert.equal(b3.motwRemaining, 2);

    // Day 9 (> 7 days later): remaining 2 bonuses EXPIRED -> media denied again!
    const expired = consumeGroupFeatureQuota(db, { groupId, userId: member, isOwner: false, isAdmin: false, kind: "media", nowMs: day9 });
    assert.equal(expired.allowed, false);
    assert.equal(expired.motwRemaining, 0);
  } finally {
    db.close();
  }
});

test("renderRpgProfileCard generates crisp 1040x620 RPG 2D PNGs (with avatar, fallback crest, XML escaping, and text fallback)", async () => {
  const db = new Database(":memory:");
  const groupId = "group@g.us";
  const nowMs = Date.UTC(2026, 10, 23, 5, 0, 0);
  db.updateGroupSettings(groupId, { name: "Lincoln Family S4" });

  try {
    // Seed a Prajurit member with MOTW bonus
    db.upsertGroupMemberActivity({
      groupId,
      userId: "628501@s.whatsapp.net",
      displayName: "Andika",
      isAdmin: false,
      totalPoints: 145,
      weeklyPoints: 58,
      monthlyPoints: 145,
      totalMessages: 184,
      weeklyMessages: 58,
      monthlyMessages: 184,
      currentStreak: 7,
      bestStreak: 12,
      lastActiveDate: "2026-11-23",
      lastPointAt: nowMs,
      motwWins: 1,
      motmWins: 0,
      weekKey: "2026-W48",
      monthKey: "2026-11",
    });
    db.grantMotwBonusPass({ groupId, userId: "628501@s.whatsapp.net", periodKey: "2026-W47", uses: 5, nowMs });

    const memberSnap = buildMemberProfileSnapshot(db, {
      groupId,
      userId: "628501@s.whatsapp.net",
      displayName: "Andika",
      isAdmin: false,
      isOwner: false,
      nowMs,
    });
    const fakeAvatar = await sharp({
      create: { width: 128, height: 128, channels: 4, background: { r: 244, g: 164, b: 192, alpha: 1 } },
    })
      .png()
      .toBuffer();

    const memberPng = await renderRpgProfileCard(memberSnap, fakeAvatar);
    assert.ok(Buffer.isBuffer(memberPng) && memberPng.length > 5_000);
    const meta1 = await sharp(memberPng).metadata();
    assert.equal(meta1.format, "png");
    assert.equal(meta1.width, 1040);
    assert.equal(meta1.height, 620);

    // Owner (Ayah Aiko, Kaisar, MAX RANK) with null avatar & XML characters in name
    db.upsertGroupMemberActivity({
      groupId,
      userId: "628502@s.whatsapp.net",
      displayName: "Vlio <Ayah> & Co",
      isAdmin: true,
      totalPoints: 1480,
      weeklyPoints: 92,
      monthlyPoints: 340,
      totalMessages: 412,
      weeklyMessages: 92,
      monthlyMessages: 340,
      currentStreak: 14,
      bestStreak: 21,
      lastActiveDate: "2026-11-23",
      lastPointAt: nowMs,
      motwWins: 0,
      motmWins: 0,
      weekKey: "2026-W48",
      monthKey: "2026-11",
    });
    const ownerSnap = buildMemberProfileSnapshot(db, {
      groupId,
      userId: "628502@s.whatsapp.net",
      displayName: "Vlio <Ayah> & Co",
      isAdmin: true,
      isOwner: true,
      nowMs,
    });
    const ownerPng = await renderRpgProfileCard(ownerSnap, null);
    const meta2 = await sharp(ownerPng).metadata();
    assert.equal(meta2.format, "png");
    assert.equal(meta2.width, 1040);
    assert.equal(meta2.height, 620);
    assert.match(formatMemberProfileCaption(ownerSnap), /Sepuh 2 \(LV 06\)/);

    // Router fallback to text .me if image send fails
    let handler: (event: any) => Promise<void> = async () => {};
    const sent: Array<{ text?: string; hasImage?: boolean }> = [];
    const fallbackSock = {
      user: { id: "628111:1@s.whatsapp.net", lid: "bot@lid" },
      ev: {
        on: (_event: string, fn: typeof handler) => {
          handler = fn;
        },
      },
      groupMetadata: async () => ({
        participants: [
          { id: "bot@lid", jid: "628111@s.whatsapp.net", admin: "admin" },
          { id: "m1@lid", jid: "628501@s.whatsapp.net", admin: null },
        ],
      }),
      sendMessage: async (_to: string, payload: any) => {
        if (payload.image) throw new Error("Simulated media upload error");
        sent.push({ text: payload.text, hasImage: false });
      },
      sendPresenceUpdate: async () => {},
    } as unknown as WASocket;

    setupRouter(fallbackSock, db);
    await handler({
      type: "notify",
      messages: [
        {
          key: {
            id: "fallback-me-1",
            remoteJid: groupId,
            participant: "m1@lid",
            participantPn: "628501@s.whatsapp.net",
          },
          pushName: "Andika",
          message: { conversation: ".me" },
        },
      ],
    });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].hasImage, false);
    assert.match(sent[0].text || "", /Profil Member · Andika/);
    assert.match(sent[0].text || "", /Prajurit/);
  } finally {
    db.close();
  }
});

test(".toimg converts WebP stickers to PNG, shares media quota with .s for members, and refunds on failure", async () => {
  const db = new Database(":memory:");
  const groupId = "group@g.us";
  const nowMs = Date.now();
  const wib = getWibCalendarParts(nowMs);
  db.updateGroupSettings(groupId, { name: "Sticker Lab" });
  db.setSetting("features:owner_only", true);
  setGroupQuotaEnabled(db, groupId, true);

  try {
    // 1. Unit test stickerToPng on a real WhatsApp EXIF WebP sticker generated by imageToSticker
    const srcImg = await sharp({
      create: { width: 120, height: 120, channels: 4, background: { r: 255, g: 105, b: 180, alpha: 0.85 } },
    })
      .png()
      .toBuffer();
    const realSticker = await imageToSticker(srcImg);
    const convertedPng = await stickerToPng(realSticker);
    const meta = await sharp(convertedPng).metadata();
    assert.equal(meta.format, "png");
    assert.equal(meta.width, 512);
    assert.equal(meta.height, 512);
    assert.equal(meta.hasAlpha, true);

    // 2. Seed Rakyat Jelata (0x media quota) and Prajurit (2x media quota)
    db.upsertGroupMemberActivity({
      groupId,
      userId: "628601@s.whatsapp.net",
      displayName: "Pemula",
      isAdmin: false,
      totalPoints: 10,
      weeklyPoints: 10,
      monthlyPoints: 10,
      totalMessages: 10,
      weeklyMessages: 10,
      monthlyMessages: 10,
      currentStreak: 1,
      bestStreak: 1,
      lastActiveDate: wib.dateKey,
      lastPointAt: nowMs,
      motwWins: 0,
      motmWins: 0,
      weekKey: wib.weekKey,
      monthKey: wib.monthKey,
    });
    db.upsertGroupMemberActivity({
      groupId,
      userId: "628602@s.whatsapp.net",
      displayName: "PrajuritBudi",
      isAdmin: false,
      totalPoints: 100,
      weeklyPoints: 50,
      monthlyPoints: 100,
      totalMessages: 80,
      weeklyMessages: 50,
      monthlyMessages: 80,
      currentStreak: 3,
      bestStreak: 3,
      lastActiveDate: wib.dateKey,
      lastPointAt: nowMs,
      motwWins: 0,
      motmWins: 0,
      weekKey: wib.weekKey,
      monthKey: wib.monthKey,
    });

    let handler: (event: any) => Promise<void> = async () => {};
    let shouldFailConversion = false;
    let convertCalls = 0;
    const sent: Array<{ text?: string; image?: Buffer; mimetype?: string }> = [];

    const sock = {
      user: { id: "628111:1@s.whatsapp.net", lid: "bot@lid" },
      ev: {
        on: (_event: string, fn: typeof handler) => {
          handler = fn;
        },
      },
      groupMetadata: async () => ({
        participants: [
          { id: "bot@lid", jid: "628111@s.whatsapp.net", admin: "admin" },
          { id: "m1@lid", jid: "628601@s.whatsapp.net", admin: null },
          { id: "m2@lid", jid: "628602@s.whatsapp.net", admin: null },
          { id: "adm@lid", jid: "628699@s.whatsapp.net", admin: "admin" },
        ],
      }),
      sendMessage: async (_to: string, payload: any) => {
        sent.push({
          text: payload.text || payload.caption,
          image: payload.image,
          mimetype: payload.mimetype,
        });
      },
      sendPresenceUpdate: async () => {},
    } as unknown as WASocket;

    setupRouter(
      sock,
      db,
      undefined,
      undefined,
      undefined,
      async () => realSticker,
      undefined,
      async () => {
        convertCalls++;
        if (shouldFailConversion) throw new Error("Simulated corrupt sticker");
        return convertedPng;
      },
    );

    let msgSeq = 0;
    async function sendToImg(
      participant: string,
      pn: string,
      pushName: string,
      withQuotedSticker: boolean,
      isAnimated = false,
      cmdText = ".toimg",
    ) {
      const before = sent.length;
      await handler({
        type: "notify",
        messages: [
          {
            key: {
              id: `toimg-${++msgSeq}`,
              remoteJid: groupId,
              participant,
              participantPn: pn,
            },
            pushName,
            message: withQuotedSticker
              ? {
                  extendedTextMessage: {
                    text: cmdText,
                    contextInfo: {
                      quotedMessage: {
                        stickerMessage: {
                          mimetype: "image/webp",
                          isAnimated,
                        },
                      },
                    },
                  },
                }
              : { conversation: cmdText },
          },
        ],
      });
      return sent.slice(before);
    }

    // A. Calling .toimg without replying to a sticker gives guidance and consumes 0 quota
    const noQuote = await sendToImg("m2@lid", "628602@s.whatsapp.net", "PrajuritBudi", false);
    assert.equal(noQuote.length, 1);
    assert.match(noQuote[0].text || "", /Balas \(reply\) stiker/i);
    assert.equal(convertCalls, 0);
    assert.equal(db.getGroupDailyQuotaUsage(groupId, "628602@s.whatsapp.net", wib.dateKey).mediaUsed, 0);

    // B. Rakyat Jelata (0x daily media quota) is denied under Owner-Only + Quota Mode
    const denied = await sendToImg("m1@lid", "628601@s.whatsapp.net", "Pemula", true);
    assert.equal(denied.length, 1);
    assert.match(denied[0].text || "", /Rakyat Jelata.*0x\/hari/s);
    assert.equal(convertCalls, 0);

    // C. Prajurit (2x daily media quota) converts static sticker -> PNG & consumes 1 media slot
    const ok1 = await sendToImg("m2@lid", "628602@s.whatsapp.net", "PrajuritBudi", true, false);
    assert.equal(ok1.length, 1);
    assert.ok(Buffer.isBuffer(ok1[0].image));
    assert.equal(ok1[0].mimetype, "image/png");
    assert.equal(db.getGroupDailyQuotaUsage(groupId, "628602@s.whatsapp.net", wib.dateKey).mediaUsed, 1);

    // D. Failed conversion automatically refunds the consumed media slot (still 1 used!)
    shouldFailConversion = true;
    const failed = await sendToImg("m2@lid", "628602@s.whatsapp.net", "PrajuritBudi", true, false);
    assert.equal(failed.length, 1);
    assert.match(failed[0].text || "", /Gagal mengubah stiker ke gambar PNG/i);
    assert.equal(db.getGroupDailyQuotaUsage(groupId, "628602@s.whatsapp.net", wib.dateKey).mediaUsed, 1);

    // E. Second successful .toimg (animated sticker) uses slot 2/2 and includes frame-1 caption
    shouldFailConversion = false;
    const ok2 = await sendToImg("m2@lid", "628602@s.whatsapp.net", "PrajuritBudi", true, true);
    assert.equal(ok2.length, 1);
    assert.ok(Buffer.isBuffer(ok2[0].image));
    assert.equal(ok2[0].mimetype, "image/png");
    assert.match(ok2[0].text || "", /frame pertama/i);
    assert.equal(db.getGroupDailyQuotaUsage(groupId, "628602@s.whatsapp.net", wib.dateKey).mediaUsed, 2);

    // F. Third .toimg for Prajurit is blocked (2/2 daily media quota exhausted)
    const exhausted = await sendToImg("m2@lid", "628602@s.whatsapp.net", "PrajuritBudi", true, false);
    assert.equal(exhausted.length, 1);
    assert.match(exhausted[0].text || "", /2\/2/);

    // G. Admin can run .toimg unlimited
    const adminOk = await sendToImg("adm@lid", "628699@s.whatsapp.net", "Admin", true, false);
    assert.equal(adminOk.length, 1);
    assert.ok(Buffer.isBuffer(adminOk[0].image));
    assert.equal(adminOk[0].mimetype, "image/png");
  } finally {
    db.close();
  }
});

test(".wm retags stickers as '<name> | Milik <name>', enforces shared media quota for members, and refunds on error", async () => {
  const db = new Database(":memory:");
  const groupId = "group@g.us";
  const nowMs = Date.now();
  const wib = getWibCalendarParts(nowMs);
  db.updateGroupSettings(groupId, { name: "WM Lab" });
  db.setSetting("features:owner_only", true);
  setGroupQuotaEnabled(db, groupId, true);

  try {
    const srcImg = await sharp({
      create: { width: 64, height: 64, channels: 4, background: { r: 100, g: 180, b: 255, alpha: 1 } },
    })
      .png()
      .toBuffer();
    const baseSticker = await imageToSticker(srcImg);

    db.upsertGroupMemberActivity({
      groupId,
      userId: "628701@s.whatsapp.net",
      displayName: "PemulaWM",
      isAdmin: false,
      totalPoints: 10,
      weeklyPoints: 10,
      monthlyPoints: 10,
      totalMessages: 10,
      weeklyMessages: 10,
      monthlyMessages: 10,
      currentStreak: 1,
      bestStreak: 1,
      lastActiveDate: wib.dateKey,
      lastPointAt: nowMs,
      motwWins: 0,
      motmWins: 0,
      weekKey: wib.weekKey,
      monthKey: wib.monthKey,
    });
    db.upsertGroupMemberActivity({
      groupId,
      userId: "628702@s.whatsapp.net",
      displayName: "Kira",
      isAdmin: false,
      totalPoints: 120,
      weeklyPoints: 50,
      monthlyPoints: 120,
      totalMessages: 80,
      weeklyMessages: 50,
      monthlyMessages: 80,
      currentStreak: 3,
      bestStreak: 3,
      lastActiveDate: wib.dateKey,
      lastPointAt: nowMs,
      motwWins: 0,
      motmWins: 0,
      weekKey: wib.weekKey,
      monthKey: wib.monthKey,
    });

    let handler: (event: any) => Promise<void> = async () => {};
    let failWm = false;
    const wmCalls: Array<{ packName: string; author: string }> = [];
    const sent: Array<{ text?: string; sticker?: Buffer }> = [];

    const sock = {
      user: { id: "628111:1@s.whatsapp.net", lid: "bot@lid" },
      ev: {
        on: (_event: string, fn: typeof handler) => {
          handler = fn;
        },
      },
      groupMetadata: async () => ({
        participants: [
          { id: "bot@lid", jid: "628111@s.whatsapp.net", admin: "admin" },
          { id: "m1@lid", jid: "628701@s.whatsapp.net", admin: null },
          { id: "m2@lid", jid: "628702@s.whatsapp.net", admin: null },
        ],
      }),
      sendMessage: async (_to: string, payload: any) => {
        sent.push({ text: payload.text, sticker: payload.sticker });
      },
      sendPresenceUpdate: async () => {},
    } as unknown as WASocket;

    setupRouter(
      sock,
      db,
      undefined,
      undefined,
      undefined,
      async () => baseSticker,
      undefined,
      undefined,
      async (_content, packName, author) => {
        wmCalls.push({ packName, author });
        if (failWm) throw new Error("Simulated wm error");
        return watermarkSticker(baseSticker, packName, author);
      },
    );

    let seq = 0;
    async function sendWm(participant: string, pn: string, text: string, withSticker: boolean) {
      const before = sent.length;
      await handler({
        type: "notify",
        messages: [
          {
            key: {
              id: `wm-${++seq}`,
              remoteJid: groupId,
              participant,
              participantPn: pn,
            },
            pushName: "Tester",
            message: withSticker
              ? {
                  extendedTextMessage: {
                    text,
                    contextInfo: {
                      quotedMessage: {
                        stickerMessage: { mimetype: "image/webp" },
                      },
                    },
                  },
                }
              : { conversation: text },
          },
        ],
      });
      return sent.slice(before);
    }

    // 1. Missing watermark name -> guidance, 0 quota used
    const noName = await sendWm("m2@lid", "628702@s.whatsapp.net", ".wm", true);
    assert.match(noName[0].text || "", /Masukkan nama watermark/i);
    assert.equal(db.getGroupDailyQuotaUsage(groupId, "628702@s.whatsapp.net", wib.dateKey).mediaUsed, 0);

    // 2. Missing media -> guidance, 0 quota used
    const noMedia = await sendWm("m2@lid", "628702@s.whatsapp.net", ".wm kira", false);
    assert.match(noMedia[0].text || "", /Balas \(reply\) stiker/i);
    assert.equal(db.getGroupDailyQuotaUsage(groupId, "628702@s.whatsapp.net", wib.dateKey).mediaUsed, 0);

    // 3. Rakyat Jelata (0x media) is denied
    const denied = await sendWm("m1@lid", "628701@s.whatsapp.net", ".wm pemula", true);
    assert.match(denied[0].text || "", /Rakyat Jelata.*0x\/hari/s);
    assert.equal(wmCalls.length, 0);

    // 4. Prajurit replies to sticker with ".wm kira" -> sticker tagged "kira" / "Milik kira"
    const ok = await sendWm("m2@lid", "628702@s.whatsapp.net", ".wm kira", true);
    assert.equal(ok.length, 1);
    assert.ok(Buffer.isBuffer(ok[0].sticker));
    assert.ok(ok[0].sticker!.includes(Buffer.from('"sticker-pack-name":"kira"')));
    assert.ok(ok[0].sticker!.includes(Buffer.from('"sticker-pack-publisher":"Milik kira"')));
    assert.deepEqual(wmCalls[0], { packName: "kira", author: "Milik kira" });
    assert.equal(db.getGroupDailyQuotaUsage(groupId, "628702@s.whatsapp.net", wib.dateKey).mediaUsed, 1);

    // 5. Failed .wm automatically refunds quota (mediaUsed stays 1)
    failWm = true;
    const errRes = await sendWm("m2@lid", "628702@s.whatsapp.net", ".wm kira", true);
    assert.match(errRes[0].text || "", /Gagal mengganti watermark/i);
    assert.equal(db.getGroupDailyQuotaUsage(groupId, "628702@s.whatsapp.net", wib.dateKey).mediaUsed, 1);
  } finally {
    db.close();
  }
});

