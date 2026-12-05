import { test } from "node:test";
import assert from "node:assert/strict";
import { WASocket } from "@whiskeysockets/baileys";
import { Database } from "../src/db/database";
import { setupRouter } from "../src/bot/router";
import { setActiveWhatsAppModel } from "../src/models";
import {
  DEFAULT_TOXIC_WORDS,
  addCustomToxicWord,
  detectToxicWord,
  getActiveToxicWords,
  getAntiToxicMode,
  isAntiToxicEnabled,
  maskToxicWord,
  removeToxicWord,
} from "../src/bot/group-antitoxic";

test("detectToxicWord catches core profanity, NSFW terms, and evasion tricks without false positives", () => {
  // Direct user-requested words & punctuation
  for (const sample of [
    "dasar anjing!",
    "bangsat banget lu",
    "kontol?",
    "jangan bahas seks di sini",
    "mau ngewe",
    "ngentot lu",
    "memek",
  ]) {
    assert.ok(detectToxicWord(sample), `expected toxic hit for: ${sample}`);
  }

  // Evasion techniques: leetspeak, stretched letters, inline obfuscators, spaced letters, affixes, zero-width
  for (const evasion of [
    "4nj1ng banget",
    "k0nt0l",
    "m3m3k",
    "b4ngs4t",
    "53ks",
    "anjiiinggg",
    "ngeeweee",
    "a.n.j.i.n.g",
    "k*nt*l",
    "anj*ng",
    "k*ntol",
    "halo!anjing",
    "m_e_m_e_k",
    "a n j i n g",
    "k o n t o l",
    "anjingnya nyebelin",
    "ngentotin",
    "dientot",
    "k\u200bontol",
    "áñjîng",
  ]) {
    assert.ok(detectToxicWord(evasion), `expected evasion hit for: ${evasion}`);
  }

  // Benign Indonesian sentences must NEVER false-positive
  for (const clean of [
    "tolong dengarkan dengan seksama ya teman-teman",
    "silakan masuk ke grup",
    "cewek itu santai banget orangnya",
    "kasus ini menarik buat dipelajari",
    "hari ini aku pakai baju biru",
    "semester ini aku ambil 24 SKS",
    "@628555000111 halo apa kabar",
    "https://example.com/seksama",
  ]) {
    assert.equal(detectToxicWord(clean), null, `unexpected false positive for: ${clean}`);
  }
});

test("custom toxic words and default exclusions are isolated per group and masked safely", () => {
  const db = new Database(":memory:");
  try {
    const groupA = "groupA@g.us";
    const groupB = "groupB@g.us";

    assert.equal(addCustomToxicWord(db, groupA, "a").added, false);
    assert.equal(addCustomToxicWord(db, groupA, "toxicbanget").added, true);
    assert.equal(addCustomToxicWord(db, groupA, "dasar cupu").added, true);

    assert.ok(detectToxicWord("kamu toxicbanget sih", getActiveToxicWords(db, groupA)));
    assert.ok(detectToxicWord("eh dasar cupu banget", getActiveToxicWords(db, groupA)));
    assert.equal(detectToxicWord("kamu toxicbanget sih", getActiveToxicWords(db, groupB)), null);

    // Exclude a built-in default word for groupA only
    const rmDefault = removeToxicWord(db, groupA, "bego");
    assert.equal(rmDefault.removed, true);
    assert.equal(rmDefault.source, "default");
    assert.equal(detectToxicWord("bego", getActiveToxicWords(db, groupA)), null);
    assert.ok(detectToxicWord("bego", getActiveToxicWords(db, groupB)));

    // Re-enabling excluded default word via addCustomToxicWord restores it cleanly
    assert.equal(addCustomToxicWord(db, groupA, "bego").added, true);
    assert.ok(detectToxicWord("bego", getActiveToxicWords(db, groupA)));

    // Remove custom word
    const rmCustom = removeToxicWord(db, groupA, "toxicbanget");
    assert.equal(rmCustom.removed, true);
    assert.equal(rmCustom.source, "custom");
    assert.equal(detectToxicWord("toxicbanget", getActiveToxicWords(db, groupA)), null);

    assert.equal(maskToxicWord("anjing"), "a****g");
    assert.equal(maskToxicWord("asu"), "a*u");
  } finally {
    db.close();
  }
});

