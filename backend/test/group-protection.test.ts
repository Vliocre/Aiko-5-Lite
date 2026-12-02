import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { Database } from "../src/db/database";
import {
  containsLink,
  isAntiLinkEnabled,
  setAntiLinkEnabled,
  getAntiLinkMode,
  setAntiLinkMode,
  processAntiLink,
  grantLinkPass,
  getLinkPasses,
  consumeLinkPass,
  revokeLinkPass,
} from "../src/bot/group-antilink";
import {
  isWelcomeEnabled,
  setWelcomeEnabled,
  getWelcomeMessage,
  setWelcomeMessage,
  handleGroupParticipantsUpdate,
  rememberWhatsAppContacts,
  syncSavedWhatsAppContacts,
} from "../src/bot/group-welcome";
import { isReadableUsername, renderGroupMembershipCard } from "../src/bot/group-welcome-card";
import { fetchMemberAvatarBuffer } from "../src/bot/group-profile-card";
import { proto, WASocket } from "@whiskeysockets/baileys";

test("containsLink detects various URL patterns and ignores plain text", () => {
  assert.equal(containsLink("gabung grup ya https://chat.whatsapp.com/ABC123xyz"), true);
  assert.equal(containsLink("cek website ini www.google.com"), true);
  assert.equal(containsLink("link di http://example.com/test"), true);
  assert.equal(containsLink("kontak aku di wa.me/628123456"), true);

  assert.equal(containsLink("halo semua selamat pagi"), false);
  assert.equal(containsLink("aiko.os v3.0 lotus keren"), false);
});

test("anti-link settings and mode management", () => {
  const db = new Database(":memory:");
  const group = "12345@g.us";

  assert.equal(isAntiLinkEnabled(db, group), false);
  setAntiLinkEnabled(db, group, true);
  assert.equal(isAntiLinkEnabled(db, group), true);

  assert.equal(getAntiLinkMode(db, group), "warn");
  setAntiLinkMode(db, group, "kick");
  assert.equal(getAntiLinkMode(db, group), "kick");
});

test("processAntiLink enforces link protection in groups", async () => {
  const db = new Database(":memory:");
  const group = "12345@g.us";
  const member = "628999@s.whatsapp.net";
  const admin = "628111@s.whatsapp.net";
  setAntiLinkEnabled(db, group, true);

  const messagesDeleted: proto.IMessageKey[] = [];
  const messagesSent: { target: string; text: string }[] = [];
  const participantsKicked: string[] = [];

  const fakeSock = {
    sendMessage: async (target: string, payload: any) => {
      if (payload.delete) {
        messagesDeleted.push(payload.delete);
      } else if (payload.text) {
        messagesSent.push({ target, text: payload.text });
      }
    },
    groupParticipantsUpdate: async (_groupId: string, users: string[], _action: string) => {
      participantsKicked.push(...users);
      return users.map(jid => ({ jid, status: "200" }));
    },
  } as unknown as WASocket;

  const key: proto.IMessageKey = { remoteJid: group, id: "msg1" };

  // 1. Admin sends link -> Ignored
  const resAdmin = await processAntiLink(
    fakeSock,
    db,
    group,
    admin,
    "cek ini https://example.com",
    key,
    true, // isSenderAdmin
    true, // isBotAdmin
  );
  assert.equal(resAdmin.handled, false);

  // 2. Member sends link -> Warned & message deleted
  const resMember = await processAntiLink(
    fakeSock,
    db,
    group,
    member,
    "ikutan link ini yuk https://spam.com",
    key,
    false, // isSenderAdmin
    true,  // isBotAdmin
  );
  assert.equal(resMember.handled, true);
  assert.equal(resMember.action, "warned");
  assert.equal(messagesDeleted.length, 1);
  assert.ok(messagesSent.some((m) => m.text.includes("Peringatan Tautan Terlarang")));

  // 3. Accumulate warnings up to max (default 3) -> auto-kick
  await processAntiLink(fakeSock, db, group, member, "link 2 https://spam.com", key, false, true);
  const resKick = await processAntiLink(fakeSock, db, group, member, "link 3 https://spam.com", key, false, true);

  assert.equal(resKick.handled, true);
  assert.equal(resKick.action, "kicked");
  assert.ok(participantsKicked.includes(member));
});

