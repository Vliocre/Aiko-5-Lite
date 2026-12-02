import { test } from "node:test";
import assert from "node:assert/strict";
import { WASocket } from "@whiskeysockets/baileys";
import { Database } from "../src/db/database";
import { setupRouter } from "../src/bot/router";
import {
  ActiveTaskRegistry,
  CancelledError,
  isAbortError,
} from "../src/bot/cancel";
import { downloadTikTok, enhanceVideoForHdStatus, tiktokLink } from "../src/bot/tiktok";
import { downloadInstagram, instagramLink } from "../src/bot/instagram";

test("ActiveTaskRegistry scopes cancellation by sender, admin/chat, and global owner override", () => {
  const reg = new ActiveTaskRegistry();
  const t1 = reg.register("groupA@g.us", "member1@s.whatsapp.net", ".tt");
  const t2 = reg.register("groupA@g.us", "member2@s.whatsapp.net", ".ig");
  const t3 = reg.register("dm@s.whatsapp.net", "owner@s.whatsapp.net", ".sw");

  assert.equal(reg.activeCount(), 3);
  assert.equal(reg.has(t1.id), true);

  // Member 1 cancels only their own task in groupA
  const c1 = reg.cancelFor("groupA@g.us", "member1@s.whatsapp.net", {
    canCancelOthers: false,
  });
  assert.deepEqual(c1.map((t) => t.id), [t1.id]);
  assert.equal(t1.controller.signal.aborted, true);
  assert.equal(isAbortError(t1.controller.signal.reason), true);
  assert.equal(t2.controller.signal.aborted, false);
  assert.equal(t3.controller.signal.aborted, false);
  assert.equal(reg.has(t1.id), false);

  // Member 1 tries again -> nothing left for them even though groupA still has t2
  assert.equal(reg.hasAnyInChat("groupA@g.us"), true);
  assert.deepEqual(
    reg.cancelFor("groupA@g.us", "member1@s.whatsapp.net", {
      canCancelOthers: false,
    }),
    [],
  );

  // Admin cancels remaining task in groupA, leaving DM task untouched
  const c2 = reg.cancelFor("groupA@g.us", "admin@s.whatsapp.net", {
    canCancelOthers: true,
  });
  assert.deepEqual(c2.map((t) => t.id), [t2.id]);
  assert.equal(t2.controller.signal.aborted, true);
  assert.equal(t3.controller.signal.aborted, false);

  // Owner global cancel clears remaining DM task
  const c3 = reg.cancelFor("groupA@g.us", "owner@s.whatsapp.net", {
    canCancelOthers: true,
    cancelAllChats: true,
  });
  assert.deepEqual(c3.map((t) => t.id), [t3.id]);
  assert.equal(t3.controller.signal.aborted, true);
  assert.equal(reg.activeCount(), 0);
});

