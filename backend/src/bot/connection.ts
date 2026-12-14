import {deviceBrowser, mainDeviceConfig, WhatsAppDeviceMode} from "./device-config";
import makeWASocket, {
  DisconnectReason,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  makeCacheableSignalKeyStore,
  proto,
  useMultiFileAuthState,
  WAMessage,
  WAMessageKey,
  WASocket,
  ConnectionState,
} from "@whiskeysockets/baileys";
import { Boom } from "@hapi/boom";
import { EventEmitter } from "events";
import path from "path";
import fs from "fs";
import pino from "pino";
import qrcode from "qrcode-terminal";
import { cacheGroupMetadata } from "./group-metadata-cache";
import { Database } from "../db/database";
import { extractLidPhonePairs } from "./identity";

const MAX_SENT_MESSAGE_CACHE = 512;
let signalSessionGuardInstalled = false;

/**
 * Protects libsignal's SessionCipher.decryptWithSessions from mutating candidate
 * sessions in-place when MAC verification fails, and re-opens a closed session
 * if the remote device proves it is still actively encrypting with it while the
 * open session is an unacknowledged pendingPreKey session.
 */
export function installSignalSessionGuard(): void {
  if (signalSessionGuardInstalled) return;
  signalSessionGuardInstalled = true;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const SessionCipher = require("libsignal/src/session_cipher");
    if (!SessionCipher?.prototype?.decryptWithSessions) return;
    const origDecryptWithSessions = SessionCipher.prototype.decryptWithSessions;
    SessionCipher.prototype.decryptWithSessions = async function (
      data: Buffer,
      sessions: any[],
    ) {
      if (!Array.isArray(sessions) || !sessions.length) {
        return origDecryptWithSessions.call(this, data, sessions);
      }
      let lastError: unknown;
      for (const session of sessions) {
        const snapshot =
          typeof session?.serialize === "function" ? session.serialize() : null;
        try {
          const plaintext = await this.doDecryptWhisperMessage(data, session);
          session.indexInfo.used = Date.now();
          if (session.indexInfo.closed !== -1) {
            for (const other of sessions) {
              if (
                other !== session &&
                other.indexInfo?.closed === -1 &&
                other.pendingPreKey
              ) {
                other.indexInfo.closed = Date.now();
                session.indexInfo.closed = -1;
              }
            }
          }
          return { session, plaintext };
        } catch (error) {
          lastError = error;
          if (snapshot && typeof session?.constructor?.deserialize === "function") {
            const restored = session.constructor.deserialize(snapshot);
            session.registrationId = restored.registrationId;
            session.currentRatchet = restored.currentRatchet;
            session.indexInfo = restored.indexInfo;
            session._chains = restored._chains;
            if (restored.pendingPreKey) {
              session.pendingPreKey = restored.pendingPreKey;
            } else {
              delete session.pendingPreKey;
            }
          }
        }
      }
      throw lastError;
    };

    // Silence verbose raw SessionEntry buffer dumps from libsignal on key rotation
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const SessionRecord = require("libsignal/src/session_record");
    if (SessionRecord?.prototype) {
      SessionRecord.prototype.closeSession = function (session: any) {
        if (this.isClosed(session)) return;
        session.indexInfo.closed = Date.now();
      };
      SessionRecord.prototype.openSession = function (session: any) {
        session.indexInfo.closed = -1;
      };
    }

    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const SessionBuilder = require("libsignal/src/session_builder");
    if (SessionBuilder?.prototype?.initIncoming) {
      const origInitIncoming = SessionBuilder.prototype.initIncoming;
      SessionBuilder.prototype.initIncoming = async function (
        record: any,
        message: any,
      ) {
        const origWarn = console.warn;
        console.warn = (...args: unknown[]) => {
          if (
            typeof args[0] === "string" &&
            args[0].includes(
              "Closing open session in favor of incoming prekey bundle",
            )
          ) {
            return;
          }
          origWarn.apply(console, args);
        };
        try {
          return await origInitIncoming.call(this, record, message);
        } finally {
          console.warn = origWarn;
        }
      };
    }
  } catch {
    // Ignore if libsignal internals are unavailable
  }
}

