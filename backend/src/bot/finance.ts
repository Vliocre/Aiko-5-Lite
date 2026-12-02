import { Database } from "../db/database";
import { DailyBudgetStatus, ExpenseRecord } from "../db/types";

// ============================================================================
// 1. TYPES & CONSTANTS
// ============================================================================

export const DAY_NAMES_ID = [
  "Minggu",
  "Senin",
  "Selasa",
  "Rabu",
  "Kamis",
  "Jumat",
  "Sabtu",
] as const;

export type DayNameId = (typeof DAY_NAMES_ID)[number];

export interface WeekBoundaries {
  weekStartDate: string;
  weekEndDate: string;
  dayOfWeek: number;
  dayName: string;
  allowanceDayName: string;
  endDayName: string;
  daysRemaining: number;
  daysAfterToday: number;
  todayDateStr: string;
}

export interface ParsedExpenseItem {
  amount: number;
  description: string;
  category: string;
  date?: string;
}

export type ExpenseIntentType =
  | "log_expense"
  | "correct_expense"
  | "move_expense_date"
  | "convert_expense_to_income"
  | "set_budget"
  | "set_allowance_day"
  | "log_income"
  | "check_budget"
  | "adjust_balance";

export interface ExpenseIntent {
  type: ExpenseIntentType;
  amount?: number;
  allowanceDay?: number;
  description?: string;
  category?: string;
  date?: string;
  items?: ParsedExpenseItem[];
  targetQuery?: string;
  targetQueries?: string[];
}