test("router .cancel and .batal abort active .hd status in real time, enforce permissions, release locks, and avoid error spam", async () => {
  const prevOwner = process.env.OWNER_NUMBER;
  process.env.OWNER_NUMBER = "6282222222222";
  const db = new Database(":memory:");
  db.updateGroupSettings("test@g.us", { name: "Test" });

  let handler: (packet: any) => Promise<void> = async () => {};
  const sent: Array<{ chatId: string; text?: string }> = [];
  let downloadCalls = 0;
  let activeDownloadSignal: AbortSignal | undefined;
  let notifyDownloadStarted: (() => void) | null = null;
  let waitDownloadStarted = new Promise<void>((resolve) => {
    notifyDownloadStarted = resolve;
  });

  const sock = {
    user: { id: "6281111111111@s.whatsapp.net" },
    ev: {
      on: (_name: string, cb: typeof handler) => {
        handler = cb;
      },
    },
    groupMetadata: async () => ({
      participants: [
        { id: "6281111111111@s.whatsapp.net", admin: "admin" },
        { id: "admin@lid", jid: "6282222222222@s.whatsapp.net", admin: "admin" },
        { id: "member1@lid", jid: "6283333333333@s.whatsapp.net" },
        { id: "member2@lid", jid: "6284444444444@s.whatsapp.net" },
      ],
    }),
    sendMessage: async (chatId: string, msg: any) => {
      sent.push({ chatId, text: msg?.text ?? msg?.caption });
    },
  } as unknown as WASocket;

  const controllableDownload = async (
    _media: any,
    _type: any,
    _maxBytes?: number,
    signal?: AbortSignal,
  ): Promise<Buffer> => {
    downloadCalls++;
    activeDownloadSignal = signal;
    notifyDownloadStarted?.();
    return await new Promise<Buffer>((_resolve, reject) => {
      if (signal?.aborted) {
        reject(signal.reason || new CancelledError(".hd status"));
        return;
      }
      signal?.addEventListener(
        "abort",
        () => reject(signal.reason || new CancelledError(".hd status")),
        { once: true },
      );
    });
  };

  setupRouter(
    sock,
    db,
    undefined,
    async () => {
      throw new Error("Commands must not invoke AI");
    },
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    controllableDownload as any,
  );

  const sendMsg = (
    text: string,
    sender: string,
    chatId = "test@g.us",
    quotedVideo = false,
  ) =>
    handler({
      type: "notify",
      messages: [
        {
          key: {
            remoteJid: chatId,
            participant: chatId.endsWith("@g.us") ? sender : undefined,
            id: `m_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          },
          pushName: "Tester",
          message: {
            extendedTextMessage: {
              text,
              contextInfo: quotedVideo
                ? {
                    quotedMessage: {
                      videoMessage: {
                        mimetype: "video/mp4",
                        fileLength: 1024,
                      },
                    },
                  }
                : undefined,
            },
          },
        },
      ],
    });

  try {
    // 1. No active tasks -> honest notice
    await sendMsg(".cancel", "member1@lid");
    assert.match(sent.at(-1)?.text || "", /Tidak ada proses/i);

    // 2. Non-owner `.cancel all` -> rejected
    await sendMsg(".cancel all", "member1@lid");
    assert.match(sent.at(-1)?.text || "", /Hanya owner/i);

    // 3. Start `.hd status` for member1 (runs concurrently while awaiting download)
    const hdPromise = sendMsg(".hd status", "member1@lid", "test@g.us", true);
    await waitDownloadStarted;
    assert.equal(downloadCalls, 1);
    assert.equal(activeDownloadSignal?.aborted, false);

    // 4. Another regular member (member2) cannot cancel member1's active task
    await sendMsg(".cancel", "member2@lid", "test@g.us");
    assert.match(sent.at(-1)?.text || "", /Tidak ada proses milikmu/i);
    assert.equal(activeDownloadSignal?.aborted, false);

    // 5. Member1 cancels their own `.hd status` -> immediate abort, clean notice, zero error reply
    const beforeCancelCount = sent.length;
    await sendMsg(".cancel", "member1@lid", "test@g.us");
    await hdPromise;
    assert.equal(activeDownloadSignal?.aborted, true);
    const repliesAfterCancel = sent.slice(beforeCancelCount).map((s) => s.text || "");
    assert.equal(repliesAfterCancel.length, 1);
    assert.match(repliesAfterCancel[0], /Proses \.hd status berhasil dibatalkan/i);

    // 6. Lock was immediately released: a new `.hd status` starts without busy rejection
    waitDownloadStarted = new Promise<void>((resolve) => {
      notifyDownloadStarted = resolve;
    });
    const hdPromise2 = sendMsg(".hd status", "member1@lid", "test@g.us", true);
    await waitDownloadStarted;
    assert.equal(downloadCalls, 2);

    // 7. Admin/owner can cancel another member's active task in the group using `.batal`
    await sendMsg(".batal", "admin@lid", "test@g.us");
    await hdPromise2;
    assert.equal(activeDownloadSignal?.aborted, true);
    assert.match(sent.at(-1)?.text || "", /Proses \.hd status berhasil dibatalkan/i);

    // 8. Owner `.cancel all` from DM cancels an active task running in a group
    waitDownloadStarted = new Promise<void>((resolve) => {
      notifyDownloadStarted = resolve;
    });
    const hdPromise3 = sendMsg(".hd status", "member1@lid", "test@g.us", true);
    await waitDownloadStarted;
    await sendMsg(".cancel all", "6282222222222@s.whatsapp.net", "6282222222222@s.whatsapp.net");
    await hdPromise3;
    assert.equal(activeDownloadSignal?.aborted, true);
    assert.match(sent.at(-1)?.text || "", /di semua chat/i);
  } finally {
    if (prevOwner === undefined) delete process.env.OWNER_NUMBER;
    else process.env.OWNER_NUMBER = prevOwner;
    db.close();
  }
});

test("downloadTikTok, downloadInstagram, and enhanceVideoForHdStatus abort promptly when signal fires", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: any, init?: RequestInit) => {
    return await new Promise<Response>((_resolve, reject) => {
      const sig = init?.signal;
      if (sig?.aborted) {
        reject(sig.reason || new DOMException("Aborted", "AbortError"));
        return;
      }
      sig?.addEventListener(
        "abort",
        () => reject(sig.reason || new DOMException("Aborted", "AbortError")),
        { once: true },
      );
    });
  }) as typeof fetch;

  try {
    // 1. downloadTikTok aborts immediately
    const ttCtrl = new AbortController();
    setTimeout(() => ttCtrl.abort(new CancelledError(".tt")), 25);
    await assert.rejects(
      () => downloadTikTok(tiktokLink("https://vt.tiktok.com/ZSsDcs8jw/")!, { signal: ttCtrl.signal }),
      (err) => isAbortError(err),
    );

    // 2. downloadInstagram aborts immediately
    const igCtrl = new AbortController();
    setTimeout(() => igCtrl.abort(new CancelledError(".ig")), 25);
    await assert.rejects(
      () => downloadInstagram(instagramLink("https://www.instagram.com/reel/DgFNWPpNZP1/")!, { signal: igCtrl.signal }),
      (err) => isAbortError(err),
    );

    // 3. enhanceVideoForHdStatus rejects immediately on pre-aborted signal
    const hdCtrl = new AbortController();
    hdCtrl.abort(new CancelledError(".hd status"));
    await assert.rejects(
      () => enhanceVideoForHdStatus(Buffer.from("0000ftypisom"), { signal: hdCtrl.signal }),
      (err) => isAbortError(err),
    );
  } finally {
    globalThis.fetch = realFetch;
  }
});
