import type { Database } from "../db/database";
import { tiktokLink } from "./tiktok";
import { instagramLink } from "./instagram";

export type MediaSourcePlatform = "tiktok" | "instagram" | "upload";

export interface RecordedMediaSource {
  chatId: string;
  senderId: string;
  messageId?: string;
  sourceUrl: string;
  platform: Exclude<MediaSourcePlatform, "upload">;
  fileName?: string;
  createdAt: number;
}

export interface RecordedHdStatusResult {
  chatId: string;
  senderId: string;
  messageId?: string;
  command: ".sw" | ".hd status";
  sourceUrl?: string;
  platform: MediaSourcePlatform;
  fileName?: string;
  rawBytes?: number;
  optBytes?: number;
  width?: number;
  height?: number;
  fps?: number;
  durationSec?: number;
  createdAt: number;
}

export interface HdQualityReport {
  id: number;
  reporterId: string;
  reporterName: string;
  chatId: string;
  chatLabel: string;
  command: string;
  platform: MediaSourcePlatform;
  sourceUrl?: string;
  fileName?: string;
  rawBytes?: number;
  optBytes?: number;
  width?: number;
  height?: number;
  fps?: number;
  durationSec?: number;
  note?: string;
  createdAt: number;
}

const SOURCES_KEY = "hd_status:media_sources";
const RESULTS_KEY = "hd_status:recent_results";
const REPORTS_KEY = "hd_status:reports";
const REPORT_SEQ_KEY = "hd_status:report_seq";

const MAX_RECORDED_SOURCES = 60;
const MAX_RECORDED_RESULTS = 60;
const MAX_STORED_REPORTS = 50;
const CONTEXT_TTL_MS = 24 * 60 * 60 * 1000;
const DUPLICATE_COOLDOWN_MS = 60 * 1000;

export const HD_STATUS_BETA_WARNING =
  "⚠️ *Info:* Fitur ini masih dalam tahap pengembangan. Jika video tetap burik saat di-post ke Status WA, ketik `.report` (atau balas video ini dengan `.report`) untuk melaporkan ke owner agar bisa ditinjau.";

export function reconstructTikTokUrlFromFileName(fileName?: string | null): string | undefined {
  if (!fileName) return undefined;
  const m = fileName.match(/^TikTok-(\d{8,25})\.mp4$/i);
  if (!m) return undefined;
  return `https://www.tiktok.com/@_/video/${m[1]}`;
}

export function extractSupportedMediaUrlFromArgs(args: string[]): {
  url?: string;
  platform?: Exclude<MediaSourcePlatform, "upload">;
  note: string;
} {
  const noteParts: string[] = [];
  let foundUrl: string | undefined;
  let foundPlatform: Exclude<MediaSourcePlatform, "upload"> | undefined;

  for (const token of args) {
    if (!foundUrl) {
      const tt = tiktokLink(token);
      if (tt) {
        foundUrl = tt.href;
        foundPlatform = "tiktok";
        continue;
      }
      const ig = instagramLink(token);
      if (ig) {
        foundUrl = ig.href;
        foundPlatform = "instagram";
        continue;
      }
    }
    noteParts.push(token);
  }

  return {
    url: foundUrl,
    platform: foundPlatform,
    note: noteParts.join(" ").trim(),
  };
}

export function rememberMediaSource(
  db: Database,
  entry: Omit<RecordedMediaSource, "createdAt"> & { createdAt?: number },
): void {
  const now = entry.createdAt ?? Date.now();
  const list = db
    .getSetting<RecordedMediaSource[]>(SOURCES_KEY, [])
    .filter((item) => now - item.createdAt <= CONTEXT_TTL_MS);
  list.push({ ...entry, createdAt: now });
  if (list.length > MAX_RECORDED_SOURCES) {
    list.splice(0, list.length - MAX_RECORDED_SOURCES);
  }
  db.setSetting(SOURCES_KEY, list);
}

export function findMediaSource(
  db: Database,
  lookup: {
    chatId: string;
    senderId: string;
    quotedMessageId?: string | null;
    quotedFileName?: string | null;
    now?: number;
  },
): { sourceUrl: string; platform: Exclude<MediaSourcePlatform, "upload">; fileName?: string } | null {
  const now = lookup.now ?? Date.now();
  const list = db
    .getSetting<RecordedMediaSource[]>(SOURCES_KEY, [])
    .filter((item) => now - item.createdAt <= CONTEXT_TTL_MS);

  if (lookup.quotedMessageId) {
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i].messageId === lookup.quotedMessageId) {
        return {
          sourceUrl: list[i].sourceUrl,
          platform: list[i].platform,
          fileName: list[i].fileName,
        };
      }
    }
  }

  if (lookup.quotedFileName) {
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i].chatId === lookup.chatId && list[i].fileName === lookup.quotedFileName) {
        return {
          sourceUrl: list[i].sourceUrl,
          platform: list[i].platform,
          fileName: list[i].fileName,
        };
      }
    }
    const reconstructed = reconstructTikTokUrlFromFileName(lookup.quotedFileName);
    if (reconstructed) {
      return {
        sourceUrl: reconstructed,
        platform: "tiktok",
        fileName: lookup.quotedFileName,
      };
    }
  }

  // Fallback: latest download by this user in the same chat within 30 minutes
  for (let i = list.length - 1; i >= 0; i--) {
    const item = list[i];
    if (
      item.chatId === lookup.chatId &&
      item.senderId === lookup.senderId &&
      now - item.createdAt <= 30 * 60 * 1000
    ) {
      return {
        sourceUrl: item.sourceUrl,
        platform: item.platform,
        fileName: item.fileName,
      };
    }
  }

  return null;
}

