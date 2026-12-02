import sharp from "sharp";
import { Database } from "../db/database";
import { ExpenseRecord } from "../db/types";
import { getWeekBoundaries, formatRp } from "./finance";

// ============================================================================
// 1. TYPES & CONSTANTS
// ============================================================================

export type ReportPeriod = "week" | "last_week" | "month" | "custom";

export interface CategorySummary {
  category: string;
  label: string;
  total: number;
  count: number;
  pct: number;
}

export interface DaySummary {
  date: string;
  total: number;
}

export interface ExpenseReport {
  period: ReportPeriod;
  title: string;
  rangeLabel: string;
  startDate: string;
  endDate: string;
  expenses: ExpenseRecord[];
  total: number;
  count: number;
  activeDays: number;
  averagePerActiveDay: number;
  budget: number | null;
  budgetPct: number | null;
  categories: CategorySummary[];
  days: DaySummary[];
  insights: string[];
}

export const CATEGORY_LABELS: Record<string, string> = {
  makan: "Makan / Minum",
  jajan: "Jajan / Camilan",
  transport: "Transport",
  keperluan_mendadak: "Keperluan Mendadak",
  tugas: "Tugas / Fotocopy",
  lainnya: "Lainnya",
};

const CATEGORY_COLORS: Record<string, string> = {
  makan: "#FF9F1C",
  jajan: "#FF4D8D",
  transport: "#2EC4B6",
  keperluan_mendadak: "#E63946",
  tugas: "#4361EE",
  lainnya: "#8D99AE",
};

const MONTH_SHORT = [
  "Jan", "Feb", "Mar", "Apr", "Mei", "Jun",
  "Jul", "Agu", "Sep", "Okt", "Nov", "Des",
];
const MONTH_LONG = [
  "Januari", "Februari", "Maret", "April", "Mei", "Juni",
  "Juli", "Agustus", "September", "Oktober", "November", "Desember",
];
const DAY_SHORT = ["Min", "Sen", "Sel", "Rab", "Kam", "Jum", "Sab"];

const SMALL_PURCHASE_LIMIT = 20_000;

// Image layout
const IMG_WIDTH = 940;
const PAD = 30;
const ROW_H = 46;
const FIRST_PAGE_ROWS = 11;
const NEXT_PAGE_ROWS = 20;
const MAX_IMAGES = 4;

// ============================================================================
// 2. REPORT BUILDING
// ============================================================================

export function categoryLabel(category: string): string {
  return CATEGORY_LABELS[category] ?? category;
}

function parseIsoDate(date: string): Date {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

/** "2026-10-24" -> "Sab, 24 Okt" */
export function formatShortDate(date: string): string {
  const d = parseIsoDate(date);
  return `${DAY_SHORT[d.getDay()]}, ${d.getDate()} ${MONTH_SHORT[d.getMonth()]}`;
}

function formatRangeDate(date: string): string {
  const d = parseIsoDate(date);
  return `${d.getDate()} ${MONTH_SHORT[d.getMonth()]} ${d.getFullYear()}`;
}

function jakartaNow(now: Date): Date {
  return new Date(now.toLocaleString("en-US", { timeZone: "Asia/Jakarta" }));
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function periodBounds(
  db: Database,
  userId: string,
  period: ReportPeriod,
  now: Date,
  customRange?: { startDate: string; endDate: string },
): { startDate: string; endDate: string; title: string; totalDays: number; elapsedDays: number } {
  const j = jakartaNow(now);
  if (period === "custom" && customRange) {
    const start = parseIsoDate(customRange.startDate);
    const end = parseIsoDate(customRange.endDate);
    const diffTime = Math.abs(end.getTime() - start.getTime());
    const totalDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24)) + 1;
    return {
      startDate: customRange.startDate,
      endDate: customRange.endDate,
      title: "Rekap Pengeluaran",
      totalDays,
      elapsedDays: totalDays,
    };
  }
  if (period === "last_week") {
    const budget = db.getUserBudget(userId);
    const lastWeekDate = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const w = getWeekBoundaries(lastWeekDate, budget?.allowanceDay ?? 0);
    return {
      startDate: w.weekStartDate,
      endDate: w.weekEndDate,
      title: "Pengeluaran Minggu Lalu",
      totalDays: 7,
      elapsedDays: 7,
    };
  }
  if (period === "week") {
    const budget = db.getUserBudget(userId);
    const w = getWeekBoundaries(now, budget?.allowanceDay ?? 0);
    return {
      startDate: w.weekStartDate,
      endDate: w.weekEndDate,
      title: "Pengeluaran Minggu Ini",
      totalDays: 7,
      elapsedDays: w.dayOfWeek,
    };
  }
  const y = j.getFullYear();
  const m = j.getMonth();
  const last = new Date(y, m + 1, 0).getDate();
  return {
    startDate: `${y}-${pad2(m + 1)}-01`,
    endDate: `${y}-${pad2(m + 1)}-${pad2(last)}`,
    title: `Pengeluaran ${MONTH_LONG[m]} ${y}`,
    totalDays: last,
    elapsedDays: j.getDate(),
  };
}

