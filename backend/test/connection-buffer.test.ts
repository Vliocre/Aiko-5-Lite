import { test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { makeEventBuffer } from "@whiskeysockets/baileys";
import pino from "pino";
import { guardEventBuffer, installSignalSessionGuard } from "../src/bot/connection";

test("internal Baileys buffered functions deliver messages across repeated batches", async () => {
  const ev = makeEventBuffer(pino({ level: "silent" }));
  const stop = guardEventBuffer(ev);
  const received: string[] = [];
  ev.on("messages.upsert", ({ messages }) => {
    received.push(...messages.map(m => m.key.id!));
  });
  const queue = ev.createBufferedFunction(async (id: string) => {
    ev.emit("messages.upsert", {
      type: "notify",
      messages: [{ key: { id, remoteJid: "test@s.whatsapp.net" }, message: { conversation: "hai" } }],
    });
  });
  try {
    await queue("first");
    assert.deepEqual(received, []);
    await delay(160);
    assert.deepEqual(received, ["first"]);
    assert.equal(ev.isBuffering(), false);
    await queue("second");
    await delay(160);
    assert.deepEqual(received, ["first", "second"]);
    await queue("normal-flush");
    ev.flush();
    await delay(160);
    assert.deepEqual(received, ["first", "second", "normal-flush"]);
  } finally {
    stop();
  }
});

test("stopping the buffer guard leaves the old socket untouched", async () => {
  const ev = makeEventBuffer(pino({ level: "silent" }));
  const stop = guardEventBuffer(ev);
  stop();
  stop();
  ev.buffer();
  await delay(160);
  assert.equal(ev.isBuffering(), true);
  ev.flush();
});

test("Signal guard preserves decryption errors instead of reporting missing sessions", async () => {
  installSignalSessionGuard();
  const { SessionCipher, SessionRecord, ProtocolAddress, curve } = require("libsignal");
  const session = SessionRecord.createEntry();
  const identity = curve.generateKeyPair();
  session.registrationId = 1;
  session.currentRatchet = {
    ephemeralKeyPair: curve.generateKeyPair(),
    lastRemoteEphemeralKey: identity.pubKey,
    previousCounter: 0,
    rootKey: Buffer.alloc(32),
  };
  session.indexInfo = {
    baseKey: identity.pubKey, baseKeyType: 1,
    closed: -1, used: 1, created: 1, remoteIdentityKey: identity.pubKey,
  };
  const before = session.serialize();
  const cipher = new SessionCipher({}, new ProtocolAddress("regression", 1));
  await assert.rejects(
    cipher.decryptWithSessions(Buffer.from([0]), [session]),
    /Incompatible version number on WhisperMessage/,
  );
  assert.deepEqual(session.serialize(), before);
  await assert.rejects(cipher.decryptWithSessions(Buffer.from([0]), []), /No sessions available/);
});
