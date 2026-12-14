import { test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { makeEventBuffer } from "@whiskeysockets/baileys";
import pino from "pino";
import { guardEventBuffer, installSignalSessionGuard, WAConnection } from "../src/bot/connection";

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

test("Signal guard stays safe on Baileys v7 Rust libsignal and getMessage isolates fromMe keys", () => {
  assert.doesNotThrow(() => installSignalSessionGuard());
  const libsignal = require("libsignal");
  assert.equal(typeof libsignal.decrypt, "function");

  const conn = new WAConnection("auth_info_baileys_test_cache", false);
  const incomingMsg = { conversation: "received from peer" };
  const outgoingMsg = { conversation: "sent by bot" };
  conn.rememberMessage(
    { remoteJid: "628111@s.whatsapp.net", id: "MSG1", fromMe: false },
    incomingMsg,
  );
  conn.rememberMessage(
    { remoteJid: "628111@s.whatsapp.net", id: "MSG1", fromMe: true },
    outgoingMsg,
  );
  assert.deepEqual(
    conn.getCachedMessage({ remoteJid: "628111@s.whatsapp.net", id: "MSG1", fromMe: false }),
    incomingMsg,
  );
  assert.deepEqual(
    conn.getCachedMessage({ remoteJid: "628111@s.whatsapp.net", id: "MSG1", fromMe: true }),
    outgoingMsg,
  );
  assert.equal(
    conn.getCachedMessage({ remoteJid: "628999@s.whatsapp.net", id: "MSG1", fromMe: true }),
    undefined,
  );
});