function normalizeDescription(desc: string): string {
  return desc.toLowerCase().replace(/[^a-z0-9\s+]/g, " ").replace(/\s+/g, " ").trim();
}

function buildInsights(
  period: ReportPeriod,
  expenses: ExpenseRecord[],
  total: number,
  categories: CategorySummary[],
  days: DaySummary[],
  budget: number | null,
  totalDays: number,
  elapsedDays: number,
): string[] {
  const insights: string[] = [];
  if (total <= 0 || expenses.length === 0) return insights;

  const pctOf = (v: number) => Math.round((v / total) * 100);
  const unit = period === "week" ? "minggu" : "bulan";

  // Budget pace
  if (budget && budget > 0) {
    const used = Math.round((total / budget) * 100);
    const elapsedPct = Math.round((elapsedDays / totalDays) * 100);
    if (total > budget) {
      insights.push(
        `Uangmu sudah lewat dari jatah ${unit} ini: terpakai ${formatRp(total)} dari ${formatRp(budget)} (lebih ${formatRp(total - budget)}).`,
      );
    } else if (used >= elapsedPct + 15) {
      insights.push(
        `Uang habis lebih cepat dari waktunya: ${used}% jatah ${unit} sudah terpakai, padahal baru ${elapsedPct}% ${unit} berjalan.`,
      );
    } else if (used >= 80) {
      insights.push(`Hati-hati, ${used}% jatah ${unit} ini sudah terpakai.`);
    }
  }

  // Top category
  const top = categories[0];
  if (top && top.pct >= 30) {
    insights.push(
      `Paling banyak habis di ${top.label}: ${formatRp(top.total)} (${top.pct}% dari total, ${top.count}x transaksi).`,
    );
  }

  // Biggest single expense
  const biggest = [...expenses].sort((a, b) => b.amount - a.amount)[0];
  if (biggest && biggest.amount / total >= 0.25 && expenses.length > 1) {
    insights.push(
      `Satu pengeluaran terbesar: "${biggest.description}" ${formatRp(biggest.amount)} (${pctOf(biggest.amount)}% dari total) pada ${formatShortDate(biggest.date)}.`,
    );
  }

  // Small frequent purchases (the classic leak)
  const small = expenses.filter((e) => e.amount < SMALL_PURCHASE_LIMIT);
  const smallTotal = small.reduce((s, e) => s + e.amount, 0);
  if (small.length >= 5 && pctOf(smallTotal) >= 15) {
    insights.push(
      `Jajan receh di bawah ${formatRp(SMALL_PURCHASE_LIMIT)} ada ${small.length}x, totalnya ${formatRp(smallTotal)} (${pctOf(smallTotal)}%). Kelihatannya kecil, tapi ini yang bikin uang bocor.`,
    );
  }

  // Repeated items
  const groups = new Map<string, { label: string; count: number; total: number }>();
  for (const e of expenses) {
    const key = normalizeDescription(e.description);
    if (!key) continue;
    const g = groups.get(key) ?? { label: e.description, count: 0, total: 0 };
    g.count += 1;
    g.total += e.amount;
    groups.set(key, g);
  }
  const repeated = [...groups.values()]
    .filter((g) => g.count >= 3)
    .sort((a, b) => b.total - a.total)[0];
  if (repeated) {
    insights.push(
      `"${repeated.label}" dibeli ${repeated.count}x dengan total ${formatRp(repeated.total)}. Coba dikurangi frekuensinya.`,
    );
  }

  // Peak day
  if (days.length >= 2) {
    const avg = total / days.length;
    const peak = [...days].sort((a, b) => b.total - a.total)[0];
    if (peak.total >= avg * 1.5) {
      insights.push(
        `Hari paling boros: ${formatShortDate(peak.date)} sebesar ${formatRp(peak.total)} (rata-rata hari aktif ${formatRp(Math.round(avg))}).`,
      );
    }
  }

  if (insights.length === 0) {
    insights.push("Pengeluaranmu masih terkendali, belum ada pos yang kelihatan bocor. Pertahankan ya!");
  }
  return insights.slice(0, 5);
}