test("group welcome and leave handlers send Sakura 1024x576 visual cards with caption and text fallback", async () => {
  const db = new Database(":memory:");
  const group = "12345@g.us";
  const newMember = "6287777@s.whatsapp.net";

  let rejectImage = false;
  const sent: { target: string; image?: Buffer; caption?: string; text?: string; mentions?: string[] }[] = [];
  const fakeSock = {
    groupMetadata: async () => ({ subject: "Komunitas Aiko", participants: [{ id: newMember, notify: "raf" }] }),
    sendMessage: async (target: string, content: any) => {
      if (rejectImage && content.image) throw new Error("Simulated upload error");
      sent.push({
        target,
        image: content.image,
        caption: content.caption,
        text: content.text,
        mentions: content.mentions,
      });
    },
  } as unknown as WASocket;

  // Welcome & Leave are automatically active without needing manual on/off toggle
  assert.equal(isWelcomeEnabled(db, group), true);
  setWelcomeMessage(db, group, "Hai @{name}! Selamat datang di {group} ya~ ✨");

  // 1. Member joins -> sends 1024x576 Sakura Welcome PNG card + caption + mention
  const resAdd = await handleGroupParticipantsUpdate(fakeSock, db, {
    id: group,
    participants: [newMember],
    action: "add",
  });
  assert.equal(resAdd, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].target, group);
  assert.ok(Buffer.isBuffer(sent[0].image) && sent[0].image.length > 5_000);
  const addMeta = await sharp(sent[0].image!).metadata();
  assert.equal(addMeta.format, "png");
  assert.equal(addMeta.width, 1024);
  assert.equal(addMeta.height, 576);
  assert.equal(sent[0].caption, "Hai @6287777! Selamat datang di Komunitas Aiko ya~ ✨");
  assert.deepEqual(sent[0].mentions, [newMember]);

  // 2. Member leaves -> sends 1024x576 Sakura Member Left PNG card + caption + mention
  const resLeave = await handleGroupParticipantsUpdate(fakeSock, db, {
    id: group,
    participants: [newMember],
    action: "remove",
  });
  assert.equal(resLeave, true);
  assert.equal(sent.length, 2);
  assert.ok(Buffer.isBuffer(sent[1].image) && sent[1].image.length > 5_000);
  const leaveMeta = await sharp(sent[1].image!).metadata();
  assert.equal(leaveMeta.format, "png");
  assert.equal(leaveMeta.width, 1024);
  assert.equal(leaveMeta.height, 576);
  assert.match(sent[1].caption || "", /Sampai jumpa @6287777.*Komunitas Aiko/);
  assert.deepEqual(sent[1].mentions, [newMember]);

  // 3. Always-on leave via action="leave", cross-group profile lookup & one-time app-state contact sync
  db.upsertUserProfile({
    userKey: "group:other@g.us:user:62899112233@s.whatsapp.net",
    groupId: "other@g.us",
    rawUserId: "62899112233@s.whatsapp.net",
    pushName: "Cid Kagenou",
    role: "member",
  });
  assert.equal(db.findKnownDisplayName(["62899112233@s.whatsapp.net"], group), "Cid Kagenou");

  let resyncCalls = 0;
  let clearedKey = false;
  const syncSock = {
    authState: {
      keys: {
        set: async (data: any) => {
          if (data?.["app-state-sync-version"]?.critical_unblock_low === null) clearedKey = true;
        },
      },
    },
    resyncAppState: async (collections: string[]) => {
      assert.deepEqual(collections, ["critical_unblock_low"]);
      resyncCalls++;
      rememberWhatsAppContacts(db, [
        { id: "6287726056997@s.whatsapp.net", lid: "173839422066835@lid", name: "Al Jabbar" },
      ]);
    },
  } as unknown as WASocket;
  await syncSavedWhatsAppContacts(syncSock, db);
  // Running a second time is a no-op (one-time snapshot sync)
  await syncSavedWhatsAppContacts(syncSock, db);
  assert.equal(clearedKey, true);
  assert.equal(resyncCalls, 1);
  assert.equal(db.getContactDisplayName("173839422066835@lid"), "Al Jabbar");
  assert.equal(db.getContactDisplayName("6287726056997@s.whatsapp.net"), "Al Jabbar");
  assert.equal(db.getContactDisplayName("62899112233@s.whatsapp.net"), "Cid Kagenou");
  assert.equal(isReadableUsername("173839422066835"), false);
  assert.equal(isReadableUsername("Al Jabbar"), true);

  const resLeaveAction = await handleGroupParticipantsUpdate(fakeSock, db, {
    id: group,
    participants: ["173839422066835@lid"],
    action: "leave",
  });
  assert.equal(resLeaveAction, true);
  assert.equal(sent.length, 3);
  assert.ok(Buffer.isBuffer(sent[2].image) && sent[2].image.length > 5_000);

  // 4. Fallback to plain text if image send fails
  rejectImage = true;
  const resFallback = await handleGroupParticipantsUpdate(fakeSock, db, {
    id: group,
    participants: [newMember],
    action: "add",
  });
  assert.equal(resFallback, true);
  assert.equal(sent.length, 4);
  assert.equal(sent[3].text, "Hai @6287777! Selamat datang di Komunitas Aiko ya~ ✨");
  assert.deepEqual(sent[3].mentions, [newMember]);
});

