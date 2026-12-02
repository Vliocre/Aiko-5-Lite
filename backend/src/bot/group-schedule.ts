import { WASocket } from "@whiskeysockets/baileys";
import { Database } from "../db/database";
import { features } from "../ai/emotions";
import { botAddresses, contactAddresses } from "./identity";

export interface GroupSchedule {
  enabled: boolean;
  closeTime: string;
  openEnabled: boolean;
  openTime: string;
  timezone: string;
  includeQuote: boolean;
  nightMessage: string;
}
export const DEFAULT_SCHEDULE: GroupSchedule = {
  enabled: false,
  closeTime: "22:00",
  openEnabled: false,
  openTime: '07:00',
  timezone: "Asia/Jakarta",
  includeQuote: true,
  nightMessage:
    "udah malam, grup aku tutup dulu ya. sekarang cuma admin yang bisa kirim pesan.\n\n{quote}\n\nselamat istirahat semuanya 🤍",
};
export const SCHEDULE_TIMEZONES = [
  "Asia/Jakarta",
  "Asia/Makassar",
  "Asia/Jayapura",
];
interface NightRun {
  date: string;
  closed: boolean;
  notified: boolean;
  lastError: string | null;
  retryAt: number;
}
interface OpenRun { date: string; opened: boolean; lastError: string | null; retryAt: number; }
export function openingStatus(db: Database, groupId: string) {
  return db.getSetting<OpenRun | null>('open-run:' + groupId, null);
}
const QUOTES = [
  "nggak semua harus selesai hari ini. istirahat juga bagian dari perjalanan.",
  "hari ini mungkin berat, tapi kamu udah sampai sejauh ini. cukup dulu ya, besok lanjut lagi.",
  "pelan-pelan aja. hal baik juga butuh waktu buat tumbuh.",
  "yang belum ketemu jawabannya malam ini, boleh ditinggal tidur dulu.",
  "makasih udah berusaha hari ini. semoga besok terasa lebih ringan.",
  "malam ini nggak perlu jadi sempurna. cukup kasih diri sendiri waktu buat tenang.",
  "ada hari yang cuma bisa dilewati, bukan dimenangi. itu juga nggak apa-apa.",
];
export function getSchedule(db: Database, groupId: string): GroupSchedule {
  return {
    ...DEFAULT_SCHEDULE,
    ...db.getSetting<Partial<GroupSchedule>>("schedule:" + groupId, {}),
  };
}
export function scheduleStatus(db: Database, groupId: string) {
  return db.getSetting<NightRun | null>("night-run:" + groupId, null);
}
export function groupControls(db: Database, groupId: string) {
  return {
    schedule: getSchedule(db, groupId),
    scheduleStatus: scheduleStatus(db, groupId),
    openingStatus: openingStatus(db, groupId),
    mediaRepliesEnabled: db.getSetting("media-replies:" + groupId, true),
  };
}
export function validateSchedule(value: GroupSchedule): void {
  if (
    typeof value.enabled !== "boolean" ||
    typeof value.openEnabled !== 'boolean' ||
    typeof value.openTime !== 'string' ||
    !/^([01]\d|2[0-3]):[0-5]\d$/.test(value.openTime) ||
    (value.enabled && value.openEnabled && value.openTime === value.closeTime) ||
    typeof value.includeQuote !== "boolean" ||
    typeof value.closeTime !== "string" ||
    !/^([01]\d|2[0-3]):[0-5]\d$/.test(value.closeTime) ||
    !SCHEDULE_TIMEZONES.includes(value.timezone) ||
    typeof value.nightMessage !== "string" ||
    value.nightMessage.length > 1000
  ) {
    throw new Error(
      "Jadwal tidak valid. Gunakan HH:mm, jam buka/tutup yang berbeda, zona waktu Indonesia, dan pesan maksimal 1.000 karakter.",
    );
  }
}
export function scheduledAction(schedule: GroupSchedule, now: number): { action: 'open' | 'close'; date: string } | undefined {
  const clock = localClock(now, schedule.timezone);
  const events: { action: 'open' | 'close'; time: string }[] = [];
  if (schedule.enabled) events.push({ action: 'close', time: schedule.closeTime });
  if (schedule.openEnabled) events.push({ action: 'open', time: schedule.openTime });
  events.sort((a, b) => a.time.localeCompare(b.time));
  const latest = events.filter(event => event.time <= clock.time).at(-1);
  if (latest) return { action: latest.action, date: clock.date };
  // Both schedules define a continuous interval, including the previous night's close.
  if (events.length === 2) return { action: events[1].action, date: new Date(Date.parse(clock.date + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10) };
}
function localClock(now: number, timezone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const part = (type: string) => parts.find((p) => p.type === type)!.value;
  return {
    date: `${part("year")}-${part("month")}-${part("day")}`,
    time: `${part("hour")}:${part("minute")}`,
  };
}
export function nightMessage(schedule: GroupSchedule, date: string): string {
  const quote = schedule.includeQuote
    ? QUOTES[
        Math.floor(Date.parse(date + "T00:00:00Z") / 86400000) % QUOTES.length
      ]
    : "";
  const template =
    schedule.nightMessage.trim() || DEFAULT_SCHEDULE.nightMessage;
  const text = template
    .replaceAll("{quote}", quote)
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return schedule.includeQuote && !template.includes("{quote}")
    ? `${text}\n\n${quote}`
    : text || 'udah malam, grup aku tutup dulu ya. sekarang cuma admin yang bisa kirim pesan.';
}

export class GroupScheduler {
  private running = false;
  constructor(
    private db: Database,
    private socket: () => WASocket | null,
    private broadcast: (event: string, data: unknown) => void = () => {},
  ) {}

  private async openGroup(groupId: string, schedule: GroupSchedule, sock: WASocket, date: string, now: number): Promise<void> {
    const previous = openingStatus(this.db, groupId);
    const run: OpenRun = previous?.date === date ? previous : { date, opened: false, lastError: null, retryAt: 0 };
    if (run.opened || now < run.retryAt) return;
    try {
      if (!features(this.db).moderation || !this.db.getGroupSettings(groupId).moderationEnabled) throw new Error('Moderasi grup/global dinonaktifkan.');
      const meta = await sock.groupMetadata(groupId);
      const addresses = await botAddresses(sock, groupId);
      const self = meta.participants.find(p => contactAddresses(p).some(id => addresses.has(id)));
      if (self?.admin !== 'admin' && self?.admin !== 'superadmin') throw new Error('Aiko harus menjadi admin grup untuk membuka grup.');
      if (JSON.stringify(getSchedule(this.db, groupId)) !== JSON.stringify(schedule) || this.socket() !== sock) return;
      if (!features(this.db).moderation || !this.db.getGroupSettings(groupId).moderationEnabled) throw new Error('Moderasi grup/global dinonaktifkan.');
      if (meta.announce !== false) await sock.groupSettingUpdate(groupId, 'not_announcement');
      run.opened = true; run.lastError = null; run.retryAt = 0;
    } catch (error) {
      run.lastError = error instanceof Error ? error.message : 'Grup belum berhasil dibuka.';
      run.retryAt = now + 5 * 60000;
      console.warn('[Schedule/open]', run.lastError);
    }
    this.db.setSetting('open-run:' + groupId, run);
    this.broadcast('group_update', { groupId, ...groupControls(this.db, groupId) });
  }

  async tick(now = Date.now()): Promise<void> {
    if (this.running) return;
    const sock = this.socket();
    if (!sock) return;
    this.running = true;
    try {
      for (const group of this.db.getAllGroups()) {
        const schedule = getSchedule(this.db, group.groupId);
        const event = scheduledAction(schedule, now);
        if (!event) continue;
        if (event.action === 'open') {
          await this.openGroup(group.groupId, schedule, sock, event.date, now);
          continue;
        }
        const clock = { date: event.date };
        const previous = scheduleStatus(this.db, group.groupId);
        const run: NightRun =
          previous?.date === clock.date
            ? previous
            : {
                date: clock.date,
                closed: false,
                notified: false,
                lastError: null,
                retryAt: 0,
              };
        if (run.notified || now < run.retryAt) continue;
        try {
          if (!features(this.db).moderation || !group.moderationEnabled)
            throw new Error("Moderasi grup/global dinonaktifkan.");
          const meta = await sock.groupMetadata(group.groupId);
          const addresses = await botAddresses(sock, group.groupId);
          const self = meta.participants.find((p) =>
            contactAddresses(p).some((id) => addresses.has(id)),
          );
          if (self?.admin !== "admin" && self?.admin !== "superadmin")
            throw new Error(
              "Aiko harus menjadi admin grup untuk menutup grup.",
            );
          // Re-read after the network request so a disabled schedule cannot fire late.
          if (
            JSON.stringify(getSchedule(this.db, group.groupId)) !==
              JSON.stringify(schedule) ||
            this.socket() !== sock
          )
            continue;
          if (
            !features(this.db).moderation ||
            !this.db.getGroupSettings(group.groupId).moderationEnabled
          )
            throw new Error("Moderasi grup/global dinonaktifkan.");
          if (run.closed && meta.announce === false) {
            run.notified = true;
            run.lastError =
              "Grup sudah dibuka kembali oleh admin; pesan malam dibatalkan.";
            this.db.setSetting("night-run:" + group.groupId, run);
            continue;
          }
          if (!run.closed) {
            if (!meta.announce)
              await sock.groupSettingUpdate(group.groupId, "announcement");
            run.closed = true;
            this.db.setSetting("night-run:" + group.groupId, run);
          }
          await sock.sendMessage(group.groupId, {
            text: nightMessage(schedule, clock.date),
          });
          run.notified = true;
          run.lastError = null;
          run.retryAt = 0;
        } catch (error) {
          run.lastError =
            error instanceof Error ? error.message : "Jadwal gagal dijalankan.";
          run.retryAt = now + 5 * 60000;
          console.warn("[Schedule]", group.name, run.lastError);
        }
        this.db.setSetting("night-run:" + group.groupId, run);
        this.broadcast("group_update", {
          groupId: group.groupId,
          ...groupControls(this.db, group.groupId),
        });
      }
    } finally {
      this.running = false;
    }
  }
}