const DAY_NAME_PATTERNS: ReadonlyArray<{ index: number; pattern: RegExp }> = [
  { index: 0, pattern: /\b(?:minggu|ahad|sun)\b/i },
  { index: 1, pattern: /\b(?:senin|mon)\b/i },
  { index: 2, pattern: /\b(?:selasa|tue)\b/i },
  { index: 3, pattern: /\b(?:rabu|wed)\b/i },
  { index: 4, pattern: /\b(?:kamis|thu)\b/i },
  { index: 5, pattern: /\b(?:jumat|jum'at|fri)\b/i },
  { index: 6, pattern: /\b(?:sabtu|sat)\b/i },
];

const CATEGORY_RULES: ReadonlyArray<{ category: string; pattern: RegExp }> = [
  {
    category: "makan",
    pattern:
      /\b(?:makan|minum|kopi|teh|susu|jus|air|galon|lunch|dinner|sarapan|jajan|warteg|mie|ayam|paha|dada|nasi|naspad|padang|sate|kambing|es|boba|snack|roti|kupat|tahu|tempe|ketoprak|bakso|soto|bubur|geprek|pecel|lele|seblak|martabak|gorengan|lauk|sayur|buah|cemilan)\b/i,
  },
  {
    category: "transport",
    pattern:
      /\b(?:bensin|pertalite|pertamax|ojol|gojek|grab|maxim|angkot|bus|kereta|krl|mrt|transport|parkir|toll|tol|ongkos)\b/i,
  },
  {
    category: "keperluan_mendadak",
    pattern:
      /\b(?:mendadak|darurat|obat|tambal|rusak|dokter|apotek|klinik|tagihan|listrik|pln|token|pdam)\b/i,
  },
  {
    category: "tugas",
    pattern: /\b(?:buku|fotocopy|print|tugas|alat\s+tulis|pulpen|kertas)\b/i,
  },
];

const BUDGET_CHECK_PATTERNS: ReadonlyArray<RegExp> = [
  /\b(?:bisa|boleh|maksimal|jatah|idealnya|ideal\s+nya|jatahnya)\s+(?:hari\s+ini\s+)?(?:make|pake|pakai|jajan|belanja|keluar|abis|habis)\s*(?:nya\s*)?(?:berapa|duit|uang)?\b/i,
  /\b(?:hari\s+ini|sehari|per\s*hari)\s+(?:bisa|boleh|maksimal|jatah|idealnya|ideal\s+nya)\s+(?:make|pake|pakai|jajan|belanja)\b/i,
  /\b(?:boleh|bisa)\s+jajan\s+berapa\b/i,
  /\bjatah\s+(?:uang|duit|jajan)?\s*(?:hari\s+ini|sehari|per\s*hari)?\s*berapa\b/i,
  /\bjatah\s+hari\s+ini\b/i,
  /\b(?:cek\s+(?:budget|keuangan|uang|saldo|duit)|kondisi\s+keuangan)\b/i,
  /\b(?:sisa|tinggal)\s+(?:berapa|uang\s+berapa|duit\s+berapa)\b/i,
  /\b(?:sisa|tinggal)\s+(?:uang|duit|saldo)(?:ku)?\s*(?:hari\s+ini|sekarang)?\s*(?:tinggal\s+)?berapa\b/i,
  /\b(?:uang|duit|saldo)(?:ku)?\s+(?:sisa|tinggal)\s*berapa\b/i,
  /\b(?:idealnya\s+sehari|sehari\s+maksimal\s+make)\b/i,
  /\bideal(?:nya|\s+nya)\b.*\b(?:make|pake|pakai|jajan|belanja|keluar|sehari|per\s*hari|berapa)\b/i,
  /\bberapa\b.*\bideal(?:nya|\s+nya)\b/i,
  /\b(?:sehari|per\s*hari)\s+(?:make|pake|pakai|jajan|belanja|abis|habis)\s+berapa\b/i,
  /\b(?:senin|selasa|rabu|kamis|jumat|sabtu|minggu)\s*(?:-|sampai|s\/d|sampe)\s*(?:senin|selasa|rabu|kamis|jumat|sabtu|minggu)\b.*\b(?:berapa|ideal|jatah|sehari|make|pake|pakai)\b/i,
];

const REMAINING_BALANCE_PATTERNS: ReadonlyArray<RegExp> = [
  /\b(?:uang|duit|saldo|dompet)(?:ku)?\s+(?:hari\s+ini\s+)?(?:sisa|tinggal)\b/i,
  /\b(?:hari\s+ini\s+)?(?:sisa|tinggal)\s+(?:uang|duit|saldo|dompet)(?:ku)?\b/i,
  /\b(?:hari\s+ini\s+)?(?:sisa|tinggal)\b/i,
];

// ============================================================================
// 2. CURRENCY, DATE & TEXT HELPERS
// ============================================================================

/**
 * Formats a number into Indonesian Rupiah string (e.g., "Rp30.000").
 */
export function formatRp(amount: number): string {
  return `Rp${Math.round(amount).toLocaleString("id-ID")}`;
}

/**
 * Removes currency/number tokens from a phrase to isolate item description.
 */
function stripCurrencyTokens(text: string): string {
  return text
    .replace(/,?\s*\b(?:total(?:nya)?|semua(?:nya)?|jumlah(?:nya)?)\s*(?:jadi\s*)?(?:rp\.?\s*)?\b\d+(?:[.,]\d+)?\s*(?:jt|juta|rb|ribu|k|r)?\b/gi, "")
    .replace(/(?:rp\.?\s*)?\b\d+(?:[.,]\d+)?\s*(?:jt|juta|rb|ribu|k|r)\b/gi, "")
    .replace(/(?:rp\.?\s*)?\b\d{1,3}(?:\.\d{3})+\b/gi, "")
    .replace(/(?:rp\.?\s+)\b\d+\b/gi, "")
    .replace(/\b\d{3,}\b/g, "");
}

/**
 * Parses day name in Indonesian (e.g., "minggu", "senin", "selasa") to 0-6 index (0 = Minggu).
 */
export function parseDayName(text: string): number | null {
  const t = text.trim().toLowerCase();
  for (const { index, pattern } of DAY_NAME_PATTERNS) {
    if (pattern.test(t)) return index;
  }
  return null;
}

/**
 * Parses Indonesian currency strings like "650rb", "650k", "650.000", "25rb", "1,5jt".
 */
export function parseAmount(text: string): number | null {
  const t = text.trim().toLowerCase();

  // "1.5jt", "1,5 juta"
  const jtMatch = t.match(/(\d+(?:[.,]\d+)?)\s*(?:jt|juta)\b/i);
  if (jtMatch) {
    const val = parseFloat(jtMatch[1].replace(",", "."));
    return Math.round(val * 1_000_000);
  }

  // "650rb", "650 ribu", "25rb", "500k", "15r" (common typo for rb)
  const rbMatch = t.match(/(\d+(?:[.,]\d+)?)\s*(?:rb|ribu|k|r)\b/i);
  if (rbMatch) {
    const val = parseFloat(rbMatch[1].replace(",", "."));
    return Math.round(val * 1_000);
  }

  // Standard digits: "Rp 650.000", "650000", "650.000"
  const numMatch = t.match(/(?:rp\.?\s*)?(\d{1,3}(?:\.\d{3})+|\d+)/i);
  if (numMatch) {
    const cleanNum = numMatch[1].replace(/\./g, "");
    const val = parseInt(cleanNum, 10);
    if (!isNaN(val) && val > 0) return val;
  }

  return null;
}

/**
 * Classifies an expense description into a category.
 */
function detectExpenseCategory(text: string, defaultCategory = "jajan"): string {
  for (const { category, pattern } of CATEGORY_RULES) {
    if (pattern.test(text)) return category;
  }
  return defaultCategory;
}

// ============================================================================
// 3. CYCLE & BUDGET CALCULATION
// ============================================================================

/**
 * Returns cycle boundaries for a given date in YYYY-MM-DD based on allowance start day (0 = Minggu).
 */
export function getWeekBoundaries(
  now = new Date(),
  allowanceDay: number = 0,
): WeekBoundaries {
  const d = new Date(now.toLocaleString("en-US", { timeZone: "Asia/Jakarta" }));
  const currentDay = d.getDay(); // 0 is Sunday, 1 is Monday ... 6 is Saturday

  const safeAllowanceDay =
    allowanceDay >= 0 && allowanceDay <= 6 ? allowanceDay : 0;
  const daysSinceStart = (currentDay - safeAllowanceDay + 7) % 7;
  const dayOfWeek = daysSinceStart + 1; // 1 to 7 relative to cycle

  const cycleStart = new Date(d);
  cycleStart.setDate(d.getDate() - daysSinceStart);

  const cycleEnd = new Date(cycleStart);
  cycleEnd.setDate(cycleStart.getDate() + 6);

  const formatDate = (date: Date): string => {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const dayOfMonth = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${dayOfMonth}`;
  };

  const endDayIndex = (safeAllowanceDay + 6) % 7;

  return {
    weekStartDate: formatDate(cycleStart),
    weekEndDate: formatDate(cycleEnd),
    dayOfWeek,
    dayName: DAY_NAMES_ID[currentDay],
    allowanceDayName: DAY_NAMES_ID[safeAllowanceDay],
    endDayName: DAY_NAMES_ID[endDayIndex],
    daysRemaining: 7 - daysSinceStart, // remaining days including today (1 to 7)
    daysAfterToday: 6 - daysSinceStart, // remaining days after today (0 to 6)
    todayDateStr: formatDate(d),
  };
}

/**
 * Builds the default summary advice stored on DailyBudgetStatus.
 */
function buildStatusAdvice(params: {
  isOverDailyLimit: boolean;
  daysAfterToday: number;
  daysRemaining: number;
  dayName: string;
  endDayName: string;
  allowanceDayName: string;
  spentToday: number;
  idealDailyLimitToday: number;
  remainingWeeklyBudget: number;
  remainingToday: number;
  adjustedDailyForRestOfWeek: number;
}): string {
  const {
    isOverDailyLimit,
    daysAfterToday,
    daysRemaining,
    dayName,
    endDayName,
    allowanceDayName,
    spentToday,
    idealDailyLimitToday,
    remainingWeeklyBudget,
    remainingToday,
    adjustedDailyForRestOfWeek,
  } = params;

  if (isOverDailyLimit) {
    if (daysAfterToday > 0) {
      return `Hari ini kepakai ${formatRp(spentToday)} (lewat dari jatah ideal ${formatRp(idealDailyLimitToday)}). Sisa uang kamu sekarang ${formatRp(remainingWeeklyBudget)}. Biar uang saku tetap cukup sampai hari ${endDayName} sebelum hari ${allowanceDayName} dapat uang saku baru, jatah ${daysAfterToday} hari ke depan disesuaikan jadi sekitar ${formatRp(adjustedDailyForRestOfWeek)} per hari yaa sayang 💕`;
    }
    return `Hari ini hari ${dayName} (hari terakhir siklus). Sisa uang saku ${formatRp(remainingWeeklyBudget)}. Besok hari ${allowanceDayName} sudah mulai siklus uang saku baru lagi kok ✨`;
  }

  if (daysRemaining > 1) {
    return `Pengeluaran hari ini ${formatRp(spentToday)}. Sisa uang kamu saat ini ${formatRp(remainingWeeklyBudget)}. Dari hari ini (${dayName}) sampai hari ${endDayName} masih ada ${daysRemaining} hari lagi sebelum hari ${allowanceDayName} dapat uang saku baru. Jadi idealnya sehari maksimal pakai sekitar ${formatRp(idealDailyLimitToday)} yaa biar pas dan aman sampai ${endDayName} 💕`;
  }
  return `Hari ini hari ${dayName} (hari terakhir siklus). Sisa jatah hari ini ${formatRp(remainingToday)}. Besok hari ${allowanceDayName} uang saku baru masuk lagi ✨`;
}

export function calculateDailyBudgetStatus(
  db: Database,
  userId: string,
  now = new Date(),
  overrideRemaining?: number,
): DailyBudgetStatus | null {
  const budget = db.getUserBudget(userId);
  if (!budget || (budget.weeklyBudget <= 0 && overrideRemaining === undefined)) {
    return null;
  }

  const allowanceDay = budget ? budget.allowanceDay ?? 0 : 0;
  const {
    weekStartDate,
    weekEndDate,
    dayOfWeek,
    dayName,
    allowanceDayName,
    endDayName,
    daysRemaining,
    daysAfterToday,
    todayDateStr,
  } = getWeekBoundaries(now, allowanceDay);

  const incomesThisWeek = db.getIncomesForRange(userId, weekStartDate, weekEndDate);
  const weeklyBudgetVal = budget ? budget.weeklyBudget : (overrideRemaining || 0);
  const totalIncomeThisWeek =
    weeklyBudgetVal + incomesThisWeek.reduce((sum, i) => sum + i.amount, 0);

  const expensesThisWeek = db.getExpensesForRange(userId, weekStartDate, weekEndDate);
  const totalSpentThisWeek = expensesThisWeek.reduce((sum, e) => sum + e.amount, 0);

  const remainingWeeklyBudget =
    overrideRemaining !== undefined
      ? overrideRemaining
      : totalIncomeThisWeek - totalSpentThisWeek;

  const expensesToday = expensesThisWeek.filter((e) => e.date === todayDateStr);
  const spentToday = expensesToday.reduce((sum, e) => sum + e.amount, 0);

  const baseDailyLimit = Math.round(weeklyBudgetVal / 7);

  // Today's fair share before today's expense: (remaining + spentToday) / daysRemaining
  const availableForDaysRemaining = remainingWeeklyBudget + spentToday;
  const idealDailyLimitToday = Math.max(
    0,
    Math.round(availableForDaysRemaining / daysRemaining),
  );
  const remainingToday = idealDailyLimitToday - spentToday;
  const isOverDailyLimit = spentToday > idealDailyLimitToday;

  const adjustedDailyForRestOfWeek = isOverDailyLimit
    ? daysAfterToday > 0
      ? Math.max(0, Math.floor(remainingWeeklyBudget / daysAfterToday))
      : Math.max(0, remainingWeeklyBudget)
    : idealDailyLimitToday;

  const advice = buildStatusAdvice({
    isOverDailyLimit,
    daysAfterToday,
    daysRemaining,
    dayName,
    endDayName,
    allowanceDayName,
    spentToday,
    idealDailyLimitToday,
    remainingWeeklyBudget,
    remainingToday,
    adjustedDailyForRestOfWeek,
  });

  return {
    weeklyBudget: weeklyBudgetVal,
    weekStartDate,
    weekEndDate,
    dayOfWeek,
    dayName,
    allowanceDayName,
    endDayName,
    daysRemaining,
    daysAfterToday,
    totalIncomeThisWeek,
    totalSpentThisWeek,
    remainingWeeklyBudget,
    spentToday,
    baseDailyLimit,
    idealDailyLimitToday,
    remainingToday,
    isOverDailyLimit,
    adjustedDailyForRestOfWeek,
    advice,
  };
}

/**
 * Adjusts user remaining budget by comparing with current calculated remaining balance.
 * If user has less than current calculated, an adjustment expense is logged.
 * If user has more than current calculated, an adjustment income is logged.
 * Returns the updated DailyBudgetStatus.
 */
export function adjustRemainingBalance(
  db: Database,
  userId: string,
  newRemaining: number,
  now = new Date(),
): DailyBudgetStatus {
  const budget = db.getUserBudget(userId);
  const allowanceDay = budget ? budget.allowanceDay ?? 0 : 0;
  const { weekStartDate } = getWeekBoundaries(now, allowanceDay);

  if (!budget || budget.weeklyBudget <= 0) {
    db.setUserWeeklyBudget(
      userId,
      Math.max(newRemaining, 650_000),
      weekStartDate,
      allowanceDay,
    );
  }

  const currentStatus = calculateDailyBudgetStatus(db, userId, now);
  const currentRemaining = currentStatus
    ? currentStatus.remainingWeeklyBudget
    : (budget?.weeklyBudget || newRemaining);

  const diff = currentRemaining - newRemaining;

  if (diff > 0) {
    db.addExpense(
      userId,
      diff,
      "Penyesuaian sisa saldo (pengeluaran sebelumnya)",
      "lainnya",
      weekStartDate,
    );
  } else if (diff < 0) {
    db.addIncome(
      userId,
      Math.abs(diff),
      "Penyesuaian saldo (tambahan sisa uang)",
      weekStartDate,
    );
  }

  return calculateDailyBudgetStatus(db, userId, now)!;
}

// ============================================================================
// 4. EXPENSE PARSING & NATURAL INTENT DETECTION
// ============================================================================

/**
 * Resolves relative date words in an expense note (e.g., "kemarin", "semalam", "hari sabtu")
 * to YYYY-MM-DD in Asia/Jakarta timezone.
 */
export function resolveRelativeExpenseDate(
  text: string,
  now = new Date(),
): string | undefined {
  const t = text.trim().toLowerCase();
  const d = new Date(now.toLocaleString("en-US", { timeZone: "Asia/Jakarta" }));

  const formatDate = (date: Date): string => {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const dayOfMonth = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${dayOfMonth}`;
  };

  if (/\b(?:kemarin\s+lusa|2\s+hari\s+(?:yang\s+)?lalu)\b/i.test(t)) {
    const target = new Date(d);
    target.setDate(d.getDate() - 2);
    return formatDate(target);
  }

  if (/\b(?:kemarin|kemaren|semalam|semalem)\b/i.test(t)) {
    const target = new Date(d);
    target.setDate(d.getDate() - 1);
    return formatDate(target);
  }

  const dayMatch = t.match(
    /\b(?:(?:hari|pas|waktu)\s+)?(minggu|ahad|senin|selasa|rabu|kamis|jumat|jum'at|sabtu)(?:\s+(?:kemarin|kemaren|lalu|tadi))?\b/i,
  );
  if (
    dayMatch &&
    (/\b(?:hari|pas|waktu|kemarin|kemaren|lalu)\b/i.test(t) ||
      /^(?:minggu|ahad|senin|selasa|rabu|kamis|jumat|jum'at|sabtu)\b/i.test(t))
  ) {
    const matchedDayIdx = parseDayName(dayMatch[1]);
    if (matchedDayIdx !== null) {
      const currentDayIdx = d.getDay();
      const diff = (currentDayIdx - matchedDayIdx + 7) % 7;
      if (diff > 0 && diff <= 6) {
        const target = new Date(d);
        target.setDate(d.getDate() - diff);
        return formatDate(target);
      }
    }
  }

  return undefined;
}

function parseSingleExpenseSegment(
  segment: string,
  defaultCategory = "jajan",
  inheritedDate?: string,
  now = new Date(),
): ParsedExpenseItem | null {
  const s = segment.trim();
  if (!s) return null;

  // Check if segment specifies an explicit total (e.g. "sate kambing 10, nasi 2, totalnya 38rb")
  const totalMatch = s.match(
    /\b(?:total(?:nya)?|semua(?:nya)?|jumlah(?:nya)?)\s*(?:jadi\s*)?((?:rp\.?\s*)?\d+(?:[.,]\d+)?\s*(?:jt|juta|rb|ribu|k|r)?|(?:rp\.?\s*)?\d{1,3}(?:\.\d{3})+)\b/i,
  );
  const amt = totalMatch ? parseAmount(totalMatch[1]) : parseAmount(s);
  if (!amt || amt < 500 || amt >= 100_000_000) return null;

  const category = detectExpenseCategory(s, defaultCategory);
  const itemDate = resolveRelativeExpenseDate(s, now) ?? inheritedDate;

  let desc = stripCurrencyTokens(s)
    .replace(/^[-•*#\d.]+\s*/, "")
    .replace(
      /\b(?:aiko|tadi|barusan|aku|udah|abis|habis|kemarin\s+lusa|kemarin|kemaren|semalam|semalem)\b/gi,
      "",
    )
    .replace(/[,;\s]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();

  if (!desc || desc.length < 2 || /^(?:beli|jajan|keluar|bayar)$/i.test(desc)) {
    desc = category === "makan" ? "beli makan" : "pengeluaran";
  }

  return {
    amount: amt,
    description: desc,
    category,
    ...(itemDate ? { date: itemDate } : {}),
  };
}

function extractMultipleExpenseItems(
  text: string,
  now = new Date(),
): ParsedExpenseItem[] {
  const isSummaryPart = (s: string) =>
    /^(?:total(?:nya)?|semua(?:nya)?|jumlah(?:nya)?)\b/i.test(s.trim());

  const rawLines = text
    .split(/\r?\n+/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !isSummaryPart(l));

  if (rawLines.length > 1) {
    let activeDate = resolveRelativeExpenseDate(rawLines[0], now);
    const items: ParsedExpenseItem[] = [];
    for (const line of rawLines) {
      const lineDate = resolveRelativeExpenseDate(line, now);
      if (lineDate) activeDate = lineDate;
      const parsed = parseSingleExpenseSegment(line, "jajan", activeDate, now);
      if (parsed) items.push(parsed);
    }
    if (items.length > 1) return items;
  }

  const amountTokens = text.match(
    /(?:rp\.?\s*)?\b\d+(?:[.,]\d+)?\s*(?:jt|juta|rb|ribu|k|r)\b|(?:rp\.?\s*)?\b\d{1,3}(?:\.\d{3})+\b/gi,
  );
  if (amountTokens && amountTokens.length > 1) {
    const inheritedDate = resolveRelativeExpenseDate(text, now);
    const parts = text
      .split(/[,;]|\b(?:sama|dan|terus)\b/i)
      .map((p) => p.trim())
      .filter((p) => p.length > 0 && !isSummaryPart(p));

    if (parts.length > 1) {
      const items = parts
        .map((part) => parseSingleExpenseSegment(part, "jajan", inheritedDate, now))
        .filter((item): item is ParsedExpenseItem => item !== null);
      if (items.length > 1) return items;
    }
  }

  return [];
}

function matchMoveExpenseDateIntent(
  t: string,
  now = new Date(),
): ExpenseIntent | null {
  const targetDate = resolveRelativeExpenseDate(t, now);
  if (!targetDate) return null;

  const cleanPart = (raw: string): string =>
    raw
      .replace(/[.,!?:;~'"`*]+/g, " ")
      .replace(
        /\b(?:oh|iya|eh|oiya|aiko|sayang|ralat|koreksi|revisi|catatan|pengeluaran|itu|tadi|harusnya|sebenarnya|masuk(?:nya)?|yang|di|ke|pas|waktu|hari|kemarin\s+lusa|kemarin|kemaren|semalam|semalem|lusa|minggu|ahad|senin|selasa|rabu|kamis|jumat|sabtu|ya|yaa|dong|deh|sih|nih|kok|kan|nah|aku|pake|pakai|buat|beli)\b/gi,
        " ",
      )
      .replace(/\s+/g, " ")
      .trim();

  // Case A: User explains receiving allowance yesterday + spending it on already-logged items without item prices
  // e.g. "kan aku dikirimin duit nya kemarin 650rb nah aku pake buat pecel sama admin ngambil duit"
  const allowanceWithItemsMatch = t.match(
    /\b(?:dikirimin|dikasih|ditransfer|dap[ae]t)\s+(?:duit|uang)(?:nya|\s+nya)?\b.*?\b(?:pake|pakai|buat|beli)\s+(?:buat\s+)?([^0-9]+)$/i,
  );
  if (allowanceWithItemsMatch) {
    const queries = allowanceWithItemsMatch[1]
      .split(/[,;]|\b(?:sama|dan|terus|serta)\b/i)
      .map(cleanPart)
      .filter((q) => q.length >= 2);
    if (queries.length > 0) {
      return {
        type: "move_expense_date",
        date: targetDate,
        targetQueries: queries,
        targetQuery: queries[0],
      };
    }
  }

  // Case B: No currency amount in message, and user refers to previously logged item(s) belonging to a relative date
  // e.g. "oh iya yang pecel bebek sama admin ngambil duit itu yang kemarin"
  if (parseAmount(t) !== null) return null;

  const isDateMoveCandidate =
    /\b(?:yang|ralat|koreksi|revisi|catatan|pengeluaran)\b.+\b(?:itu|tadi|harusnya|sebenarnya|masuk(?:nya)?)\b/i.test(
      t,
    ) ||
    /\b(?:itu|tadi)\s+(?:yang\s+|pengeluaran\s+|catatan\s+)?(?:kemarin|kemaren|semalam|semalem|lusa|hari\s+(?:minggu|senin|selasa|rabu|kamis|jumat|sabtu))\b/i.test(
      t,
    );
  if (!isDateMoveCandidate) return null;

  const queries = t
    .split(/[,;]|\b(?:sama|dan|terus|serta)\b/i)
    .map(cleanPart)
    .filter((q) => q.length >= 2);

  if (queries.length === 0) return null;

  return {
    type: "move_expense_date",
    date: targetDate,
    targetQueries: queries,
    targetQuery: queries[0],
  };
}

function matchCorrectionIntent(t: string): ExpenseIntent | null {
  const isCorrectionCandidate =
    /\b(?:itu\s+yang|yang\s+tadi|tadi\s+yang|koreksi|ralat|revisi|salah\s+ketik|salah\s+catat|harusnya)\b/i.test(
      t,
    ) || /^\.(?:koreksi|ralat|revisi)\b/i.test(t);

  if (!isCorrectionCandidate) return null;

  const amt = parseAmount(t);
  if (!amt || amt <= 0) return null;

  const target = stripCurrencyTokens(t)
    .replace(/[.,!?:;~'"`*]+/g, " ")
    .replace(
      /\b(?:koreksi|ralat|revisi|salah|ketik|catat|harusnya|maksudnya|maksudku|jadinya|jadi|sebenarnya|bukan|yang|tadi|itu|aiko|dong|sayang|ya|yaa|eh|tuh|nih|kok|malah|cuma|hanya|beli|jajan|bayar)\b/gi,
      "",
    )
    .replace(/\s+/g, " ")
    .trim();

  return {
    type: "correct_expense",
    amount: amt,
    targetQuery: target.length >= 2 ? target : undefined,
  };
}

function matchSetBudgetIntent(t: string): ExpenseIntent | null {
  const hasBudgetKeyword = /\b(?:uang\s+(?:jajan|saku)|budget|anggaran)\b/i.test(t);
  const hasWeeklyKeyword = /\b(?:per\s+minggu|seminggu|mingguan)\b/i.test(t);
  if (!hasBudgetKeyword || !hasWeeklyKeyword) return null;

  const amt = parseAmount(t);
  if (!amt || amt < 1_000) return null;

  const day = parseDayName(t);
  return {
    type: "set_budget",
    amount: amt,
    allowanceDay: day !== null ? day : undefined,
  };
}

function matchAllowanceDayIntent(t: string): ExpenseIntent | null {
  const hasScheduleKeyword =
    /\b(?:dikasih\s+uang|uang\s+(?:saku|jajan)\s+masuk|atur\s+hari|jadwal\s+uang|pemasukan)\b/i.test(
      t,
    );
  const hasFrequencyKeyword = /\b(?:hari|tiap|setiap)\b/i.test(t);
  if (!hasScheduleKeyword || !hasFrequencyKeyword) return null;

  const day = parseDayName(t);
  if (day === null) return null;

  return { type: "set_allowance_day", allowanceDay: day };
}

function matchRemainingBalanceIntent(t: string): ExpenseIntent | null {
  const isRemainingBalance = REMAINING_BALANCE_PATTERNS.some((pattern) =>
    pattern.test(t),
  );
  if (!isRemainingBalance) return null;

  const amt = parseAmount(t);
  if (!amt || amt <= 0) return null;

  return {
    type: "adjust_balance",
    amount: amt,
    description: "Penyesuaian Sisa Saldo",
  };
}

function matchConvertExpenseToIncomeIntent(t: string): ExpenseIntent | null {
  const isConvert =
    /\b(?:itu\s+(?:kan\s+)?uang\s+masuk|uang\s+masuk\s+itu|uang\s+masuk\s+tadi|(?:loh|eh|kok|bukan|salah\s+catat)[^.!?\n]*uang\s+masuk|uang\s+masuk[^.!?\n]*(?:bukan\s+pengeluaran|kok\s+jadi|kok\s+malah))\b/i.test(
      t,
    );
  if (!isConvert) return null;

  const amt = parseAmount(t);
  return {
    type: "convert_expense_to_income",
    amount: amt && amt > 0 ? amt : undefined,
  };
}

function matchIncomeIntent(t: string): ExpenseIntent | null {
  const isIncome =
    /\b(?:uang\s*(?:masuk|saku|jajan)|ada\s*uang\s*masuk|dap[ae]t\s*(?:uang|duit|transferan)|ada\s*transferan|ditransfer|dikasih\s*(?:uang|duit|mama|ayah|ortu)?|pemasukan|tambah\s*saldo|isi\s*saldo|gaji(?:an)?|bonus)\b/i.test(
      t,
    );
  if (!isIncome) return null;

  const amt = parseAmount(t);
  if (!amt || amt < 1_000) return null;

  let desc = stripCurrencyTokens(t)
    .replace(/[.,!?:;~'"`*]+/g, " ")
    .replace(/\b(?:aiko|tadi|barusan|aku|udah|ada|dap[ae]t|dapat|masuk|uang|duit)\b/gi, "")
    .replace(/\s+/g, " ")
    .trim();

  if (!desc || desc.length < 2 || /^(?:pemasukan|transferan|masuk|saldo)$/i.test(desc)) {
    desc = "Uang Masuk / Pemasukan";
  }

  return {
    type: "log_income",
    amount: amt,
    description: desc,
  };
}

function matchBudgetCheckIntent(t: string): ExpenseIntent | null {
  const isBudgetCheck = BUDGET_CHECK_PATTERNS.some((pattern) => pattern.test(t));
  if (!isBudgetCheck) return null;

  const specificAmt = parseAmount(t);
  if (specificAmt && specificAmt > 0) {
    return { type: "check_budget", amount: specificAmt };
  }
  return { type: "check_budget" };
}

function matchExpenseLogIntent(t: string): ExpenseIntent | null {
  // 1. Multi-item / multi-line expenses
  const multiItems = extractMultipleExpenseItems(t);
  if (multiItems.length > 1) {
    const totalAmt = multiItems.reduce((sum, it) => sum + it.amount, 0);
    return {
      type: "log_expense",
      amount: totalAmt,
      description: multiItems.map((it) => it.description).join(", "),
      category: multiItems[0].category,
      date: multiItems[0].date,
      items: multiItems,
    };
  }

  // 2. Exclude non-expense contexts (wishes, questions, loans, income)
  if (
    t.includes("?") ||
    /\b(?:pengen|ingin|mau\s+nabung|nabung|wishlist|impian|cita-cita|pinjam|utang|hutang|uang\s*masuk|pemasukan|ditransfer|transferan|dap[ae]t\s*(?:uang|duit)|dikasih\s*(?:uang|duit)|gaji(?:an)?)\b/i.test(
      t,
    )
  ) {
    return null;
  }

  const hasExpenseKeywords =
    /\b(?:beli|keluar|jajan|bayar|abis|habis|ongkos|makan|minum|kopi|teh|susu|jus|air|galon|sarapan|lunch|dinner|warteg|mie|ayam|paha|dada|nasi|naspad|padang|sate|kambing|es|boba|snack|roti|kupat|tahu|tempe|ketoprak|bakso|soto|bubur|geprek|pecel|lele|seblak|martabak|gorengan|lauk|sayur|buah|cemilan|fotocopy|print|buku|pulpen|kertas|bensin|pertalite|pertamax|ojol|gojek|grab|maxim|angkot|parkir|tol|toll|topup|top\s*up|belanja|langganan|tagihan|token|listrik|pln|kuota|pulsa|paket\s+data|wifi|internet|pdam|kos|kost|sewa|iuran|cicilan|laundry|sabun|shampo|skincare|obat|apotek|dokter|totalnya)\b/i.test(
      t,
    );

  // Shorthand expense note: e.g. "25rb token", "ayam paha atas 9rb", "kado 50rb"
  const hasExplicitCurrencyToken =
    /(?:rp\.?\s*\d+|\b\d+(?:[.,]\d+)?\s*(?:jt|juta|rb|ribu|k|r)\b|\b\d{1,3}(?:\.\d{3})+\b)/i.test(
      t,
    );
  const strippedWords = stripCurrencyTokens(t)
    .replace(/[.,!?:;~'"`*]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter((w) => w.length >= 2);
  const isShortItemNote =
    hasExplicitCurrencyToken &&
    strippedWords.length >= 1 &&
    strippedWords.length <= 6 &&
    !/\b(?:jam|menit|detik|hari|minggu|bulan|tahun|kali|orang|persen)\b/i.test(t);

  if (!hasExpenseKeywords && !isShortItemNote) return null;

  const single = parseSingleExpenseSegment(t);
  if (!single || single.amount <= 0) return null;

  return {
    type: "log_expense",
    amount: single.amount,
    description: single.description,
    category: single.category,
    date: single.date,
  };
}

/**
 * Detects natural-language finance intents from a user message.
 */
export function detectExpenseIntent(text: string): ExpenseIntent | null {
  const t = text.trim();
  if (!t) return null;

  return (
    matchMoveExpenseDateIntent(t) ??
    matchCorrectionIntent(t) ??
    matchConvertExpenseToIncomeIntent(t) ??
    matchSetBudgetIntent(t) ??
    matchAllowanceDayIntent(t) ??
    matchRemainingBalanceIntent(t) ??
    matchIncomeIntent(t) ??
    matchBudgetCheckIntent(t) ??
    matchExpenseLogIntent(t)
  );
}

export interface ExpenseReportIntent {
  periods: Array<"week" | "last_week" | "month" | "custom">;
  customRange?: { startDate: string; endDate: string };
}

const INDO_MONTH_NAMES = [
  "januari",
  "februari",
  "maret",
  "april",
  "mei",
  "juni",
  "juli",
  "agustus",
  "september",
  "oktober",
  "november",
  "desember",
];
const INDO_SHORT_MONTH_NAMES = [
  "jan",
  "feb",
  "mar",
  "apr",
  "mei",
  "jun",
  "jul",
  "agu",
  "sep",
  "okt",
  "nov",
  "des",
];

function parseIndonesianDate(
  dayStr: string,
  monthStr: string,
  yearStr?: string | number,
  fallbackYear = new Date().getFullYear(),
): string | null {
  const day = parseInt(dayStr, 10);
  if (isNaN(day) || day < 1 || day > 31) return null;
  const mLower = monthStr.toLowerCase();
  let mIdx = INDO_MONTH_NAMES.indexOf(mLower);
  if (mIdx === -1) mIdx = INDO_SHORT_MONTH_NAMES.indexOf(mLower);
  if (mIdx === -1) return null;
  const year = yearStr ? parseInt(String(yearStr), 10) : fallbackYear;
  return `${year}-${String(mIdx + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function extractCustomDateRange(
  text: string,
  now = new Date(),
): { startDate: string; endDate: string } | null {
  const t = text.toLowerCase();
  const currentYear = now.getFullYear();

  // 1. Range: 'tanggal 31 oktober sampai 6 november' or '31 okt - 6 nov 2026'
  const rangePattern =
    /(?:tanggal\s+|tgl\s+)?(\d{1,2})\s+([a-z]+)(?:\s+(\d{4}))?\s*(?:sampai|s\/?d|hingga|-)\s*(?:tanggal\s+|tgl\s+)?(\d{1,2})\s+([a-z]+)(?:\s+(\d{4}))?/i;
  const rm = t.match(rangePattern);
  if (rm) {
    const startYear = rm[3] ? parseInt(rm[3], 10) : rm[6] ? parseInt(rm[6], 10) : currentYear;
    const endYear = rm[6] ? parseInt(rm[6], 10) : startYear;
    const startDate = parseIndonesianDate(rm[1], rm[2], startYear, currentYear);
    const endDate = parseIndonesianDate(rm[4], rm[5], endYear, currentYear);
    if (startDate && endDate) {
      return {
        startDate: startDate <= endDate ? startDate : endDate,
        endDate: startDate <= endDate ? endDate : startDate,
      };
    }
  }

  // 2. Single Date: 'tanggal 31 oktober'
  const singlePattern = /(?:tanggal\s+|tgl\s+)(\d{1,2})\s+([a-z]+)(?:\s+(\d{4}))?/i;
  const sm = t.match(singlePattern);
  if (sm) {
    const year = sm[3] ? parseInt(sm[3], 10) : currentYear;
    const date = parseIndonesianDate(sm[1], sm[2], year, currentYear);
    if (date) {
      return { startDate: date, endDate: date };
    }
  }

  return null;
}

/**
 * Detects a request for an expense table/report image, e.g.
 * "bikinin tabel pengeluaran minggu ini", "rekap keuangan bulan ini",
 * "buatkan gambar pengeluaran tanggal 31 oktober sampai 6 november".
 * Returns the requested periods (week, last_week, month, and/or custom date range).
 */
export function detectExpenseReportIntent(
  text: string,
  now = new Date(),
): ExpenseReportIntent | null {
  const t = text.trim().toLowerCase();
  if (!t || t.startsWith(".") || t.startsWith("/")) return null;

  const wantsReport =
    /\b(?:tabel|rekap(?:an)?|laporan|report|ringkasan|rangkuman|grafik|gambar|catatan)\b/.test(
      t,
    );
  const aboutMoney =
    /\b(?:pengeluaran|keuangan|uang|duit|jajan|belanja|boros|bocor)\b/.test(t);
  const leakQuestion =
    /\b(?:bocor|boros)\b.*\b(?:mana|dimana|di\s+mana)\b|\b(?:mana|dimana|di\s+mana)\b.*\b(?:bocor|boros)\b/.test(
      t,
    );

  if (!((wantsReport && aboutMoney) || leakQuestion)) return null;

  const customRange = extractCustomDateRange(t, now);
  if (customRange) {
    return { periods: ["custom"], customRange };
  }

  const wantsLastWeek = /\b(?:minggu\s+lalu|pekan\s+lalu)\b/.test(t);
  const wantsMonth = /\b(?:bulan|bulanan|perbulan|per\s+bulan)\b/.test(t);
  const wantsWeek = /\b(?:minggu|mingguan|perminggu|per\s+minggu|pekan)\b/.test(t);

  const periods: Array<"week" | "last_week" | "month" | "custom"> = [];
  if (wantsLastWeek) periods.push("last_week");
  else if (wantsWeek || !wantsMonth) periods.push("week");
  if (wantsMonth) periods.push("month");
  return { periods };
}

// ============================================================================
// 5. WHATSAPP & PROMPT FORMATTERS
// ============================================================================

export function formatBudgetStatusForWhatsApp(status: DailyBudgetStatus): string {
  const progressPct = Math.min(
    100,
    Math.round((status.totalSpentThisWeek / status.weeklyBudget) * 100),
  );

  const filled = Math.round(progressPct / 10);
  const bar = "█".repeat(filled) + "░".repeat(Math.max(0, 10 - filled));

  return `💰 *Manajemen Keuangan & Anggaran*
🗓️ Periode: *${status.weekStartDate}* s/d *${status.weekEndDate}* (${status.dayName})
💵 Jadwal Uang Masuk: Setiap hari *${status.allowanceDayName}*

📊 *Status Anggaran Minggu Ini:*
├ Total uang saku: *${formatRp(status.weeklyBudget)}*
├ Total terpakai: *${formatRp(status.totalSpentThisWeek)}* (${progressPct}%)
├ Sisa minggu ini: *${formatRp(status.remainingWeeklyBudget)}*
╰ [${bar}]

🗓️ *Jatah Hari Ini (${status.dayName}, sisa ${status.daysRemaining} hari ke depan):*
├ Jatah ideal hari ini: *${formatRp(status.idealDailyLimitToday)}*
├ Pengeluaran hari ini: *${formatRp(status.spentToday)}*
╰ Sisa jatah hari ini: *${formatRp(status.remainingToday)}*

💡 *Solusi Aiko:*
${status.advice}

_Ketik '.uang catat <jumlah> | <ket>' untuk belanja, atau '.uang hari <hari>' untuk ganti jadwal uang masuk_`;
}

export function formatFinanceForPrompt(
  status: DailyBudgetStatus | null,
  recentExpenses?: ExpenseRecord[],
): string {
  if (!status) return "";

  const nextDaysIdeal =
    status.daysAfterToday > 0
      ? Math.max(0, Math.floor(status.remainingWeeklyBudget / status.daysAfterToday))
      : Math.max(0, status.remainingWeeklyBudget);

  const statusNote = status.isOverDailyLimit
    ? `Pengguna MELEBIHI batas ideal hari ini (${formatRp(status.idealDailyLimitToday)}). Jatah baru untuk sisa ${status.daysAfterToday} hari ke depan (besok s/d ${status.endDayName}) adalah ${formatRp(status.adjustedDailyForRestOfWeek)}/hari (${formatRp(status.remainingWeeklyBudget)} dibagi ${status.daysAfterToday} hari). Berikan respon suportif, solutif, dan sebutkan angka ${formatRp(status.adjustedDailyForRestOfWeek)}/hari dengan manis tanpa kaku.`
    : `Pengeluaran hari ini masih aman dalam batas wajar. Jika pengguna bertanya jatah untuk hari ini s/d ${status.endDayName} (${status.daysRemaining} hari) jawab ${formatRp(status.idealDailyLimitToday)}/hari; jika pengguna bertanya khusus untuk ${status.daysAfterToday} hari ke depan (mulai besok s/d ${status.endDayName}) jawab ${formatRp(nextDaysIdeal)}/hari (${formatRp(status.remainingWeeklyBudget)} dibagi ${status.daysAfterToday} hari).`;

  const cycleExpenses = (recentExpenses || []).filter(
    (e) => e.date >= status.weekStartDate && e.date <= status.weekEndDate,
  );
  const expenseLines =
    cycleExpenses.length > 0
      ? `\n- Rincian item pengeluaran minggu ini (${status.weekStartDate} s/d ${status.weekEndDate}):\n` +
        cycleExpenses
          .map((e) => `  * [${e.date}] ${e.description}: ${formatRp(e.amount)}`)
          .join("\n")
      : "";

  return `\n\n=== STATUS KEUANGAN & ANGGARAN UANG SAKU PENGGUNA (DATA REAL-TIME TERBARU) ===
- Jadwal uang saku diberikan: Setiap hari ${status.allowanceDayName} (Siklus ${status.weekStartDate} s/d ${status.weekEndDate}, berakhir hari ${status.endDayName})
- Hari saat ini: ${status.dayName} (Sisa ${status.daysRemaining} hari termasuk hari ini, atau ${status.daysAfterToday} hari mulai besok sampai ${status.endDayName})
- Uang saku mingguan: ${formatRp(status.weeklyBudget)}
- Total terpakai minggu ini: ${formatRp(status.totalSpentThisWeek)}
- Pengeluaran khusus hari ini (${status.dayName}): ${formatRp(status.spentToday)}
- Sisa uang saku saat ini (TERBARU & AKURAT): ${formatRp(status.remainingWeeklyBudget)}
- Jatah ideal harian hari ini: ${formatRp(status.idealDailyLimitToday)}/hari (Sisa kuota hari ini: ${formatRp(status.remainingToday)})
- Jatah ideal per hari untuk sisa ${status.daysAfterToday} hari ke depan (besok s/d ${status.endDayName}): ${formatRp(nextDaysIdeal)}/hari${expenseLines}
- ATURAN MUTLAK ANGKA KEUANGAN: Kamu WAJIB menggunakan angka sisa uang terbaru di atas yaitu ${formatRp(status.remainingWeeklyBudget)}! Jangan pernah mengarang atau menghitung ulang sisa uang sendiri yang berbeda dari ${formatRp(status.remainingWeeklyBudget)}. Pengeluaran hari kemarin yang masih dalam siklus minggu ini (${status.weekStartDate} s/d ${status.weekEndDate}) TETAP memotong uang saku mingguan, hanya saja tidak dihitung sebagai pengeluaran hari ini (${formatRp(status.spentToday)}).
- ${statusNote}`;
}

/**
 * Natural conversational companion reply for logged expenses.
 */
export function formatNaturalExpenseReply(
  status: DailyBudgetStatus,
  amount: number,
  description?: string,
  items?: ParsedExpenseItem[],
): string {
  const remainingStr = formatRp(status.remainingWeeklyBudget);
  const spentTodayStr = formatRp(status.spentToday);
  const idealDailyStr = formatRp(status.idealDailyLimitToday);

  let guidance = "";
  if (status.isOverDailyLimit) {
    if (status.daysAfterToday > 0) {
      const overDiff = status.spentToday - status.idealDailyLimitToday;
      const overPhrase =
        overDiff <= 15_000
          ? `agak lewat dikit dari jatah ideal harian (${idealDailyStr})`
          : `udah lewat dari jatah ideal harian (${idealDailyStr})`;
      guidance = `Hari ini udah kepakai *${spentTodayStr}*, ${overPhrase}. Tapi tenang aja sayang, biar aman sampai hari ${status.endDayName}, untuk ${status.daysAfterToday} hari ke depan jatahnya disesuaikan jadi sekitar *${formatRp(status.adjustedDailyForRestOfWeek)}* per hari yaa 💕`;
    } else {
      guidance = `Hari ini hari ${status.dayName} terakhir siklus kok, besok hari ${status.allowanceDayName} uang saku baru udah masuk lagi ✨`;
    }
  } else if (status.spentToday > 0 && status.daysRemaining > 1) {
    if (status.daysAfterToday > 0) {
      guidance = `Untuk hari ini, sisa jatah belanjamu masih ada *${formatRp(status.remainingToday)}* (dari kuota harian ${idealDailyStr}). Dan untuk hari berikutnya sampai hari ${status.endDayName} jatahnya sekitar *${idealDailyStr}* per hari yaa biar pas dan hemat 💕`;
    } else {
      guidance = `Sisa jatah belanjamu untuk hari ini masih ada *${formatRp(status.remainingToday)}*. Besok hari ${status.allowanceDayName} uang saku baru udah masuk kok ✨`;
    }
  } else if (status.daysRemaining > 1) {
    guidance = `Karena masih ada ${status.daysRemaining} hari lagi sampai hari ${status.endDayName} sebelum hari ${status.allowanceDayName} dapat uang saku baru, idealnya sehari maksimal pakai sekitar *${idealDailyStr}* yaa biar pas dan hemat 💕`;
  } else {
    guidance = `Hari ini hari terakhir sebelum uang saku baru masuk besok hari ${status.allowanceDayName}, sisa jatahmu masih aman kok ✨`;
  }

  if (items && items.length > 1) {
    const listStr = items
      .map((it) => `• ${it.description}: *${formatRp(it.amount)}*`)
      .join("\n");
    return `Udah aku catat yaa sayang~ Total pengeluaran *${formatRp(amount)}*:\n${listStr}\n\nSekarang sisa uang kamu tinggal *${remainingStr}*.\n\n${guidance}`;
  }

  const descStr =
    description && description.toLowerCase() !== "pengeluaran"
      ? ` buat ${description}`
      : "";
  return `Udah aku catat yaa sayang~ Pengeluaran *${formatRp(amount)}*${descStr}. Sekarang sisa uang kamu tinggal *${remainingStr}*.\n\n${guidance}`;
}

/**
 * Natural conversational companion reply for corrected expense.
 */
export function formatNaturalCorrectionReply(
  status: DailyBudgetStatus,
  itemDesc: string,
  oldAmount: number,
  newAmount: number,
): string {
  const remainingStr = formatRp(status.remainingWeeklyBudget);
  const spentTodayStr = formatRp(status.spentToday);
  const idealDailyStr = formatRp(status.idealDailyLimitToday);

  let guidance = "";
  if (status.isOverDailyLimit) {
    if (status.daysAfterToday > 0) {
      guidance = `Sekarang total belanja hari ini jadi *${spentTodayStr}* (agak lewat dari jatah ideal ${idealDailyStr}). Biar aman sampai hari ${status.endDayName}, untuk ${status.daysAfterToday} hari ke depan jatahnya disesuaikan jadi sekitar *${formatRp(status.adjustedDailyForRestOfWeek)}* per hari yaa 💕`;
    } else {
      guidance = `Sekarang total pengeluaran hari ini jadi *${spentTodayStr}*. Besok hari ${status.allowanceDayName} uang saku baru udah masuk lagi kok ✨`;
    }
  } else if (status.spentToday > 0 && status.daysRemaining > 1) {
    if (status.daysAfterToday > 0) {
      guidance = `Sekarang total belanja hari ini jadi *${spentTodayStr}*. Sisa jatah belanja hari ini masih ada *${formatRp(status.remainingToday)}*, dan untuk hari berikutnya sampai hari ${status.endDayName} jatahnya sekitar *${idealDailyStr}* per hari yaa biar pas dan hemat 💕`;
    } else {
      guidance = `Sekarang sisa jatah belanjamu untuk hari ini masih ada *${formatRp(status.remainingToday)}*. Besok hari ${status.allowanceDayName} uang saku baru udah masuk kok ✨`;
    }
  } else {
    guidance = `Idealnya sehari maksimal pakai sekitar *${idealDailyStr}* yaa biar pas dan hemat 💕`;
  }

  return `Siap sayang, catatan pengeluaran *[${itemDesc}]* udah aku koreksi dari *${formatRp(oldAmount)}* jadi *${formatRp(newAmount)}* yaa! ✏️✨\n\nSekarang sisa uang kamu ada *${remainingStr}*.\n\n${guidance}`;
}

/**
 * Natural conversational companion reply when moving expense(s) to another date (e.g. yesterday).
 */
export function formatNaturalDateCorrectionReply(
  status: DailyBudgetStatus,
  movedItems: Array<{ description: string; amount: number }>,
  targetDate: string,
): string {
  const remainingStr = formatRp(status.remainingWeeklyBudget);
  const spentTodayStr = formatRp(status.spentToday);
  const idealDailyStr = formatRp(status.idealDailyLimitToday);
  const itemsLabel = movedItems
    .map((it) => `*${it.description}* (${formatRp(it.amount)})`)
    .join(" dan ");

  let guidance = "";
  if (status.isOverDailyLimit && status.daysAfterToday > 0) {
    guidance = `Untuk hari ini (${status.dayName}), pengeluaranmu sekarang tercatat *${spentTodayStr}*, dan jatah untuk ${status.daysAfterToday} hari ke depan sampai hari ${status.endDayName} sekitar *${formatRp(status.adjustedDailyForRestOfWeek)}* per hari yaa 💕`;
  } else if (status.daysRemaining > 1) {
    guidance = `Jadi untuk hari ini (${status.dayName}), pengeluaranmu sekarang tercatat *${spentTodayStr}*, sisa jatah belanja hari ini masih ada *${formatRp(status.remainingToday)}* (dari kuota harian ${idealDailyStr}), dan untuk hari berikutnya sampai hari ${status.endDayName} jatahnya sekitar *${idealDailyStr}* per hari yaa biar pas dan hemat 💕`;
  } else {
    guidance = `Jadi pengeluaran khusus hari ini (${status.dayName}) tercatat *${spentTodayStr}* dan sisa jatah hari ini *${formatRp(status.remainingToday)}* ✨`;
  }

  return `Siap sayang! Catatan pengeluaran ${itemsLabel} udah aku pindahin ke tanggal kemarin (*${targetDate}*) yaa 🗓️✨\n\nKarena masih dalam siklus minggu ini, total sisa uang saku kamu tetap *${remainingStr}*.\n\n${guidance}`;
}

/**
 * Natural conversational companion reply for budget inquiries / daily spending limits.
 */
export function formatNaturalBudgetCheck(
  status: DailyBudgetStatus,
  simulatedSpend?: number,
): string {
  const remainingStr = formatRp(status.remainingWeeklyBudget);
  const idealDailyStr = formatRp(status.idealDailyLimitToday);

  if (simulatedSpend && simulatedSpend > 0) {
    const afterSpend = status.remainingWeeklyBudget - simulatedSpend;
    if (afterSpend < 0) {
      return `Waduh sayang, kalau kamu pakai *${formatRp(simulatedSpend)}*, uangmu bakal kurang karena sisa uang kamu sekarang tinggal *${remainingStr}* 🥺 Coba kurangi belanjanya yaa biar cukup sampai hari ${status.endDayName}~`;
    }
    const days = status.daysAfterToday > 0 ? status.daysAfterToday : 1;
    const adjustedNext = Math.max(0, Math.floor(afterSpend / days));
    return `Kalau kamu belanja *${formatRp(simulatedSpend)}*, sisa uang kamu bakal jadi *${formatRp(afterSpend)}* sayang. Biar tetap cukup sampai hari ${status.endDayName} sebelum hari ${status.allowanceDayName} uang saku baru masuk, untuk ${days} hari berikutnya maksimal sekitar *${formatRp(adjustedNext)}* per hari yaa 💕`;
  }

  if (status.spentToday > 0) {
    if (status.isOverDailyLimit) {
      return `Sayang, hari ini kamu udah kepakai *${formatRp(status.spentToday)}*, dan sisa uangmu sekarang ada *${remainingStr}*. Karena udah lewat dari jatah ideal hari ini, untuk ${status.daysAfterToday} hari ke depan sampai hari ${status.endDayName} usahain sehari maksimal sekitar *${formatRp(status.adjustedDailyForRestOfWeek)}* yaa biar pas sampai hari ${status.allowanceDayName} 💕`;
    }
    return `Sayang, hari ini kamu udah kepakai *${formatRp(status.spentToday)}*, jadi sisa jatah buat hari ini masih ada *${formatRp(status.remainingToday)}*. Total sisa uang kamu saat ini *${remainingStr}*. Sampai hari ${status.endDayName} nanti (${status.daysRemaining} hari lagi), idealnya sehari maksimal kamu pakai sekitar *${idealDailyStr}* yaa biar aman dan hemat 💕`;
  }

  return `Sayang, hari ini uang kamu sisa *${remainingStr}* nih. Dari hari ini (${status.dayName}) sampai hari ${status.endDayName} masih ada ${status.daysRemaining} hari lagi sebelum hari ${status.allowanceDayName} dapat uang saku baru. Jadi jatah ideal yang bisa kamu pakai hari ini sekitar *${idealDailyStr}* yaa biar aman dan nggak kehabisan sampai akhir pekan 💕`;
}

/**
 * Natural conversational companion reply for balance adjustment.
 */
export function formatNaturalBalanceUpdate(
  status: DailyBudgetStatus,
  newBalance: number,
): string {
  const idealDailyStr = formatRp(status.idealDailyLimitToday);
  return `Siap sayang, sisa uang kamu udah aku perbarui jadi *${formatRp(newBalance)}* yaa 💕\n\nDari hari ini (${status.dayName}) sampai hari ${status.endDayName} masih ada ${status.daysRemaining} hari lagi sebelum hari ${status.allowanceDayName} uang saku baru masuk. Jadi idealnya sehari maksimal kamu pakai sekitar *${idealDailyStr}* yaa biar tetap aman sampai akhir pekan ✨`;
}

/**
 * Natural conversational companion reply for logged income.
 */
export function formatNaturalIncomeReply(
  status: DailyBudgetStatus,
  amount: number,
): string {
  const idealDailyStr = formatRp(status.idealDailyLimitToday);
  return `Alhamdulillah! Uang saku sebesar *${formatRp(amount)}* udah masuk dan aku catat yaa sayang 💵✨\n\nSisa uang kamu sekarang ada *${formatRp(status.remainingWeeklyBudget)}*. Sampai hari ${status.endDayName} nanti, idealnya sehari kamu bisa pakai sekitar *${idealDailyStr}* yaa biar pas dan hemat 💕`;
}

/**
 * Natural conversational companion reply for setting weekly budget.
 */
export function formatNaturalSetBudgetReply(
  status: DailyBudgetStatus,
  amount: number,
  allowanceDay?: number,
): string {
  const dayStr =
    allowanceDay !== undefined
      ? ` (dikasih tiap hari *${DAY_NAMES_ID[allowanceDay]}*)`
      : "";
  const idealDailyStr = formatRp(status.idealDailyLimitToday);
  return `Siap sayang! Uang saku mingguanmu udah aku atur sebesar *${formatRp(amount)}*${dayStr} yaa 💰✨\n\nSekarang sisa uangmu ada *${formatRp(status.remainingWeeklyBudget)}*, jadi jatah ideal per hari sekitar *${idealDailyStr}* sampai hari ${status.endDayName} nanti 💕`;
}

/**
 * Natural conversational companion reply for setting allowance day.
 */
export function formatNaturalAllowanceDayReply(
  status: DailyBudgetStatus,
  allowanceDay: number,
): string {
  const idealDailyStr = formatRp(status.idealDailyLimitToday);
  return `Oke sayang, jadwal uang saku kamu udah aku atur setiap hari *${DAY_NAMES_ID[allowanceDay]}* yaa 🗓️✨\n\nDengan sisa uang *${formatRp(status.remainingWeeklyBudget)}*, idealnya sehari kamu pakai sekitar *${idealDailyStr}* sampai hari ${status.endDayName} nanti 💕`;
}
