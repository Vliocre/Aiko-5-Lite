
import fs from "node:fs";
import { createHash, timingSafeEqual } from "node:crypto";
import express, { Request, Response } from "express";
import { WebSocketServer, WebSocket } from "ws";
import QRCode from "qrcode";
import { Database } from "../db/database";
import { WAConnection } from "../bot/connection";
import { ownerJid } from "../bot/owner";
import { chat } from "../ai/deepseek";
import { prepareVisual, visionConfigured } from "../bot/media";
import { features, DEFAULT_FEATURES, Features } from "../ai/emotions";
import { calculateDailyBudgetStatus, adjustRemainingBalance, getWeekBoundaries } from "../bot/finance";
import { buildExpenseReport } from "../bot/finance-report";
import { groupControls } from "../bot/group-schedule";
import { getDagetStickerPath, loadDagetStickerBuffer, saveDagetStickerFromBuffer, clearDagetSticker, listAvailableAikoStickerAssets, validateDagetLinks } from "../bot/group-daget";

export function ownerAuth(token?: string) {
  if (!token || token.trim().length < 32) throw new Error("Isi BOT_API_KEY dengan minimal 32 karakter acak.");
  const digest = (value: string) => createHash("sha256").update(value).digest();
  const expected = digest("Bearer " + token.trim());
  return (header?: string) => Boolean(header && timingSafeEqual(digest(header), expected));
}