export function buildExpenseReport(
  db: Database,
  userId: string,
  period: ReportPeriod,
  now = new Date(),
  customRange?: { startDate: string; endDate: string },
): ExpenseReport {
  const { startDate, endDate, title, totalDays, elapsedDays } = periodBounds(
    db,
    userId,
    period,
    now,
    customRange,
  );

  const expenses = db
    .getExpensesForRange(userId, startDate, endDate)
    .sort((a, b) => (a.date === b.date ? a.id - b.id : a.date < b.date ? -1 : 1));

  const total = expenses.reduce((s, e) => s + e.amount, 0);

  const catMap = new Map<string, { total: number; count: number }>();
  const dayMap = new Map<string, number>();
  for (const e of expenses) {
    const c = catMap.get(e.category) ?? { total: 0, count: 0 };
    c.total += e.amount;
    c.count += 1;
    catMap.set(e.category, c);
    dayMap.set(e.date, (dayMap.get(e.date) ?? 0) + e.amount);
  }

  const categories: CategorySummary[] = [...catMap.entries()]
    .map(([category, v]) => ({
      category,
      label: categoryLabel(category),
      total: v.total,
      count: v.count,
      pct: total > 0 ? Math.round((v.total / total) * 100) : 0,
    }))
    .sort((a, b) => b.total - a.total);

  const days: DaySummary[] = [...dayMap.entries()]
    .map(([date, t]) => ({ date, total: t }))
    .sort((a, b) => (a.date < b.date ? -1 : 1));

  const weekly = db.getUserBudget(userId)?.weeklyBudget ?? 0;
  const budget =
    weekly > 0
      ? period === "week"
        ? weekly
        : Math.round((weekly * totalDays) / 7)
      : null;

  return {
    period,
    title,
    rangeLabel: `${formatRangeDate(startDate)} - ${formatRangeDate(endDate)}`,
    startDate,
    endDate,
    expenses,
    total,
    count: expenses.length,
    activeDays: days.length,
    averagePerActiveDay: days.length ? Math.round(total / days.length) : 0,
    budget,
    budgetPct: budget ? Math.round((total / budget) * 100) : null,
    categories,
    days,
    insights: buildInsights(
      period,
      expenses,
      total,
      categories,
      days,
      budget,
      totalDays,
      elapsedDays,
    ),
  };
}

// ============================================================================
// 3. IMAGE RENDERING (SVG -> PNG)
// ============================================================================

function esc(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function truncate(text: string, max: number): string {
  return text.length > max ? text.slice(0, max - 1).trimEnd() + "…" : text;
}

function wrapText(text: string, maxChars: number): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let line = "";
  for (const w of words) {
    if (line && (line + " " + w).length > maxChars) {
      lines.push(line);
      line = w;
    } else {
      line = line ? line + " " + w : w;
    }
  }
  if (line) lines.push(line);
  return lines;
}