/**
 * Repairs Signal session files where an unacknowledged pendingPreKey session
 * was mutated in-place by an incoming message on an older established session,
 * or where only stale unacknowledged pre-key sessions remain.
 */
export function repairCorruptedSignalSessions(authDir: string, now = Date.now()): number {
  if (!fs.existsSync(authDir)) return 0;
  let repairedFiles = 0;
  for (const file of fs.readdirSync(authDir)) {
    if (!file.startsWith("session-") || !file.endsWith(".json")) continue;
    const fullPath = path.join(authDir, file);
    try {
      const raw = fs.readFileSync(fullPath, "utf-8");
      const data = JSON.parse(raw);
      const sessions = data?._sessions;
      if (!sessions || typeof sessions !== "object") continue;

      let modified = false;
      for (const [key, s] of Object.entries<any>(sessions)) {
        const chains = Object.values<any>(s?._chains || {});
        const hasReceivingChain = chains.some((c) => c?.chainType === 2);
        const hasSentMessages = chains.some(
          (c) => c?.chainType === 1 && typeof c?.chainKey?.counter === "number" && c.chainKey.counter >= 0,
        );
        const isStaleUnacked =
          Boolean(s?.pendingPreKey) &&
          hasSentMessages &&
          typeof s?.indexInfo?.created === "number" &&
          now - s.indexInfo.created > 3600_000;
        if ((s?.pendingPreKey && hasReceivingChain) || isStaleUnacked) {
          delete sessions[key];
          modified = true;
        }
      }

      const entries = Object.entries<any>(sessions);
      const activeClosed = entries
        .filter(
          ([, s]) =>
            !s?.pendingPreKey &&
            typeof s?.indexInfo?.closed === "number" &&
            s.indexInfo.closed !== -1 &&
            typeof s?.indexInfo?.used === "number" &&
            s.indexInfo.used > s.indexInfo.closed,
        )
        .sort((a, b) => (b[1].indexInfo.used || 0) - (a[1].indexInfo.used || 0));

      if (activeClosed.length > 0) {
        const [bestKey, bestSession] = activeClosed[0];
        for (const [key, s] of entries) {
          if (key !== bestKey && s?.indexInfo?.closed === -1 && s?.pendingPreKey) {
            delete sessions[key];
            modified = true;
          }
        }
        bestSession.indexInfo.closed = -1;
        modified = true;
      }

      const remaining = Object.values<any>(sessions);
      if (remaining.length === 0) {
        fs.unlinkSync(fullPath);
        repairedFiles++;
        continue;
      }

      const hasOpen = remaining.some((s) => s?.indexInfo?.closed === -1);
      if (!hasOpen) {
        const bestEstablished = remaining
          .filter((s) => !s?.pendingPreKey)
          .sort((a, b) => (b?.indexInfo?.used || 0) - (a?.indexInfo?.used || 0))[0];
        if (bestEstablished?.indexInfo) {
          bestEstablished.indexInfo.closed = -1;
          modified = true;
        } else {
          fs.unlinkSync(fullPath);
          repairedFiles++;
          continue;
        }
      }

      if (modified) {
        fs.writeFileSync(fullPath, JSON.stringify(data));
        repairedFiles++;
      }
    } catch {
      // Ignore malformed session files
    }
  }
  return repairedFiles;
}

export function guardEventBuffer(ev: Pick<WASocket["ev"], "isBuffering" | "flush">): () => void {
  // Baileys' createBufferedFunction calls a closure-local buffer(), bypassing
  // overrides of ev.buffer. Observe the actual state so those events drain too.
  const timer = setInterval(() => {
    if (ev.isBuffering()) ev.flush();
  }, 100);
  timer.unref();
  return () => clearInterval(timer);
}

