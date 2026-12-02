import { jidNormalizedUser, WASocket } from "@whiskeysockets/baileys";
import { Database } from "../db/database";
import { senderPhone } from "./owner";
import { contactAddresses } from "./identity";

type Suspension = {
  userId: string; phone: string; returnAt: number; retryAt: number;
  phase: "removing" | "waiting";
};
const locks = new WeakMap<Database, Set<string>>();
const key = (group: string) => "moderation:suspensions:" + group;

function save(db: Database, group: string, record: Suspension | null, userId: string) {
  const rows = db.getSetting<Suspension[]>(key(group), []).filter(row => row.userId !== userId);
  if (record) rows.push(record);
  db.setSetting(key(group), rows);
}

export async function suspendWarnMember(sock: WASocket, db: Database, group: string, userId: string) {
  let active = locks.get(db);
  if (!active) { active = new Set(); locks.set(db, active); }
  const lock = group + ":" + userId;
  if (active.has(lock)) return;
  active.add(lock);
  try {
    const existing = db.getSetting<Suspension[]>(key(group), []).find(row => row.userId === userId);
    if (existing) throw new Error("Hukuman anggota ini sudah tercatat.");
    const phone = await senderPhone(sock, userId, group, undefined, db);
    const returnAt = Date.now() + 24 * 60 * 60_000;
    const when = new Intl.DateTimeFormat("id-ID", {
      timeZone: "Asia/Jakarta", weekday: "long", day: "numeric", month: "long",
      year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
    }).format(new Date(returnAt));
    const record: Suspension = { userId, phone, returnAt, retryAt: returnAt, phase: "removing" };
    save(db, group, record, userId);
    try {
      await sock.sendMessage(group, {
        text: `Hukuman 1 hari untuk @${userId.split("@")[0]} karena mencapai batas warn.\nJadwal masuk kembali: ${when} WIB.`,
        mentions: [userId],
      });
    } catch (error) {
      save(db, group, null, userId);
      throw error;
    }
    // Keep an uncertain removal persisted so the scheduler can reconcile it after a disconnect.
    const results = await sock.groupParticipantsUpdate(group, [userId], "remove");
    if (!results.length || results.some(result => String(result.status) !== "200")) {
      save(db, group, null, userId);
      throw new Error("WhatsApp menolak pengeluaran anggota.");
    }
    save(db, group, { ...record, phase: "waiting" }, userId);
    db.resetWarn(userId, group);
  } finally {
    active.delete(lock);
  }
}

export class GroupSuspensionScheduler {
  private running = false;
  constructor(private db: Database, private socket: () => WASocket | null) {}

  async tick(now = Date.now()) {
    const sock = this.socket();
    if (this.running || !sock) return;
    this.running = true;
    try {
      for (const group of this.db.getAllGroups()) {
        for (const row of this.db.getSetting<Suspension[]>(key(group.groupId), [])) {
          if (row.retryAt > now) continue;
          if (locks.get(this.db)?.has(group.groupId + ":" + row.userId)) continue;
          try {
            const metadata = await sock.groupMetadata(group.groupId);
            const present = metadata.participants.some(member =>
              contactAddresses(member).some(address => [row.userId, row.phone].map(jidNormalizedUser).includes(address)));
            if (row.phase === "removing" && present) {
              save(this.db, group.groupId, null, row.userId);
              continue;
            }
            if (present) {
              this.db.resetWarn(row.userId, group.groupId);
              save(this.db, group.groupId, null, row.userId);
              continue;
            }
            const result = await sock.groupParticipantsUpdate(group.groupId, [row.phone], "add");
            if (result.length && result.every(item => String(item.status) === "200")) {
              this.db.resetWarn(row.userId, group.groupId);
              save(this.db, group.groupId, null, row.userId);
              continue;
            }
            // Privacy restrictions can require the member to accept a group invitation.
            if (result.some(item => String(item.status) === "403") && row.phone.endsWith("@s.whatsapp.net")) {
              const code = await sock.groupInviteCode(group.groupId);
              if (!code) throw new Error("Undangan grup tidak tersedia.");
              await sock.sendMessage(row.phone, { text: `Hukuman 1 harimu di ${metadata.subject} sudah selesai. Masuk kembali melalui undangan ini:\nhttps://chat.whatsapp.com/${code}` });
              save(this.db, group.groupId, null, row.userId);
              continue;
            }
            throw new Error("Penambahan anggota belum diizinkan WhatsApp.");
          } catch (error) {
            save(this.db, group.groupId, { ...row, retryAt: now + 15 * 60_000 }, row.userId);
            console.warn("[Group suspension]", error instanceof Error ? error.message : "Return failed");
          }
        }
      }
    } finally {
      this.running = false;
    }
  }
}