export function rememberHdStatusResult(
  db: Database,
  entry: Omit<RecordedHdStatusResult, "createdAt"> & { createdAt?: number },
): void {
  const now = entry.createdAt ?? Date.now();
  const list = db
    .getSetting<RecordedHdStatusResult[]>(RESULTS_KEY, [])
    .filter((item) => now - item.createdAt <= CONTEXT_TTL_MS);
  list.push({ ...entry, createdAt: now });
  if (list.length > MAX_RECORDED_RESULTS) {
    list.splice(0, list.length - MAX_RECORDED_RESULTS);
  }
  db.setSetting(RESULTS_KEY, list);
}

export function resolveHdReportContext(
  db: Database,
  lookup: {
    chatId: string;
    senderId: string;
    quotedMessageId?: string | null;
    quotedFileName?: string | null;
    now?: number;
  },
): RecordedHdStatusResult | null {
  const now = lookup.now ?? Date.now();
  const results = db
    .getSetting<RecordedHdStatusResult[]>(RESULTS_KEY, [])
    .filter((item) => now - item.createdAt <= CONTEXT_TTL_MS);

  // 1. Exact quoted HD Status message match
  if (lookup.quotedMessageId) {
    for (let i = results.length - 1; i >= 0; i--) {
      if (results[i].messageId === lookup.quotedMessageId) {
        return results[i];
      }
    }
  }

  // 2. Quoted `.tt` / `.ig` download message match
  const quotedSource =
    lookup.quotedMessageId || lookup.quotedFileName
      ? findMediaSource(db, lookup)
      : null;
  if (quotedSource && (lookup.quotedMessageId || lookup.quotedFileName)) {
    // Check if there's also a matching HD result with the same sourceUrl
    for (let i = results.length - 1; i >= 0; i--) {
      if (
        results[i].chatId === lookup.chatId &&
        results[i].sourceUrl === quotedSource.sourceUrl
      ) {
        return results[i];
      }
    }
    return {
      chatId: lookup.chatId,
      senderId: lookup.senderId,
      command: ".hd status",
      sourceUrl: quotedSource.sourceUrl,
      platform: quotedSource.platform,
      fileName: quotedSource.fileName,
      createdAt: now,
    };
  }

  // 3. Most recent `.sw` / `.hd status` result by this sender in this chat
  for (let i = results.length - 1; i >= 0; i--) {
    const item = results[i];
    if (item.chatId === lookup.chatId && item.senderId === lookup.senderId) {
      return item;
    }
  }

  // 4. Most recent `.sw` / `.hd status` result in this chat (if sender didn't initiate it directly)
  for (let i = results.length - 1; i >= 0; i--) {
    if (results[i].chatId === lookup.chatId) {
      return results[i];
    }
  }

  return null;
}

export function listHdQualityReports(db: Database): HdQualityReport[] {
  return db.getSetting<HdQualityReport[]>(REPORTS_KEY, []);
}

export function saveHdQualityReport(
  db: Database,
  input: Omit<HdQualityReport, "id" | "createdAt"> & { createdAt?: number; bypassCooldown?: boolean },
): { status: "saved"; report: HdQualityReport } | { status: "duplicate"; existing: HdQualityReport } {
  const now = input.createdAt ?? Date.now();
  const reports = listHdQualityReports(db);

  if (!input.bypassCooldown) {
    for (let i = reports.length - 1; i >= 0; i--) {
      const r = reports[i];
      if (
        r.reporterId === input.reporterId &&
        now - r.createdAt <= DUPLICATE_COOLDOWN_MS &&
        (r.sourceUrl || "") === (input.sourceUrl || "") &&
        r.command === input.command &&
        (input.command !== ".report" || (r.note || "") === (input.note || ""))
      ) {
        return { status: "duplicate", existing: r };
      }
    }
  }

  const nextId = db.getSetting<number>(REPORT_SEQ_KEY, 0) + 1;
  db.setSetting(REPORT_SEQ_KEY, nextId);

  const report: HdQualityReport = {
    id: nextId,
    reporterId: input.reporterId,
    reporterName: input.reporterName,
    chatId: input.chatId,
    chatLabel: input.chatLabel,
    command: input.command,
    platform: input.platform,
    sourceUrl: input.sourceUrl,
    fileName: input.fileName,
    rawBytes: input.rawBytes,
    optBytes: input.optBytes,
    width: input.width,
    height: input.height,
    fps: input.fps,
    durationSec: input.durationSec,
    note: input.note || undefined,
    createdAt: now,
  };

  reports.push(report);
  if (reports.length > MAX_STORED_REPORTS) {
    reports.splice(0, reports.length - MAX_STORED_REPORTS);
  }
  db.setSetting(REPORTS_KEY, reports);
  return { status: "saved", report };
}