const FONT = `font-family="Segoe UI, Arial, Helvetica, sans-serif"`;

function text(
  x: number,
  y: number,
  value: string,
  opts: { size?: number; weight?: number; fill?: string; anchor?: "start" | "middle" | "end" } = {},
): string {
  const { size = 18, weight = 400, fill = "#111111", anchor = "start" } = opts;
  return `<text x="${x}" y="${y}" ${FONT} font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}">${esc(value)}</text>`;
}

type TableRow =
  | { kind: "expense"; index: number; record: ExpenseRecord }
  | { kind: "summary"; label: string; amount: number };

function splitRows(rows: TableRow[]): TableRow[][] {
  const pages: TableRow[][] = [];
  let i = 0;
  pages.push(rows.slice(i, i + FIRST_PAGE_ROWS));
  i += FIRST_PAGE_ROWS;
  while (i < rows.length) {
    pages.push(rows.slice(i, i + NEXT_PAGE_ROWS));
    i += NEXT_PAGE_ROWS;
  }
  return pages;
}

function prepareRows(report: ExpenseReport): TableRow[] {
  const maxRows = FIRST_PAGE_ROWS + NEXT_PAGE_ROWS * (MAX_IMAGES - 1);
  const all: TableRow[] = report.expenses.map((record, i) => ({
    kind: "expense",
    index: i + 1,
    record,
  }));
  if (all.length <= maxRows) return all;

  const hiddenCount = all.length - (maxRows - 1);
  const hidden = report.expenses.slice(0, hiddenCount);
  const hiddenTotal = hidden.reduce((s, e) => s + e.amount, 0);
  return [
    {
      kind: "summary",
      label: `${hiddenCount} transaksi lebih lama (disingkat)`,
      amount: hiddenTotal,
    },
    ...all.slice(hiddenCount),
  ];
}

function renderTableHeader(y: number): string {
  const cols = tableColumns();
  return [
    `<rect x="${PAD}" y="${y}" width="${IMG_WIDTH - PAD * 2}" height="${ROW_H}" fill="#111111"/>`,
    text(cols.no, y + 30, "#", { weight: 700, fill: "#FFFFFF", size: 17 }),
    text(cols.date, y + 30, "TANGGAL", { weight: 700, fill: "#FFFFFF", size: 17 }),
    text(cols.desc, y + 30, "KETERANGAN", { weight: 700, fill: "#FFFFFF", size: 17 }),
    text(cols.cat, y + 30, "KATEGORI", { weight: 700, fill: "#FFFFFF", size: 17 }),
    text(cols.amount, y + 30, "JUMLAH", { weight: 700, fill: "#FFFFFF", size: 17, anchor: "end" }),
  ].join("");
}

function tableColumns() {
  return {
    no: PAD + 14,
    date: PAD + 56,
    desc: PAD + 200,
    cat: PAD + 520,
    amount: IMG_WIDTH - PAD - 16,
  };
}

function renderRow(row: TableRow, y: number, zebra: boolean): string {
  const cols = tableColumns();
  const bg = zebra ? "#FFF1F6" : "#FFFFFF";
  const rect = `<rect x="${PAD}" y="${y}" width="${IMG_WIDTH - PAD * 2}" height="${ROW_H}" fill="${bg}" stroke="#111111" stroke-width="1"/>`;
  if (row.kind === "summary") {
    return (
      rect +
      text(cols.date, y + 30, row.label, { size: 17, fill: "#555555", weight: 600 }) +
      text(cols.amount, y + 30, formatRp(row.amount), { size: 18, weight: 700, fill: "#C1121F", anchor: "end" })
    );
  }
  const r = row.record;
  const color = CATEGORY_COLORS[r.category] ?? CATEGORY_COLORS.lainnya;
  const label = truncate(categoryLabel(r.category), 18);
  return (
    rect +
    text(cols.no, y + 30, String(row.index), { size: 16, fill: "#666666" }) +
    text(cols.date, y + 30, formatShortDate(r.date), { size: 17 }) +
    text(cols.desc, y + 30, truncate(r.description, 30), { size: 18, weight: 600 }) +
    `<rect x="${cols.cat - 8}" y="${y + 9}" width="${label.length * 9.4 + 22}" height="28" rx="14" fill="${color}" stroke="#111111" stroke-width="1.5"/>` +
    text(cols.cat + 3, y + 29, label, { size: 14, weight: 700, fill: "#FFFFFF" }) +
    text(cols.amount, y + 30, formatRp(r.amount), { size: 18, weight: 700, fill: "#C1121F", anchor: "end" })
  );
}

