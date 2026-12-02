import test from "node:test";
import assert from "node:assert/strict";
import { WASocket } from "@whiskeysockets/baileys";
import { cacheGroupMetadata } from "../src/bot/group-metadata-cache";

test("metadata lookups share one request and invalidate after participant changes", async () => {
  let requests = 0;
  let now = 100;
  const events = new Map<string, Function>();
  const socket = {
    groupMetadata: async () => {
      requests++;
      await Promise.resolve();
      return { id: "g@g.us", participants: [] };
    },
    ev: { on: (name: string, handler: Function) => { events.set(name, handler); } },
  } as unknown as WASocket;
  cacheGroupMetadata(socket, () => now);
  await Promise.all(Array.from({ length: 20 }, () => socket.groupMetadata("g@g.us")));
  assert.equal(requests, 1);
  await socket.groupMetadata("g@g.us");
  assert.equal(requests, 1);
  events.get("group-participants.update")!({ id: "g@g.us" });
  await socket.groupMetadata("g@g.us");
  assert.equal(requests, 2);
  now += 60_001;
  await socket.groupMetadata("g@g.us");
  assert.equal(requests, 3);
});

test("rate limit delays retries across groups, then allows recovery", async () => {
  let requests = 0;
  let now = 100;
  const socket = {
    groupMetadata: async () => {
      requests++;
      if (requests === 1) throw Object.assign(new Error("rate-overlimit"), { data: 429 });
      return { id: "g@g.us", participants: [] };
    },
    ev: { on: () => {} },
  } as unknown as WASocket;
  cacheGroupMetadata(socket, () => now);
  await assert.rejects(socket.groupMetadata("g@g.us"), /rate-overlimit/);
  await assert.rejects(socket.groupMetadata("other@g.us"), /rate-overlimit/);
  assert.equal(requests, 1);
  now += 60_001;
  await socket.groupMetadata("g@g.us");
  assert.equal(requests, 2);
});