export function removeHdQualityReport(db: Database, id?: number): number {
  const reports = listHdQualityReports(db);
  if (id === undefined) {
    const count = reports.length;
    db.setSetting(REPORTS_KEY, []);
    return count;
  }
  const filtered = reports.filter((r) => r.id !== id);
  const removed = reports.length - filtered.length;
  if (removed > 0) {
    db.setSetting(REPORTS_KEY, filtered);
  }
  return removed;
}

const reportCompletions = new WeakMap<Database, Set<number>>();

export async function completeHdQualityReport(
  db: Database,
  id: number,
  notify: (report: HdQualityReport) => Promise<void>,
): Promise<"completed" | "not_found" | "in_progress"> {
  let pending = reportCompletions.get(db);
  if (!pending) {
    pending = new Set<number>();
    reportCompletions.set(db, pending);
  }
  if (pending.has(id)) return "in_progress";
  const report = listHdQualityReports(db).find(item => item.id === id);
  if (!report) return "not_found";
  pending.add(id);
  try {
    await notify(report);
    removeHdQualityReport(db, id);
    return "completed";
  } finally {
    pending.delete(id);
  }
}

function formatWibDateTime(ms: number): string {
  const parts = new Intl.DateTimeFormat("id-ID", {
    timeZone: "Asia/Jakarta",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(new Date(ms));
  const get = (t: string) => parts.find((p) => p.type === t)?.value || "00";
  return `${get("day")}/${get("month")}/${get("year")} ${get("hour")}:${get("minute")} WIB`;
}

function formatVideoSpecs(report: HdQualityReport): string {
  const parts: string[] = [];
  if (report.width && report.height) {
    parts.push(`${report.width}x${report.height}${report.fps ? ` ${report.fps}fps` : ""}`);
  }
  if (report.durationSec && report.durationSec > 0) {
    parts.push(`${report.durationSec.toFixed(1)}s`);
  }
  if (report.rawBytes && report.optBytes) {
    parts.push(
      `${(report.rawBytes / (1024 * 1024)).toFixed(1)} MB -> ${(report.optBytes / (1024 * 1024)).toFixed(1)} MB`,
    );
  }
  return parts.join(" • ");
}

export function formatOwnerReportNotification(report: HdQualityReport): string {
  const specs = formatVideoSpecs(report);
  const reporterClean = report.reporterId.replace(/@s\.whatsapp\.net$/, "");
  const lines = [
    `📢 *${report.command === ".report" ? "Laporan Masalah Aiko" : "Laporan Kualitas HD Status"} (#RPT-${report.id})*`,
    `• Pelapor: ${report.reporterName} (${reporterClean})`,
    `• Chat: ${report.chatLabel}`,
    `• Fitur: \`${report.command}\``,
    ...(report.command === ".report" ? [] : [`• Link: ${report.sourceUrl || "(tidak ada link — video unggahan langsung)"}`]),
  ];
  if (specs) lines.push(`• Detail Video: ${specs}`);
  if (report.fileName && !report.sourceUrl) lines.push(`• File: ${report.fileName}`);
  if (report.note) lines.push(`• Catatan: ${report.note}`);
  lines.push(`• Waktu: ${formatWibDateTime(report.createdAt)}`);
  lines.push("");
  lines.push("Ketik `.reports` untuk pantau semua laporan, `.reports done " + report.id + "` untuk tandai selesai.");
  return lines.join("\n");
}

export function formatOwnerReportList(reports: HdQualityReport[]): string {
  if (reports.length === 0) {
    return "Belum ada laporan (`.report`) yang masuk.";
  }
  const latest = [...reports].reverse().slice(0, 15);
  const lines = [`📋 *Daftar Laporan (${reports.length} total)*`];
  for (const r of latest) {
    const specs = formatVideoSpecs(r);
    lines.push(
      `\n*#RPT-${r.id}* · \`${r.command}\` · ${formatWibDateTime(r.createdAt)}\n` +
        `Pelapor: ${r.reporterName} (${r.chatLabel})\n` +
        `Jenis: ${r.command === ".report" ? "Masalah umum" : "Kualitas media"}${r.sourceUrl ? `\nLink: ${r.sourceUrl}` : ""}${specs ? `\nSpec: ${specs}` : ""}${r.note ? `\nCatatan: ${r.note}` : ""}`,
    );
  }
  lines.push(
    "\nKetik `.reports done <id>` untuk menandai selesai dan mengabari pelapor lewat chat pribadi, atau `.reports clear` untuk bersihkan semua.",
  );
  return lines.join("\n");
}