test("router enforces Aiko 5 Sakura anti-toxic delete/warn/kick modes, admin exemptions, and commands", async () => {
  const db = new Database(":memory:");
  const groupId = "group@g.us";
  db.updateGroupSettings(groupId, { name: "Test Group" });
  // Ensure anti-toxic still runs even when Owner-Only mode is enabled
  db.setSetting("features:owner_only", true);

  let handler: (event: any) => Promise<void> = async () => {};
  const sent: Array<{ text?: string; deleteKey?: any; mentions?: string[] }> = [];
  const kicks: string[] = [];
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
        { id: "member@lid", jid: "628333@s.whatsapp.net", admin: null },
      ],
    }),
    groupParticipantsUpdate: async (_id: string, members: string[], action: string) => {
      if (action === "remove") kicks.push(...members);
      return members.map(jid => ({ jid, status: "200" }));
    },
    sendMessage: async (_id: string, payload: any) => {
      sent.push({
        text: payload.text || payload.caption,
        deleteKey: payload.delete,
        mentions: payload.mentions,
      });
    },
    sendPresenceUpdate: async () => {},
  } as unknown as WASocket;

  setupRouter(sock, db, undefined, async () => {
    aiCalls++;
    return { reply: "balasan ai", mood_change: 0, affection_change: 0, expression: "happy" };
  });

  let msgCounter = 0;
  async function sendMsg(text: string, sender = "member@lid") {
    const before = sent.length;
    const id = `msg-${++msgCounter}`;
    await handler({
      type: "notify",
      messages: [
        {
          key: { id, remoteJid: groupId, participant: sender },
          pushName: sender === "admin@lid" ? "Admin" : "Member",
          message: { conversation: text },
        },
      ],
    });
    return { id, outgoing: sent.slice(before) };
  }

  try {
    // Non-admin cannot toggle anti-toxic
    await sendMsg(".antitoxic on", "member@lid");
    assert.equal(isAntiToxicEnabled(db, groupId), false);

    // Admin enables anti-toxic -> default mode is WARN (delete + warn + auto-kick)
    const enabledRes = await sendMsg(".antitoxic on", "admin@lid");
    assert.equal(isAntiToxicEnabled(db, groupId), true);
    assert.equal(getAntiToxicMode(db, groupId), "warn");
    assert.match(enabledRes.outgoing.at(-1)?.text || "", /WARN/);

    // Member sends toxic message -> immediately deleted via admin delete key + incremented warn without echoing slur
    const toxic1 = await sendMsg("dasar anjing lu!", "member@lid");
    assert.equal(toxic1.outgoing.length, 2);
    assert.equal(toxic1.outgoing[0].deleteKey?.id, toxic1.id);
    assert.match(toxic1.outgoing[1].text || "", /Peringatan: \*1\/3\*/i);
    assert.doesNotMatch(toxic1.outgoing[1].text || "", /anjing/i);
    assert.equal(db.getWarnCount("member@lid", groupId), 1);
    assert.equal(aiCalls, 0);

    // Ellipsis-prefixed toxic attempt ("...ngentot") is also caught, deleted, and increments warn to 2/3
    const toxicDots = await sendMsg("...ngentot", "member@lid");
    assert.equal(toxicDots.outgoing[0].deleteKey?.id, toxicDots.id);
    assert.equal(db.getWarnCount("member@lid", groupId), 2);

    // Benign message ("seksama") is NOT deleted
    const benign = await sendMsg("dengarkan dengan seksama ya", "member@lid");
    assert.equal(benign.outgoing.length, 0);

    // Admin is exempt from deletion
    const adminMsg = await sendMsg("jangan bilang anjing di grup ya", "admin@lid");
    assert.equal(adminMsg.outgoing.filter((o) => o.deleteKey).length, 0);

    // Explicitly switching to DELETE mode deletes without incrementing warn
    await sendMsg(".setantitoxic delete", "admin@lid");
    assert.equal(getAntiToxicMode(db, groupId), "delete");
    const delOnly = await sendMsg("kontol", "member@lid");
    assert.equal(delOnly.outgoing[0].deleteKey?.id, delOnly.id);
    assert.equal(db.getWarnCount("member@lid", groupId), 2);

    // Reset warns & test WARN auto-kick with maxwarn=2 -> warns once, then auto-kicks on 2nd offense & resets warns
    db.resetWarn("member@lid", groupId);
    await sendMsg(".setwarn 2", "admin@lid");
    await sendMsg(".setantitoxic warn", "admin@lid");
    assert.equal(getAntiToxicMode(db, groupId), "warn");

    const w1 = await sendMsg("k0nt0l", "member@lid");
    assert.equal(w1.outgoing[0].deleteKey?.id, w1.id);
    assert.equal(db.getWarnCount("member@lid", groupId), 1);
    assert.equal(kicks.length, 0);

    const w2 = await sendMsg("m3m3k", "member@lid");
    assert.equal(w2.outgoing[0].deleteKey?.id, w2.id);
    assert.deepEqual(kicks, ["member@lid"]);
    assert.equal(db.getWarnCount("member@lid", groupId), 0);

    // Switch to KICK mode -> deletes and kicks immediately
    kicks.length = 0;
    await sendMsg(".setantitoxic kick", "admin@lid");
    const k1 = await sendMsg("ngewe", "member@lid");
    assert.equal(k1.outgoing[0].deleteKey?.id, k1.id);
    assert.deepEqual(kicks, ["member@lid"]);

    // Admin custom word commands (.addtoxic, .listtoxic, .deltoxic)
    const addRes = await sendMsg(".addtoxic katabaru", "admin@lid");
    assert.match(addRes.outgoing[0].text || "", /k\*\*\*\*u/);
    await sendMsg(".deltoxic bego", "admin@lid");
    db.setSetting("features:group_moderation_only", true);
    for (const command of [".toxiclist", ".listtoxic"]) {
      const listRes = await sendMsg(command, "admin@lid");
      const text = listRes.outgoing.find(item => item.text)?.text || "";
      assert.match(text, /Filter Anti-Toxic/);
      assert.match(text, /Kata tambahan grup \(1\)/);
      assert.ok(text.split("\n").includes("- katabaru"));
      for (const word of DEFAULT_TOXIC_WORDS) {
        assert.ok(text.split("\n").includes(`- ${word}${word === "bego" ? " (dikecualikan)" : ""}`), word);
      }
      assert.ok(text.includes(`Total ${getActiveToxicWords(db, groupId).length} kata aktif`));
      assert.ok(!text.includes("*"));
    }
    db.setSetting("features:group_moderation_only", false);
    const delRes = await sendMsg(".deltoxic katabaru", "admin@lid");
    assert.match(delRes.outgoing[0].text || "", /berhasil dihapus/);

    // Menu shows Anti-toxic status and guide
    const menuRes = await sendMsg(".aiko grup", "admin@lid");
    assert.match(menuRes.outgoing[0].text || "", /Anti-toxic:/i);
    assert.match(menuRes.outgoing[0].text || "", /\.antitoxic on/);

    // Switching WhatsApp model away from Aiko 5 Sakura disables Sakura-exclusive anti-toxic commands/filter
    setActiveWhatsAppModel(db, "aiko-4.0-peony");
    const gatedCmd = await sendMsg(".antitoxic on", "admin@lid");
    assert.match(gatedCmd.outgoing[0].text || "", /khusus tersedia di Aiko 5 Sakura/i);
    const nonSakuraMsg = await sendMsg("anjing", "member@lid");
    assert.equal(nonSakuraMsg.outgoing.filter((o) => o.deleteKey).length, 0);
  } finally {
    db.close();
  }
});