export function setupAPI(app: express.Application, db: Database, wa: WAConnection,
  authorized: (header?: string) => boolean, wss?: WebSocketServer) {
  const router = express.Router();
  router.use((req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    if (!authorized(req.headers.authorization)) { res.status(401).json({error: "Token owner tidak cocok."}); return; }
    next();
  });
  router.use(express.json({limit: "8mb"}));
  const broadcast = (event: string, data: unknown) => {
    const packet = JSON.stringify({
      event,
      data,
      timestamp: new Date().toISOString(),
    });
    wss?.clients.forEach((client) => {
      if (client.bufferedAmount > 512 * 1024) { client.terminate(); return; }
      if (client.readyState === WebSocket.OPEN) {
        try {
          client.send(packet, () => {});
        } catch {
          // Abaikan jika client socket tertutup tiba-tiba
        }
      }
    });
  };
  let cachedQr = "";
  let qrImage = "";
  async function status() {
    const connection = wa.getStatus();
    if (connection.qrData !== cachedQr) {
      const nextQr = connection.qrData || "";
      const image = nextQr
        ? await QRCode.toDataURL(nextQr, { width: 320, margin: 4 })
        : "";
      cachedQr = nextQr;
      qrImage = image;
    }
    return {
      ...connection,
      qrImage,
      groupCount: db.getAllGroups().length,
      messagesToday: db.getMessagesToday(),
      aiConfigured: Boolean(
        process.env.DEEPSEEK_API_KEY &&
        process.env.DEEPSEEK_API_KEY !== "your_deepseek_api_key_here",
      ),
      visionConfigured: visionConfigured(),
    };
  }
  const handle =
    (fn: (req: Request) => unknown | Promise<unknown>) =>
    async (req: Request, res: Response) => {
      try {
        res.json({ success: true, data: await fn(req) });
      } catch (error) {
        res.status((error as { status?: number }).status || 400).json({
          success: false,
          error: error instanceof Error ? error.message : "Permintaan gagal.",
        });
      }
    };
  function requireValue(
    condition: unknown,
    message: string,
  ): asserts condition {
    if (!condition) throw new Error(message);
  }

  router.get(
    "/status",
    handle(() => status()),
  );
  router.get(
    "/groups",
    handle(() =>
      db
        .getAllGroups()
        .map((group) => ({ ...group, ...groupControls(db, group.groupId) })),
    ),
  );
  router.post(
    "/groups/sync",
    handle(async () => {
      await wa.syncGroups(db);
      broadcast("group_update", db.getAllGroups());
      return db.getAllGroups();
    }),
  );
  router.post(
    "/connection/reconnect",
    handle(async () => {
      await wa.reconnect();
      return {
        message: "Menghubungkan ulang WhatsApp. Tunggu status atau QR baru.",
      };
    }),
  );
  router.get(
    "/features",
    handle(() => features(db)),
  );
  router.post(
    "/features",
    handle((req) => {
      requireValue(
        req.body && typeof req.body === "object",
        "Pengaturan tidak valid.",
      );
      const next = features(db);
      for (const [key, value] of Object.entries(req.body)) {
        requireValue(
          Object.hasOwn(DEFAULT_FEATURES, key) && typeof value === "boolean",
          "Fitur tidak dikenal atau nilai tidak valid.",
        );
        next[key as keyof Features] = value as boolean;
      }
      db.setSetting("features", next);
      broadcast("features_update", next);
      return next;
    }),
  );
  router.get(
    "/finance/report",
    handle((req) => {
      const period = req.query.period === "month" ? "month" : "week";
      return buildExpenseReport(db, "mobile-owner", period);
    }),
  );
  router.get(
    "/finance",
    handle(() => {
      const budget = db.getUserBudget("mobile-owner");
      const status = calculateDailyBudgetStatus(db, "mobile-owner");
      const expenses = db.getRecentExpenses("mobile-owner", 30);
      const incomes = db.getRecentIncomes("mobile-owner", 30);
      return { budget, status, expenses, incomes };
    }),
  );
  router.post(
    "/finance/budget",
    handle((req) => {
      const amount = Number(req.body.weeklyBudget);
      requireValue(
        Number.isFinite(amount) && amount > 0,
        "Jumlah budget mingguan harus berupa angka positif.",
      );
      const allowanceDay =
        req.body.allowanceDay !== undefined && req.body.allowanceDay !== null
          ? Number(req.body.allowanceDay)
          : undefined;
      const { weekStartDate } = getWeekBoundaries(new Date(), allowanceDay ?? 0);
      db.setUserWeeklyBudget("mobile-owner", amount, weekStartDate, allowanceDay);
      const status = calculateDailyBudgetStatus(db, "mobile-owner");
      broadcast("finance_update", {
        budget: db.getUserBudget("mobile-owner"),
        status,
        expenses: db.getRecentExpenses("mobile-owner", 30),
        incomes: db.getRecentIncomes("mobile-owner", 30),
      });
      return { status, budget: db.getUserBudget("mobile-owner") };
    }),
  );
  router.post(
    "/finance/income",
    handle((req) => {
      const amount = Number(req.body.amount);
      requireValue(
        Number.isFinite(amount) && amount > 0,
        "Jumlah pemasukan harus berupa angka positif.",
      );
      const desc =
        typeof req.body.description === "string" && req.body.description.trim()
          ? req.body.description.trim()
          : "Uang Saku / Pemasukan";
      const id = db.addIncome("mobile-owner", amount, desc, req.body.date);
      const status = calculateDailyBudgetStatus(db, "mobile-owner");
      const payload = {
        budget: db.getUserBudget("mobile-owner"),
        status,
        expenses: db.getRecentExpenses("mobile-owner", 30),
        incomes: db.getRecentIncomes("mobile-owner", 30),
      };
      broadcast("finance_update", payload);
      return { id, ...payload };
    }),
  );
  router.post(
    "/finance/adjust-balance",
    handle((req) => {
      const remaining = Number(req.body.remaining);
      requireValue(
        Number.isFinite(remaining) && remaining >= 0,
        "Sisa uang harus berupa angka valid.",
      );
      const status = adjustRemainingBalance(db, "mobile-owner", remaining);
      const payload = {
        budget: db.getUserBudget("mobile-owner"),
        status,
        expenses: db.getRecentExpenses("mobile-owner", 30),
        incomes: db.getRecentIncomes("mobile-owner", 30),
      };
      broadcast("finance_update", payload);
      return { success: true, ...payload };
    }),
  );
  router.post(
    "/finance/expense",
    handle((req) => {
      const amount = Number(req.body.amount);
      requireValue(
        Number.isFinite(amount) && amount > 0,
        "Jumlah pengeluaran harus berupa angka positif.",
      );
      const desc =
        typeof req.body.description === "string" && req.body.description.trim()
          ? req.body.description.trim()
          : "Pengeluaran";
      const cat =
        typeof req.body.category === "string" && req.body.category.trim()
          ? req.body.category.trim()
          : "jajan";
      const id = db.addExpense("mobile-owner", amount, desc, cat, req.body.date);
      const status = calculateDailyBudgetStatus(db, "mobile-owner");
      const payload = {
        budget: db.getUserBudget("mobile-owner"),
        status,
        expenses: db.getRecentExpenses("mobile-owner", 30),
        incomes: db.getRecentIncomes("mobile-owner", 30),
      };
      broadcast("finance_update", payload);
      return { id, ...payload };
    }),
  );
  router.delete(
    "/finance/expense/:id",
    handle((req) => {
      const id = Number(req.params.id);
      requireValue(Number.isInteger(id) && id > 0, "ID pengeluaran tidak valid.");
      const ok = db.deleteExpense("mobile-owner", id);
      requireValue(ok, "Pengeluaran tidak ditemukan.");
      const status = calculateDailyBudgetStatus(db, "mobile-owner");
      const payload = {
        budget: db.getUserBudget("mobile-owner"),
        status,
        expenses: db.getRecentExpenses("mobile-owner", 30),
        incomes: db.getRecentIncomes("mobile-owner", 30),
      };
      broadcast("finance_update", payload);
      return { success: true, id };
    }),
  );
  router.get(
    "/daget",
    handle(async () => {
      const campaigns = db.listDagetCampaigns(25).map((c) => ({
        ...c,
        claims: db.getDagetClaims(c.id),
      }));
      const stickerPath = getDagetStickerPath(db);
      const stickerBuf = await loadDagetStickerBuffer(db);
      const presets = listAvailableAikoStickerAssets().map((p) => ({
        id: p.id,
        label: p.label,
      }));
      return {
        campaigns,
        sticker: {
          configured: Boolean(stickerPath && stickerBuf),
          previewDataUrl: stickerBuf
            ? `data:image/webp;base64,${stickerBuf.toString("base64")}`
            : null,
          presets,
        },
      };
    }),
  );

  router.post(
    "/daget/campaigns",
    handle(async (req) => {
      const rawLinks: string[] = Array.isArray(req.body?.links)
        ? req.body.links
        : [String(req.body?.link || req.body?.linksText || "")];
      const links = validateDagetLinks(rawLinks);
      requireValue(links.length > 0, "Masukkan minimal satu URL link Dana Kaget yang valid (https://...).");

      const requestedSlots = Number(req.body?.maxSlots);
      const maxSlots =
        Number.isFinite(requestedSlots) && requestedSlots >= 1
          ? Math.min(500, Math.floor(requestedSlots))
          : Math.max(1, links.length);

      const groupId =
        typeof req.body?.groupId === "string" && req.body.groupId.trim() && req.body.groupId !== "all"
          ? req.body.groupId.trim()
          : null;
      const title =
        typeof req.body?.title === "string" && req.body.title.trim()
          ? req.body.title.trim().slice(0, 80)
          : "Dana Kaget";

      const campaign = db.createDagetCampaign({
        groupId,
        title,
        links,
        maxSlots,
      });

      // Optional live announcement in target group(s)
      let announcedCount = 0;
      if (req.body?.announceToGroup && wa.isConnected) {
        const sock = wa.getSock();
        if (sock) {
          const targets = groupId
            ? [groupId]
            : db.getAllGroups().map((g) => g.groupId);
          for (const gid of targets) {
            try {
              await sock.sendMessage(gid, {
                text: `*${campaign.title}* tersedia untuk *${campaign.maxSlots} orang* tercepat!\nKetik \`.daget\` sekarang di grup untuk klaim link ke chat pribadi.`,
              });
              announcedCount++;
            } catch {
              // ignore individual group send failure
            }
          }
        }
      }

      broadcast("daget_update", { campaignId: campaign.id });
      return { campaign, announcedCount };
    }),
  );

  router.post(
    "/daget/campaigns/:id/slots",
    handle((req) => {
      const id = Number(req.params.id);
      requireValue(Number.isInteger(id) && id > 0, "ID sesi Dana Kaget tidak valid.");
      const addSlots = Math.max(0, Math.floor(Number(req.body?.addSlots) || 0));
      const extraRaw: string[] = Array.isArray(req.body?.extraLinks)
        ? req.body.extraLinks
        : req.body?.extraLinksText
          ? [String(req.body.extraLinksText)]
          : [];
      const extraLinks = validateDagetLinks(extraRaw);
      requireValue(addSlots > 0 || extraLinks.length > 0, "Tentukan jumlah slot tambahan atau link baru.");
      const updated = db.addDagetSlots(id, addSlots, extraLinks);
      requireValue(Boolean(updated), "Sesi Dana Kaget tidak ditemukan.");
      broadcast("daget_update", { campaignId: id });
      return { campaign: updated };
    }),
  );

  router.post(
    "/daget/campaigns/:id/close",
    handle((req) => {
      const id = Number(req.params.id);
      requireValue(Number.isInteger(id) && id > 0, "ID sesi Dana Kaget tidak valid.");
      const closed = db.closeDagetCampaign(id);
      requireValue(closed, "Sesi Dana Kaget tidak ditemukan.");
      broadcast("daget_update", { campaignId: id });
      return { closed: true, id };
    }),
  );

  router.post(
    "/daget/sticker",
    handle(async (req) => {
      const presetId = typeof req.body?.presetId === "string" ? req.body.presetId.trim() : "";
      if (presetId) {
        const preset = listAvailableAikoStickerAssets().find((p) => p.id === presetId);
        requireValue(Boolean(preset), "Preset stiker Aiko tidak ditemukan.");
        const buf = fs.readFileSync(preset!.filePath);
        const saved = await saveDagetStickerFromBuffer(db, buf, false);
        const preview = await loadDagetStickerBuffer(db);
        return {
          ...saved,
          previewDataUrl: preview ? `data:image/webp;base64,${preview.toString("base64")}` : null,
        };
      }

      const rawB64 = String(req.body?.imageBase64 || "").replace(/^data:[^;]+;base64,/, "").trim();
      requireValue(rawB64.length > 0, "Kirim file gambar/stiker atau pilih preset stiker Aiko.");
      const buf = Buffer.from(rawB64, "base64");
      const saved = await saveDagetStickerFromBuffer(db, buf, Boolean(req.body?.isWebp));
      const preview = await loadDagetStickerBuffer(db);
      return {
        ...saved,
        previewDataUrl: preview ? `data:image/webp;base64,${preview.toString("base64")}` : null,
      };
    }),
  );

  router.delete(
    "/daget/sticker",
    handle(async () => {
      await clearDagetSticker(db);
      return { cleared: true };
    }),
  );


  const ownerKey = () => ownerJid() || "mobile-owner";
  const chatKey = "lite-owner-chat";
  let chatting = false;
  router.get("/logs", handle(() => db.getRecentLogs()));
  router.get("/chat", handle(() => db.getHistory(chatKey, 100)));
  router.delete("/chat", handle(() => {
    requireValue(!chatting, "Tunggu balasan sebelum mereset riwayat.");
    db.clearHistory(chatKey);
    return { cleared: true };
  }));
  router.post("/chat", handle(async req => {
    requireValue(!chatting, "Aiko sedang menjawab.");
    const { message = "", imageBase64 } = req.body;
    requireValue(typeof message === "string" && message.length <= 4000, "Pesan maksimal 4000 karakter.");
    requireValue(message.trim() || imageBase64, "Isi pesan atau pilih foto.");
    requireValue(!imageBase64 || (typeof imageBase64 === "string" && imageBase64.length <= 8_000_000), "Foto terlalu besar.");
    chatting = true;
    try {
      const visual = imageBase64 ? await prepareVisual(Buffer.from(imageBase64, "base64"), "image") : undefined;
      return await chat(message.trim() || "Ceritakan isi foto ini.", "Owner", db, chatKey, undefined, ownerKey(), visual);
    } finally { chatting = false; }
  }));
  router.post("/connection/pair", handle(async req => {
    const phone = String(req.body.phone || "").trim().replace(/^\+/, "");
    requireValue(/^[1-9]\d{7,14}$/.test(phone), "Gunakan nomor dengan kode negara.");
    const sock = wa.getSock();
    requireValue(sock && wa.qrCode && !wa.isConnected, "Tunggu QR sebelum meminta kode.");
    return { code: await sock.requestPairingCode(phone) };
  }));
  router.post("/connection/logout", handle(async () => { await wa.logout(); return {loggedOut: true}; }));
  router.get("/reminders", handle(() => db.getUserReminders(ownerKey())));
  router.post("/reminders", handle(req => {
    const jid = ownerJid();
    requireValue(jid, "Atur OWNER_NUMBER untuk menerima pengingat.");
    const {message, dueTime} = req.body;
    requireValue(typeof message === "string" && message.trim() && message.length <= 1000, "Isi pengingat maksimal 1000 karakter.");
    requireValue(Number.isSafeInteger(dueTime) && dueTime > Date.now() && Number.isFinite(new Date(dueTime).getTime()), "Pilih waktu yang akan datang.");
    return { id: db.createReminder(jid, jid, message, dueTime, new Date(dueTime).toISOString()) };
  }));
  router.delete("/reminders/:id", handle(req => {
    requireValue(db.cancelReminder(ownerKey(), Number(req.params.id)), "Pengingat tidak ditemukan.");
    return {cancelled: true};
  }));
  app.use("/api", router);
  for (const event of ["qr", "connected", "disconnected"])
    wa.eventEmitter.on(event, () => {
      status()
        .then((value) => broadcast("status_update", value))
        .catch(console.error);
    });
  wss?.on("connection", (ws) => {
    status()
      .then((data) => {
        if (ws.readyState === WebSocket.OPEN)
          ws.send(JSON.stringify({ event: "status_update", data }));
      })
      .catch(console.error);
  });
  return { router, broadcast };
}