function renderCard(x: number, y: number, w: number, label: string, value: string, fill: string): string {
  return (
    `<rect x="${x + 4}" y="${y + 4}" width="${w}" height="92" fill="#111111"/>` +
    `<rect x="${x}" y="${y}" width="${w}" height="92" fill="${fill}" stroke="#111111" stroke-width="3"/>` +
    text(x + 18, y + 32, label, { size: 15, weight: 700, fill: "#333333" }) +
    text(x + 18, y + 72, value, { size: 28, weight: 800 })
  );
}

function renderCategoryBars(report: ExpenseReport, y: number): { svg: string; height: number } {
  const top = report.categories.slice(0, 5);
  const barX = PAD + 230;
  const barW = IMG_WIDTH - PAD * 2 - 230 - 190;
  let svg = text(PAD, y + 24, "KE MANA UANGMU PERGI", { size: 17, weight: 800 });
  let cy = y + 42;
  for (const c of top) {
    const color = CATEGORY_COLORS[c.category] ?? CATEGORY_COLORS.lainnya;
    const w = Math.max(6, Math.round((c.pct / 100) * barW));
    svg += text(PAD, cy + 22, truncate(c.label, 20), { size: 16, weight: 600 });
    svg += `<rect x="${barX}" y="${cy + 4}" width="${barW}" height="24" fill="#F1F1F1" stroke="#111111" stroke-width="1.5"/>`;
    svg += `<rect x="${barX}" y="${cy + 4}" width="${w}" height="24" fill="${color}" stroke="#111111" stroke-width="1.5"/>`;
    svg += text(barX + barW + 14, cy + 23, `${c.pct}%  ${formatRp(c.total)}`, { size: 15, weight: 700 });
    cy += 38;
  }
  return { svg, height: cy - y + 10 };
}

function renderNotes(report: ExpenseReport, y: number): { svg: string; height: number } {
  const lines: string[] = [];
  for (const note of report.insights) {
    const wrapped = wrapText(note, 94);
    wrapped.forEach((l, i) => lines.push((i === 0 ? "• " : "   ") + l));
  }
  const boxH = 64 + lines.length * 28 + 16;
  let svg =
    `<rect x="${PAD + 5}" y="${y + 5}" width="${IMG_WIDTH - PAD * 2}" height="${boxH}" fill="#111111"/>` +
    `<rect x="${PAD}" y="${y}" width="${IMG_WIDTH - PAD * 2}" height="${boxH}" fill="#FFF3B0" stroke="#111111" stroke-width="3"/>` +
    text(PAD + 20, y + 38, "CATATAN AIKO: DI MANA UANGMU BOCOR", { size: 18, weight: 800 });
  let ly = y + 74;
  for (const l of lines) {
    svg += text(PAD + 22, ly, l, { size: 17, weight: 500, fill: "#222222" });
    ly += 28;
  }
  return { svg, height: boxH + 10 };
}

async function svgToPng(svg: string): Promise<Buffer> {
  return sharp(Buffer.from(svg), { density: 144 }).png({ compressionLevel: 9 }).toBuffer();
}

/**
 * Renders the report into one or more PNG images. If the table does not fit in
 * one image it is split into several (max 4); notes go on the last image.
 */
