import { test } from "node:test";
import assert from "node:assert/strict";
import { proto, WASocket } from "@whiskeysockets/baileys";
import { StickerAlbums } from "../src/bot/sticker-albums";
import { setupRouter } from "../src/bot/router";
import { Database } from "../src/db/database";
import { mkdtempSync, unlinkSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const chat = "628222@s.whatsapp.net";
const header = (count = 9): proto.IWebMessageInfo => ({key: {remoteJid: chat, id: "album"}, message: {albumMessage: {expectedImageCount: count}}});
const photo = (n: number): proto.IWebMessageInfo => ({key: {remoteJid: chat, id: `photo-${n}`}, message: {
  imageMessage: {url: `photo-${n}`},
  messageContextInfo: {messageAssociation: {parentMessageKey: {remoteJid: chat, id: "album"}}},
}});

test("albums correlate explicit parent IDs, deduplicate and expire without mixing chats", () => {
  let now = 0;
  const cache = new StickerAlbums(() => now);
  cache.remember(photo(1)); // child can arrive before header
  cache.remember(header(2));
  cache.remember(photo(1));
  cache.remember(photo(2));
  cache.remember({key: {remoteJid: chat, id: "unrelated"}, message: {imageMessage: {url: "other"}}});
  assert.equal(cache.resolve(chat, "album")?.media.length, 2);
  assert.equal(cache.resolve(chat, "photo-1")?.media.length, 2);
  assert.equal(cache.resolve("other@s.whatsapp.net", "album"), undefined);
  assert.equal(cache.resolve(chat, "unrelated"), undefined);
  now = 30 * 60_000;
  assert.equal(cache.resolve(chat, "album"), undefined);
});

test("unlinked album burst requires exact counts, same sender and no competing album", () => {
  const cache = new StickerAlbums(() => 100_000);
  cache.remember({...header(2), messageTimestamp: 100});
  const unlinked = (n: number): proto.IWebMessageInfo => ({...photo(n), messageTimestamp: 101,
    message: {imageMessage: {url: `photo-${n}`}}});
  cache.remember(unlinked(1));
  assert.equal(cache.resolve(chat, "album")?.media.length, 0);
  cache.remember({...unlinked(8), key: {remoteJid: "other@s.whatsapp.net", id: "foreign"}});
  assert.equal(cache.resolve(chat, "album")?.media.length, 0);
  cache.remember(unlinked(2));
  assert.equal(cache.resolve(chat, "album")?.media.length, 2);
  cache.remember({...header(2), key: {remoteJid: chat, id: "second-album"}, messageTimestamp: 102});
  assert.equal(cache.resolve(chat, "album")?.media.length, 0);
});

test("album association survives an outer disappearing-message envelope", () => {
  const cache = new StickerAlbums(() => 200_000);
  cache.remember({...header(2), messageTimestamp: 100});
  for (const n of [1, 2]) {
    cache.remember({...photo(n), messageTimestamp: 130, message: {
      messageContextInfo: photo(n).message!.messageContextInfo,
      ephemeralMessage: { message: { associatedChildMessage: { message: {
        imageMessage: { url: `photo-${n}` },
      } } } },
    }});
  }
  assert.equal(cache.resolve(chat, "album")?.media.length, 2);
});

test("private album children can reference the recipient's own LID in the parent key", () => {
  const ownLid = "147275116507185@lid";
  const cache = new StickerAlbums(() => 200_000, undefined, [ownLid]);
  cache.remember({...header(3), messageTimestamp: 100});
  for (const n of [1, 2, 3]) cache.remember({...photo(n), messageTimestamp: 101,
    message: {...photo(n).message, messageContextInfo: {messageAssociation: {
      associationType: 1,
      parentMessageKey: {remoteJid: ownLid, fromMe: true, id: "album"},
    }}},
  });
  assert.equal(cache.resolve(chat, "album")?.media.length, 3);

  const otherChat = "628333@s.whatsapp.net";
  cache.remember({...photo(4), key: {remoteJid: otherChat, id: "foreign-photo"}});
  assert.equal(cache.resolve(chat, "album")?.media.length, 3);
});

test("recipient album aliases never accept unknown accounts, wrong direction, or foreign groups", () => {
  const ownLid = "147275116507185@lid";
  const cache = new StickerAlbums(() => 200_000, undefined, [ownLid]);
  cache.remember({...header(1), messageTimestamp: 100});
  for (const [n, remoteJid, fromMe] of [[1, "999999999999999@lid", true], [2, ownLid, false]] as const) {
    cache.remember({...photo(n), messageTimestamp: 101, message: {...photo(n).message,
      messageContextInfo: {messageAssociation: {parentMessageKey: {remoteJid, fromMe, id: "album"}}},
    }});
  }
  assert.equal(cache.resolve(chat, "album")?.media.length, 0);
  const group = "test@g.us";
  cache.remember({...header(1), key: {remoteJid: group, id: "album", participant: chat}, messageTimestamp: 100});
  cache.remember({...photo(3), key: {remoteJid: group, id: "group-photo", participant: chat}, messageTimestamp: 101,
    message: {...photo(3).message, messageContextInfo: {messageAssociation: {
      parentMessageKey: {remoteJid: ownLid, fromMe: true, id: "album"},
    }}},
  });
  assert.equal(cache.resolve(group, "album")?.media.length, 0);
});

test("unlinked album photos tolerate header timestamp arriving one second later", () => {
  const cache = new StickerAlbums(() => 200_000);
  cache.remember({...header(2), messageTimestamp: 100});
  for (const n of [1, 2]) cache.remember({...photo(n), messageTimestamp: 99,
    message: { imageMessage: { url: `photo-${n}` } },
  });
  assert.equal(cache.resolve(chat, "album")?.media.length, 2);
});

test("quoted album counts prevent partial conversion when only linked children were received", () => {
  const cache = new StickerAlbums(() => 100_000);
  cache.remember(photo(1));
  const album = cache.resolve(chat, "album", {expectedImageCount: 3});
  assert.equal(album?.media.length, 1);
  assert.equal(album?.expected, 3);
});

test("album wait accepts late children and ends when the bounded wait expires", async () => {
  const cache = new StickerAlbums(() => 100_000);
  cache.remember(header(2));
  cache.remember(photo(1));
  const waiting = cache.waitFor(chat, "album", undefined, 500);
  cache.remember(photo(2));
  assert.equal((await waiting)?.media.length, 2);
  assert.equal(await cache.waitFor(chat, "missing-album", undefined, 1), undefined);
});

test("album download keys survive a backend/database restart and expire after thirty minutes", () => {
  const directory = mkdtempSync(path.join(tmpdir(), "aiko-album-test-"));
  const filename = path.join(directory, "albums.db");
  let db = new Database(filename);
  let now = 100_000;
  try {
    const original = new StickerAlbums(() => now, db);
    original.remember(header(1));
    const item = photo(1);
    item.message!.imageMessage!.mediaKey = Buffer.alloc(32, 7);
    item.message!.imageMessage!.jpegThumbnail = Buffer.alloc(10_000, 9);
    original.remember(item);
    db.close();
    db = new Database(filename);
    const restored = new StickerAlbums(() => now, db);
    const media = restored.resolve(chat, "album")?.media;
    assert.equal(media?.length, 1);
    assert.deepEqual(Buffer.from(media![0].imageMessage!.mediaKey!), Buffer.alloc(32, 7));
    assert.equal(media![0].imageMessage!.jpegThumbnail?.length || 0, 0);
    assert.equal(restored.resolve("other@s.whatsapp.net", "album"), undefined);
    now += 30 * 60_000;
    assert.equal(new StickerAlbums(() => now, db).resolve(chat, "album"), undefined);
  } finally {
    db.close();
    unlinkSync(filename);
    rmdirSync(directory);
  }
});

test("a damaged saved album entry does not prevent restoring other photos", () => {
  const db = new Database(":memory:");
  try {
    const original = new StickerAlbums(() => 100_000, db);
    original.remember(header(1));
    original.remember(photo(1));
    const saved = db.getSetting<any[]>("sticker:albums:v1", []);
    db.setSetting("sticker:albums:v1", [null, {...saved[1], id: "invalid", content: "invalid"}, ...saved]);
    const restored = new StickerAlbums(() => 100_000, db);
    assert.equal(restored.resolve(chat, "album")?.media.length, 1);
    assert.equal(db.getSetting<any[]>("sticker:albums:v1", []).length, 2);
  } finally {
    db.close();
  }
});

test("router converts the received recipient-perspective album, including after reconnect", async () => {
  const db = new Database(":memory:");
  db.setSetting("features", {aiChat: true, privateChat: true});
  const ownLid = "147275116507185@lid";
  let handler: (event: any) => Promise<void> = async () => {};
  const sent: any[] = [];
  const sock = {
    user: {id: "628111:7@s.whatsapp.net"},
    authState: {creds: {me: {id: "628111:7@s.whatsapp.net", lid: ownLid}}},
    ev: {on: (_: string, fn: typeof handler) => {handler = fn;}},
    sendMessage: async (_: string, payload: any) => {sent.push(payload);},
  } as unknown as WASocket;
  const attach = () => setupRouter(sock, db, undefined,
    async () => { throw new Error("Sticker uploads must not invoke chat AI"); },
    async () => { throw new Error("Sticker uploads must not invoke vision"); },
    async () => Buffer.from("converted sticker"));
  const command: proto.IWebMessageInfo = {key: {remoteJid: chat, id: "recipient-command"}, message: {
    extendedTextMessage: {text: ".s", contextInfo: {stanzaId: "album", quotedMessage: {albumMessage: {}}}},
  }};
  try {
    attach();
    const photos = [1, 2, 3].map(n => ({...photo(n), message: {...photo(n).message,
      messageContextInfo: {messageAssociation: {
        associationType: 1,
        parentMessageKey: {remoteJid: ownLid, fromMe: true, id: "album"},
      }},
    }}));
    await handler({type: "notify", messages: [header(3), ...photos]});
    assert.deepEqual(sent, []);
    await handler({type: "notify", messages: [command]});
    assert.equal(sent.filter(item => item.sticker).length, 3);
    sent.length = 0;
    attach();
    await handler({type: "notify", messages: [command]});
    assert.equal(sent.filter(item => item.sticker).length, 3);
  } finally {
    db.close();
  }
});

test("reply .s converts nine album photos sequentially, handles failures and respects feature switch", async () => {
  const db = new Database(":memory:");
  db.setSetting("features", {aiChat: false});
  let handler: (event: any) => Promise<void> = async () => {};
  const sent: any[] = [];
  let active = 0;
  let converted = 0;
  let fail = false;
  const sock = {
    user: {id: "628111@s.whatsapp.net"},
    ev: {on: (_: string, fn: typeof handler) => {handler = fn;}},
    sendMessage: async (_: string, payload: any) => {sent.push(payload);},
  } as unknown as WASocket;
  setupRouter(sock, db, undefined, undefined, undefined, async content => {
    assert.equal(++active, 1);
    await Promise.resolve();
    active--;
    converted++;
    if (fail && content.imageMessage?.url === "photo-2") throw new Error("test download failure");
    return Buffer.from("test sticker");
  });
  const command: proto.IWebMessageInfo = {key: {remoteJid: chat, id: "command"}, message: {
    extendedTextMessage: {text: ".s", contextInfo: {stanzaId: "album", quotedMessage: header().message}},
  }};
  const deliver = (messages: proto.IWebMessageInfo[]) => handler({type: "notify", messages});
  try {
    await deliver([header(), photo(0), command]);
    assert.equal(converted, 0);
    assert.match(sent.at(-1).text, /belum lengkap/);
    sent.length = 0;
    // Pre-indexing handles a command arriving in the same batch as remaining images.
    await deliver([command, ...Array.from({length: 9}, (_, n) => photo(n))]);
    assert.equal(converted, 9);
    assert.equal(sent.filter(m => m.sticker).length, 9);
    // Media can arrive as append, without the parent association decoded.
    const unlinkedPhotos = Array.from({length: 9}, (_, n) => ({...photo(n),
      message: {imageMessage: {url: `photo-${n}`}}}));
    await handler({type: "append", messages: unlinkedPhotos});
    fail = true;
    await deliver([command]);
    assert.match(sent.at(-1).text, /8\/9 stiker berhasil/);
    db.setSetting("features", {sticker: false});
    await deliver([command]);
    assert.equal(converted, 18);
    assert.match(sent.at(-1).text, /dinonaktifkan/);
  } finally {
    db.close();
  }
});