test("admin can grant one-time link pass to member which is consumed upon sending link", async () => {
  const db = new Database(":memory:");
  const group = "12345@g.us";
  const member = "628999@s.whatsapp.net";
  setAntiLinkEnabled(db, group, true);

  // Initially 0 passes
  assert.equal(getLinkPasses(db, group, member), 0);

  // Admin grants 1 pass
  const passes = grantLinkPass(db, group, member, 1);
  assert.equal(passes, 1);
  assert.equal(getLinkPasses(db, group, member), 1);

  const messagesDeleted: proto.IMessageKey[] = [];
  const messagesSent: { target: string; text: string }[] = [];

  const fakeSock = {
    sendMessage: async (target: string, payload: any) => {
      if (payload.delete) {
        messagesDeleted.push(payload.delete);
      } else if (payload.text) {
        messagesSent.push({ target, text: payload.text });
      }
    },
  } as unknown as WASocket;

  const key1: proto.IMessageKey = { remoteJid: group, id: "msg_pass_1" };

  // 1. Member sends link with pass -> Allowed! No message deletion, no warn!
  const resAllowed = await processAntiLink(
    fakeSock,
    db,
    group,
    member,
    "ini link portfolio aku ya https://github.com/my-project",
    key1,
    false, // not admin
    true,  // bot is admin
  );
  assert.equal(resAllowed.handled, true);
  assert.equal(resAllowed.action, "allowed");
  assert.equal(messagesDeleted.length, 0); // NOT deleted!
  assert.equal(getLinkPasses(db, group, member), 0); // Consumed!
  assert.equal(messagesSent.length, 0);

  // 2. Member sends a second link -> Warned & deleted (pass already used)
  const key2: proto.IMessageKey = { remoteJid: group, id: "msg_pass_2" };
  const resSecond = await processAntiLink(
    fakeSock,
    db,
    group,
    member,
    "ini link kedua https://spam.com",
    key2,
    false,
    true,
  );
  assert.equal(resSecond.handled, true);
  assert.equal(resSecond.action, "warned");
  assert.equal(messagesDeleted.length, 1); // Deleted this time!

  // 3. Test revokeLinkPass
  grantLinkPass(db, group, member, 2);
  assert.equal(getLinkPasses(db, group, member), 2);
  revokeLinkPass(db, group, member);
  assert.equal(getLinkPasses(db, group, member), 0);
});

test("fetchMemberAvatarBuffer prioritizes phone JID and falls back to preview when image returns undefined", async () => {
  const jpegBytes = await sharp({
    create: { width: 160, height: 160, channels: 3, background: { r: 210, g: 70, b: 130 } },
  })
    .jpeg()
    .toBuffer();

  const calls: Array<{ jid: string; type?: string }> = [];
  const fakeSock = {
    profilePictureUrl: async (jid: string, type?: string) => {
      calls.push({ jid, type });
      // Simulate WhatsApp returning undefined (no throw!) for "image", while "preview" has a valid CDN URL
      if (jid === "6287726056997@s.whatsapp.net" && type === "image") return undefined;
      if (jid === "6287726056997@s.whatsapp.net" && type === "preview") {
        return "https://pps.whatsapp.net/v/t61.24694-24/mock-preview.jpg";
      }
      throw new Error("item-not-found");
    },
  } as unknown as WASocket;

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(new Uint8Array(jpegBytes), {
      status: 200,
      headers: { "content-type": "image/jpeg", "content-length": String(jpegBytes.length) },
    })) as typeof fetch;

  try {
    // Even if @lid is passed first, phone JID must be tried first, and "preview" tried after undefined "image"
    const buf = await fetchMemberAvatarBuffer(fakeSock, [
      "173839422066835@lid",
      "6287726056997@s.whatsapp.net",
    ]);
    assert.ok(buf && buf.length === jpegBytes.length);
    assert.deepEqual(calls, [
      { jid: "6287726056997@s.whatsapp.net", type: "image" },
      { jid: "6287726056997@s.whatsapp.net", type: "preview" },
    ]);

    // Verify circular masking works cleanly on a 3-channel RGB JPEG avatar buffer
    const cardPng = await renderGroupMembershipCard({
      kind: "welcome",
      groupName: "Lincoln Family S4",
      memberName: null,
      memberPhoneJid: "6287726056997@s.whatsapp.net",
      memberCount: 67,
      avatarBuffer: buf,
    });
    const meta = await sharp(cardPng).metadata();
    assert.equal(meta.format, "png");
    assert.equal(meta.width, 1024);
    assert.equal(meta.height, 576);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