export async function renderExpenseReportImages(report: ExpenseReport): Promise<Buffer[]> {
  const pages = splitRows(prepareRows(report));
  const totalPages = pages.length;
  const images: Buffer[] = [];

  for (let p = 0; p < totalPages; p++) {
    const isFirst = p === 0;
    const isLast = p === totalPages - 1;
    let y = PAD;
    let body = "";

    // Header banner
    body += `<rect x="${PAD + 5}" y="${y + 5}" width="${IMG_WIDTH - PAD * 2}" height="${isFirst ? 96 : 64}" fill="#111111"/>`;
    body += `<rect x="${PAD}" y="${y}" width="${IMG_WIDTH - PAD * 2}" height="${isFirst ? 96 : 64}" fill="#FF4D8D" stroke="#111111" stroke-width="3"/>`;
    if (isFirst) {
      body += text(PAD + 22, y + 44, `AIKO.OS  |  ${report.title.toUpperCase()}`, { size: 26, weight: 800, fill: "#FFFFFF" });
      body += text(PAD + 22, y + 76, report.rangeLabel, { size: 17, weight: 600, fill: "#FFFFFF" });
      y += 96 + 28;
    } else {
      body += text(PAD + 22, y + 40, `${report.title.toUpperCase()}  (lanjutan)`, { size: 20, weight: 800, fill: "#FFFFFF" });
      y += 64 + 24;
    }
    if (totalPages > 1) {
      body += text(IMG_WIDTH - PAD - 20, PAD + 36, `${p + 1}/${totalPages}`, { size: 20, weight: 800, fill: "#FFFFFF", anchor: "end" });
    }

    if (isFirst) {
      const cardW = Math.floor((IMG_WIDTH - PAD * 2 - 36) / 3);
      const thirdLabel = report.budget ? "TERPAKAI DARI JATAH" : "RATA-RATA / HARI AKTIF";
      const thirdValue = report.budget
        ? `${report.budgetPct}%`
        : formatRp(report.averagePerActiveDay);
      body += renderCard(PAD, y, cardW, "TOTAL PENGELUARAN", formatRp(report.total), "#FFD6E5");
      body += renderCard(PAD + cardW + 18, y, cardW, "JUMLAH TRANSAKSI", `${report.count}x`, "#D8F3DC");
      body += renderCard(PAD + (cardW + 18) * 2, y, cardW, thirdLabel, thirdValue, "#CDE7FF");
      y += 92 + 30;

      const bars = renderCategoryBars(report, y);
      body += bars.svg;
      y += bars.height + 16;
    }

    body += renderTableHeader(y);
    y += ROW_H;
    pages[p].forEach((row, i) => {
      body += renderRow(row, y, i % 2 === 1);
      y += ROW_H;
    });

    if (isLast) {
      body += `<rect x="${PAD}" y="${y}" width="${IMG_WIDTH - PAD * 2}" height="${ROW_H + 4}" fill="#FFD6E5" stroke="#111111" stroke-width="3"/>`;
      body += text(PAD + 16, y + 32, "TOTAL", { size: 19, weight: 800 });
      body += text(IMG_WIDTH - PAD - 16, y + 32, formatRp(report.total), { size: 21, weight: 800, fill: "#C1121F", anchor: "end" });
      y += ROW_H + 4 + 28;

      const notes = renderNotes(report, y);
      body += notes.svg;
      y += notes.height;
    }

    y += PAD + 6;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${IMG_WIDTH}" height="${y}" viewBox="0 0 ${IMG_WIDTH} ${y}"><rect width="100%" height="100%" fill="#FFF8EC"/>${body}</svg>`;
    images.push(await svgToPng(svg));
  }

  return images;
}

/** Short chat caption for the first image. */
export function formatReportCaption(report: ExpenseReport, imageCount: number): string {
  const top = report.categories[0];
  const topNote = top ? ` Paling banyak habis di ${top.label} (${top.pct}%).` : "";
  const multi = imageCount > 1 ? ` Tabelnya panjang, jadi aku bagi jadi ${imageCount} gambar ya.` : "";
  return `Ini ${report.title.toLowerCase()} kamu sayang, total ${formatRp(report.total)} dari ${report.count} transaksi.${topNote}${multi} Catatan bocornya ada di gambar terakhir.`;
}
