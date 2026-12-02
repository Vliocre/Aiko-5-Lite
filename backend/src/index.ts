import { GroupSuspensionScheduler } from "./bot/group-suspension";
import dotenv from "dotenv";
dotenv.config();

import { createApiServer } from "./api/server";
import { Database } from "./db/database";
import { waConnection } from "./bot/connection";
import { setupRouter } from "./bot/router";
import { ownerAuth } from "./api/routes";
import { emotionTick } from "./ai/emotions";
import { GroupScheduler } from "./bot/group-schedule";
import { GroupActivityScheduler } from "./bot/group-activity";
import { OwnerCheckin } from "./bot/owner-checkin";
import { ReminderScheduler } from "./bot/reminder-scheduler";
import { activityTick } from "./bot/activity-engine";
import { handleGroupParticipantsUpdate, rememberWhatsAppContacts, syncSavedWhatsAppContacts } from "./bot/group-welcome";
import { ownerJid } from "./bot/owner";
import { ownerStatusConnection } from "./bot/owner-status";

const PORT = parseInt(process.env.PORT || "3000", 10);

// ANSI color codes for terminal
const clr = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  gray: "\x1b[90m",
  white: "\x1b[97m",
  pink: "\x1b[1;38;2;255;105;180m",
  purple: "\x1b[1;38;2;199;146;234m",
  cyan: "\x1b[36m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
};

// Prevent transient Baileys socket drops or connection aborts from terminating the Node process
process.on("unhandledRejection", (reason: any) => {
  const msg = reason?.message || String(reason);
  if (
    reason?.output?.statusCode === 428 ||
    reason?.code === "ECONNABORTED" ||
    msg.includes("Connection Closed") ||
    msg.includes("stream errored")
  ) {
    // Transient Baileys disconnect/reconnect error: safely ignored
    return;
  }
  console.error("[Process] Unhandled Rejection:", reason);
});

async function bootstrap() {
  const authorized = ownerAuth(process.env.BOT_API_KEY);
  if (!ownerJid()) throw new Error("Isi OWNER_NUMBER dengan nomor WhatsApp owner.");
  const db = new Database();
  const { server, wss, broadcast } = createApiServer(db, waConnection, authorized);
  const groupScheduler = new GroupScheduler(
    db,
    () => (waConnection.isConnected ? waConnection.getSock() : null),
    broadcast,
  );
  const suspensionScheduler = new GroupSuspensionScheduler(db, () => waConnection.isConnected ? waConnection.getSock() : null);
  const scheduleTimer = setInterval(() => {
    void suspensionScheduler.tick().catch(err => console.error("[Group suspension]", err.message));
    void groupScheduler
      .tick()
      .catch((err) => console.error("[Schedule]", err.message));
  }, 30000);
  const groupActivityScheduler = new GroupActivityScheduler(
    db,
    () => (waConnection.isConnected ? waConnection.getSock() : null),
    broadcast,
  );
  const groupActivityTimer = setInterval(() => {
    void groupActivityScheduler
      .tick()
      .catch((err) => console.error("[GroupActivity]", err.message));
  }, 60000);
  const ownerCheckin = new OwnerCheckin(db,
    () => waConnection.isConnected ? waConnection.getSock() : null);
  const checkinTimer = setInterval(() => {
    void ownerCheckin.tick().catch(err => console.warn("[Owner check-in]", err.message));
  }, 60000);
  const reminderScheduler = new ReminderScheduler(
    db,
    () => (waConnection.isConnected ? waConnection.getSock() : null),
    broadcast,
  );
  const reminderTimer = setInterval(() => {
    void reminderScheduler.tick().catch(err => console.warn("[Reminder]", err.message));
  }, 15000);
  const activityTimer = setInterval(() => {
    void activityTick(
      db,
      () => (waConnection.isConnected ? waConnection.getSock() : null),
      broadcast,
    ).catch((err) => console.warn("[ActivityEngine]", err.message));
  }, 30000);
  emotionTick(db);
  const emotionTimer = setInterval(() => {
    if (emotionTick(db)) broadcast("mood_update", db.getMoodState());
  }, 60000);
  console.log(`${clr.cyan}[Init]${clr.reset} REST API and WebSocket handlers configured.`);

  // 5. Setup WhatsApp Message Router on socket connection
  waConnection.eventEmitter.on("connected", (sock) => {
    console.log(
      `${clr.cyan}[Init]${clr.reset} WhatsApp connection active. Attaching message router...`,
    );
    setupRouter(sock, db, broadcast);
    waConnection.flushKnownContacts(db);
    sock.ev.on("messaging-history.set", ({ contacts }: { contacts?: any[] }) => {
      rememberWhatsAppContacts(db, contacts);
    });
    sock.ev.on("contacts.upsert", (contacts: any[]) => {
      rememberWhatsAppContacts(db, contacts);
    });
    sock.ev.on("contacts.update", (contacts: any[]) => {
      rememberWhatsAppContacts(db, contacts);
    });
    void syncSavedWhatsAppContacts(sock, db);
    sock.ev.on("group-participants.update", (update: { id: string; participants: string[]; action: string }) => {
      void handleGroupParticipantsUpdate(sock, db, update).catch((err) =>
        console.error("[Welcome] Group participant update error:", err),
      );
    });
    waConnection
      .syncGroups(db)
      .then(() => broadcast("group_update", db.getAllGroups()))
      .catch((err) => console.warn("[Groups]", err.message));
  });

  // 6. Connect to WhatsApp (non-blocking)
  if (process.env.OWNER_STATUS_ENABLED === "true") {
    ownerStatusConnection.connect().catch(err => console.error("[Owner Status]", err.message));
  }
  waConnection.connect().catch((err) => {
    console.error(`${clr.yellow}[WhatsApp]${clr.reset} Initial connection warning:`, err.message);
  });

  // 7. Start HTTP server
  server.listen(PORT, process.env.HOST || "127.0.0.1", () => {
    console.log(
      `${clr.green}[Server]${clr.reset} Aiko Backend API running on ${clr.cyan}http://localhost:${PORT}${clr.reset}`,
    );
    console.log(
      `${clr.green}[Server]${clr.reset} WebSocket live stream running on ${clr.cyan}ws://localhost:${PORT}${clr.reset}`,
    );
    console.log(`${clr.green}[Server]${clr.reset} Ready to accept requests.`);
  });

  // Graceful shutdown handling
  const shutdown = async (signal: string) => {
    console.log(`\n[Server] Received ${signal}. Shutting down gracefully...`);
    try {
      clearInterval(emotionTimer);
      clearInterval(scheduleTimer);
      clearInterval(groupActivityTimer);
      clearInterval(checkinTimer);
      clearInterval(reminderTimer);
      clearInterval(activityTimer);
      waConnection.stop();
      ownerStatusConnection.stop();
      wss.close();
      server.close(() => {
        console.log("[Server] HTTP server closed.");
      });
      db.close();
      console.log("[DB] Database connection closed.");
      process.exit(0);
    } catch (err) {
      console.error("[Server] Error during shutdown:", err);
      process.exit(1);
    }
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

bootstrap().catch((err) => {
  console.error("[Fatal] Bootstrap failed:", err);
  process.exit(1);
});