export class WAConnection {
  public sock: WASocket | null = null;
  public isConnected = false;
  public qrCode: string | null = null;
  public eventEmitter = new EventEmitter();
  private startTime: number | null = null;
  private lastPacketAt: number | null = null;
  private lastIncomingMessageAt: number | null = null;
  private incomingMessageCount = 0;
  private connecting: Promise<WASocket> | null = null;
  private retry?: NodeJS.Timeout;
  private stopped = false;
  private lastError: string | null = null;
  private authDir: string;
  private sentMessages = new Map<string, proto.IMessage>();
  private knownContacts = new Map<string, string>();
  private static readonly MAX_KNOWN_CONTACTS = 5_000;

  private cacheContacts(
    contacts?: Array<{
      id?: string;
      jid?: string;
      lid?: string;
      phoneNumber?: string | null;
      name?: string | null;
      notify?: string | null;
      verifiedName?: string | null;
    }>,
  ): void {
    if (!Array.isArray(contacts)) return;
    for (const c of contacts) {
      const displayName = (c?.name || c?.notify || c?.verifiedName || "")
        .replace(/\s+/g, " ")
        .trim();
      if (!displayName || /^\+?[\d\s\-()]{5,}$/.test(displayName)) continue;
      for (const raw of [c.id, c.jid, c.lid, c.phoneNumber]) {
        if (typeof raw !== "string" || !raw.includes("@")) continue;
        const key = raw.replace(/:.*@/, "@").trim();
        if (!key) continue;
        if (this.knownContacts.size >= WAConnection.MAX_KNOWN_CONTACTS && !this.knownContacts.has(key)) {
          const oldest = this.knownContacts.keys().next().value;
          if (oldest) this.knownContacts.delete(oldest);
        }
        this.knownContacts.set(key, displayName.slice(0, 80));
      }
    }
  }

  public flushKnownContacts(db: Database): void {
    for (const [jid, displayName] of this.knownContacts.entries()) {
      db.saveContactDisplayName(jid, displayName);
    }
  }

  constructor(authDirName = "auth_info_baileys", private readonly showTerminalQr = true, private readonly deviceMode: WhatsAppDeviceMode = "web") {
    this.authDir = path.resolve(process.cwd(), authDirName);
    installSignalSessionGuard();
  }

  public rememberMessage(
    keyOrId: WAMessageKey | string | null | undefined,
    message: proto.IMessage | null | undefined,
  ): void {
    if (!keyOrId || !message) return;
    const cacheKey =
      typeof keyOrId === "string"
        ? keyOrId
        : keyOrId.id
          ? `${keyOrId.remoteJid || ""}:${keyOrId.id}:${keyOrId.fromMe ? "me" : "them"}`
          : "";
    if (!cacheKey) return;
    if (this.sentMessages.has(cacheKey)) {
      this.sentMessages.delete(cacheKey);
    }
    this.sentMessages.set(cacheKey, message);
    while (this.sentMessages.size > MAX_SENT_MESSAGE_CACHE) {
      const oldestKey = this.sentMessages.keys().next().value;
      if (!oldestKey) break;
      this.sentMessages.delete(oldestKey);
    }
  }

  public getCachedMessage(
    keyOrId: WAMessageKey | string | null | undefined,
  ): proto.IMessage | undefined {
    if (!keyOrId) return undefined;
    if (typeof keyOrId === "string") return this.sentMessages.get(keyOrId);
    if (!keyOrId.id) return undefined;
    const cacheKey = `${keyOrId.remoteJid || ""}:${keyOrId.id}:${keyOrId.fromMe ? "me" : "them"}`;
    return this.sentMessages.get(cacheKey);
  }

  public connect(): Promise<WASocket> {
    if (this.connecting) return this.connecting;
    if (this.sock) return Promise.resolve(this.sock);
    this.stopped = false;
    this.connecting = this.initialize().finally(() => {
      this.connecting = null;
    });
    return this.connecting;
  }

  private scheduleRetry() {
    if (this.stopped || this.retry) return;
    this.retry = setTimeout(() => {
      this.retry = undefined;
      this.connect().catch(() => this.scheduleRetry());
    }, 5000);
  }

  private async initialize(): Promise<WASocket> {
    try {
      fs.mkdirSync(this.authDir, { recursive: true, mode: 0o700 });
      repairCorruptedSignalSessions(this.authDir);
      const silentLogger = pino({ level: "silent" });
      const { state, saveCreds } = await useMultiFileAuthState(this.authDir);
      const webVersion = await fetchLatestWaWebVersion({
        signal: AbortSignal.timeout(15_000),
      });
      const { version } = webVersion.isLatest
        ? webVersion
        : await fetchLatestBaileysVersion({
            signal: AbortSignal.timeout(15_000),
          });
      const socket = makeWASocket({
        version,
        logger: silentLogger,
        auth: {
          creds: state.creds,
          keys: makeCacheableSignalKeyStore(state.keys, silentLogger),
        },
        browser: deviceBrowser(this.deviceMode),
        syncFullHistory: false,
        shouldSyncHistoryMessage: () => false,
        markOnlineOnConnect: true,
        getMessage: async (key) => this.getCachedMessage(key),
      });
      const stopBufferGuard = guardEventBuffer(socket.ev);
      socket.ws.on("message", () => { this.lastPacketAt = Date.now(); });
      cacheGroupMetadata(socket);
      socket.ev.on("connection.update", ({ connection }) => {
        if (connection === "close") stopBufferGuard();
      });
      const origSendMessage = socket.sendMessage.bind(socket);
      socket.sendMessage = (async (jid, content, options) => {
        const sent = await origSendMessage(jid, content, options);
        if (sent?.key?.id && sent.message) {
          this.rememberMessage(sent.key, sent.message);
        }
        return sent;
      }) as typeof socket.sendMessage;
      let routerAttached = false;
      const pendingUpserts: Array<{
        messages: WAMessage[];
        type: "notify" | "append";
      }> = [];
      socket.ev.on("messaging-history.set", ({ contacts }) => {
        this.cacheContacts(contacts as any);
      });
      socket.ev.on("contacts.upsert", (contacts) => {
        this.cacheContacts(contacts as any);
      });
      socket.ev.on("contacts.update", (contacts) => {
        this.cacheContacts(contacts as any);
      });
      socket.ev.on("messages.upsert", ({ messages, type }) => {
        if (messages.some(message => !message.key.fromMe)) {
          this.lastIncomingMessageAt = Date.now();
          this.incomingMessageCount += messages.filter(message => !message.key.fromMe).length;
        }
        for (const m of messages) {
          if (m.key?.id && m.message) {
            this.rememberMessage(m.key, m.message);
          }
          if (m.pushName) {
            const jid = m.key?.participant || m.key?.remoteJid;
            if (jid && !jid.endsWith("@g.us")) {
              this.cacheContacts([{ id: jid, notify: m.pushName }]);
            }
          }
        }
        if (!routerAttached && messages.length > 0) {
          pendingUpserts.push({
            messages: [...messages],
            type: type === "append" ? "append" : "notify",
          });
        }
      });
      this.sock = socket;
      this.lastError = null;
      socket.ev.on("creds.update", saveCreds);
      socket.ev.on("connection.update", (update: Partial<ConnectionState>) => {
        if (this.sock !== socket) return;
        const { connection, lastDisconnect, qr } = update;
        if (qr) {
          this.qrCode = qr;
          if (this.showTerminalQr) {
            console.log("[WhatsApp] Scan QR melalui Perangkat tertaut di WhatsApp:");
            qrcode.generate(qr, { small: true });
          }
          this.eventEmitter.emit("qr", qr);
        }
        if (connection === "open") {
          this.isConnected = true;
          this.qrCode = null;
          this.startTime = Date.now();
          this.lastError = null;
          console.log("\x1b[1;38;2;37;211;102m[WhatsApp]\x1b[0m \x1b[32mAiko online.\x1b[0m");
          if (!routerAttached) {
            routerAttached = true;
            this.eventEmitter.emit("connected", socket);
            if (pendingUpserts.length > 0) {
              const queued = pendingUpserts.splice(0, pendingUpserts.length);
              setImmediate(() => {
                for (const batch of queued) {
                  socket.ev.emit("messages.upsert", batch);
                }
              });
            }
          }
        }
        if (connection === "close") {
          this.sock = null;
          this.isConnected = false;
          this.qrCode = null;
          this.startTime = null;
          const statusCode = (lastDisconnect?.error as Boom)?.output
            ?.statusCode;
          this.lastError =
            statusCode === DisconnectReason.loggedOut
              ? "Sesi keluar. Tekan hubungkan ulang untuk menautkan akun."
              : `Koneksi terputus (${statusCode ?? "tanpa kode"}: ${lastDisconnect?.error?.message || "tanpa detail"}). Mencoba menghubungkan ulang.`;
          if (
            statusCode === DisconnectReason.loggedOut &&
            fs.existsSync(this.authDir)
          ) {
            // Preserve the expired credentials as a backup instead of deleting user data.
            fs.renameSync(
              this.authDir,
              this.authDir + ".expired-" + Date.now(),
            );
          }
          this.eventEmitter.emit("disconnected");
          if (statusCode !== DisconnectReason.loggedOut) this.scheduleRetry();
        }
      });
      return socket;
    } catch (error) {
      this.lastError =
        "WhatsApp belum dapat dihubungi. Periksa koneksi internet.";
      this.eventEmitter.emit("disconnected");
      this.scheduleRetry();
      throw error;
    }
  }

  public async reconnect(): Promise<void> {
    if (this.connecting) {
      await this.connecting;
      return;
    }
    this.stop();
    this.stopped = false;
    await this.connect();
  }

  public async logout(): Promise<void> {
    const socket = this.sock;
    if (!socket || !this.isConnected) throw new Error("WhatsApp belum terhubung.");
    await socket.logout();
    this.stop();
    if (fs.existsSync(this.authDir)) fs.renameSync(this.authDir, this.authDir + ".expired-" + Date.now());
    this.eventEmitter.emit("disconnected");
  }

  public stop(): void {
    this.stopped = true;
    if (this.retry) clearTimeout(this.retry);
    this.retry = undefined;
    const old = this.sock;
    this.sock = null;
    this.isConnected = false;
    this.qrCode = null;
    this.startTime = null;
    old?.end(new Error("Connection restarted or stopped"));
  }

  public async syncGroups(db: Database): Promise<void> {
    const socket = this.sock;
    if (!socket || !this.isConnected)
      throw new Error("WhatsApp belum terhubung. Scan QR terlebih dahulu.");
    const groups = await socket.groupFetchAllParticipating();
    if (this.sock !== socket)
      throw new Error("Koneksi berubah. Coba sinkronkan kembali.");
    db.reconcileGroups(
      Object.values(groups).map((group) => ({
        groupId: group.id,
        name: group.subject,
        memberCount: group.participants.length,
      })),
    );
    // Persist LID -> Phone JID aliases for all participants and merge any legacy duplicate activity rows
    for (const group of Object.values(groups)) {
      for (const pair of extractLidPhonePairs(group.participants as any)) {
        db.saveLidPhoneAlias(pair.lid, pair.phoneJid);
        db.mergeAllLidDuplicatesForAlias(pair.lid, pair.phoneJid);
      }
    }
  }

  public getStatus() {
    return {
      deviceMode: this.deviceMode,
      connected: this.isConnected,
      qrData: this.qrCode,
      uptime:
        this.isConnected && this.startTime
          ? Math.floor((Date.now() - this.startTime) / 1000)
          : 0,
      lastError: this.lastError,
      lastPacketAt: this.lastPacketAt,
      lastIncomingMessageAt: this.lastIncomingMessageAt,
      incomingMessageCount: this.incomingMessageCount,
      accountSuffix: this.sock?.user?.id?.split(":")[0].slice(-4) || null,
    };
  }
  public getSock(): WASocket | null {
    return this.sock;
  }
}
const mainDevice = mainDeviceConfig();
export const waConnection = new WAConnection(mainDevice.authDir,true,mainDevice.mode);
