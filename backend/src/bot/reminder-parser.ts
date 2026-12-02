/**
 * Parser for Indonesian natural language and command-based reminders.
 */

export interface ParsedReminder {
  dueTime: number; // timestamp in ms
  dueDateStr: string; // e.g. "Senin, 19 Oktober 2026 07:00 WIB"
  message: string;
}

/**
 * Returns current date/time in Asia/Jakarta timezone parts
 */
export function getJakartaDate(now = new Date()): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
} {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
    hourCycle: "h23",
  });
  const parts = formatter.formatToParts(now);
  const get = (type: string) =>
    Number(parts.find((p) => p.type === type)?.value || 0);

  return {
    year: get("year"),
    month: get("month") - 1, // 0-indexed
    day: get("day"),
    hour: get("hour"),
    minute: get("minute"),
    second: get("second"),
  };
}

/**
 * Formats a timestamp into human-readable Indonesian WIB string
 */
export function formatWibDateTime(timestampMs: number): string {
  const d = new Date(timestampMs);
  const dateStr = new Intl.DateTimeFormat("id-ID", {
    timeZone: "Asia/Jakarta",
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(d);
  const timeStr = new Intl.DateTimeFormat("id-ID", {
    timeZone: "Asia/Jakarta",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  })
    .format(d)
    .replace(/\./g, ":");

  return `${dateStr} pukul ${timeStr} WIB`;
}

/**
 * Helper to compute due timestamp in UTC for a target time in Asia/Jakarta (WIB)
 */
function computeJakartaTime(
  hour: number,
  minute: number,
  dayModifier: string,
  timeOfDay: string,
  now: Date,
): number {
  let h = hour;
  const m = minute;

  // Convert 12h to 24h if time of day specified
  if (timeOfDay === "siang" && h < 12) h += 12;
  if (timeOfDay === "sore" && h < 12) h += 12;
  if (timeOfDay === "malam" && h < 12) h += 12;
  if (timeOfDay === "pagi" && h === 12) h = 0;

  const jakarta = getJakartaDate(now);
  let targetYear = jakarta.year;
  let targetMonth = jakarta.month;
  let targetDay = jakarta.day;

  // Check day modifier
  if (dayModifier === "besok") {
    targetDay += 1;
  } else {
    // If the time has already passed today, roll over to tomorrow
    const isPastToday =
      jakarta.hour > h || (jakarta.hour === h && jakarta.minute >= m);
    if (isPastToday) {
      targetDay += 1;
    }
  }

  // Construct target UTC timestamp by subtracting 7 hours (WIB is UTC+7)
  return Date.UTC(targetYear, targetMonth, targetDay, h - 7, m, 0);
}

function cleanMessagePrefix(msg: string): string {
  return msg
    .replace(
      /^(?:(?:ada|untuk|kalo|kalau|buat|bahwa|soal|tentang|ingetin|ingatkan)\s+)+/i,
      "",
    )
    .trim();
}

/**
 * Parses natural language reminder text.
 * Returns ParsedReminder if recognized, or null otherwise.
 */
export function parseNaturalReminder(
  text: string,
  now = new Date(),
): ParsedReminder | null {
  let clean = text.trim();

  // Strip optional greeting prefix
  clean = clean.replace(/^(?:aiko|hei aiko|halo aiko)\s*[,.]?\s*/i, "");

  // Match trigger verbs: ingatkan, ingetin, ingat kan, remind
  const triggerRegex =
    /\b(?:ingatkan|ingetin|ingat\s*kan|remind)(?:\s+(?:aku|saya|gue|gw|dong))?\b/i;
  const triggerMatch = clean.match(triggerRegex);
  if (!triggerMatch) return null;

  const triggerIdx = triggerMatch.index!;
  const triggerLen = triggerMatch[0].length;
  const before = clean.slice(0, triggerIdx).trim();
  const after = clean.slice(triggerIdx + triggerLen).trim();

  // --- CASE 1: Time expression appears BEFORE the trigger verb ---
  // e.g. "Aiko, nanti jam 00.25 ingetin aku tugas agama"
  // e.g. "10 menit lagi ingetin aku angkat jemuran"
  // e.g. "besok jam 7 pagi ingetin meeting"
  if (before) {
    // Relative: e.g. "10 menit lagi" or "2 jam"
    const relBefore = before.match(
      /^(\d+)\s*(menit|jam|hari|detik)(?:\s+lagi)?$/i,
    );
    if (relBefore) {
      const val = parseInt(relBefore[1], 10);
      const unit = relBefore[2].toLowerCase();
      let multiplierMs = 60 * 1000;
      if (unit === "detik") multiplierMs = 1000;
      if (unit === "jam") multiplierMs = 60 * 60 * 1000;
      if (unit === "hari") multiplierMs = 24 * 60 * 60 * 1000;

      const dueTime = now.getTime() + val * multiplierMs;
      const message = cleanMessagePrefix(after);
      if (!message) return null;
      return {
        dueTime,
        dueDateStr: formatWibDateTime(dueTime),
        message,
      };
    }

    // Specific: e.g. "nanti jam 00.25", "besok jam 07:00", "jam 8 malam"
    const specBefore = before.match(
      /^(besok|nanti\s+malam|nanti\s+siang|nanti\s+sore|hari\s+ini|nanti)?\s*(?:jam|pukul)?\s*(\d{1,2})(?:[:.](\d{2}))?\s*(pagi|siang|sore|malam)?$/i,
    );
    if (specBefore) {
      const dayMod = (specBefore[1] || "").toLowerCase().trim();
      const hour = parseInt(specBefore[2], 10);
      const minute = specBefore[3] ? parseInt(specBefore[3], 10) : 0;
      const tod = (specBefore[4] || "").toLowerCase();

      if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
        const dueTime = computeJakartaTime(hour, minute, dayMod, tod, now);
        const message = cleanMessagePrefix(after);
        if (!message) return null;
        return {
          dueTime,
          dueDateStr: formatWibDateTime(dueTime),
          message,
        };
      }
    }
  }

  // --- CASE 2: Time expression appears AFTER the trigger verb ---
  // 1. Pipe separator format: "10 menit | meeting" or "besok 07:00 | meeting"
  const pipeIdx = after.indexOf("|");
  if (pipeIdx > 0) {
    const timePart = after.slice(0, pipeIdx).trim();
    const msgPart = after.slice(pipeIdx + 1).trim();
    const parsed =
      parseNaturalReminder(`ingatkan ${timePart} lagi ${msgPart}`, now) ||
      parseNaturalReminder(`ingatkan ${timePart} ${msgPart}`, now);
    if (parsed) {
      parsed.message = cleanMessagePrefix(msgPart);
      return parsed;
    }
  }

  // 2. Relative duration at start: "<N> (menit|jam|hari|detik) [lagi] <pesan>"
  const relMatch = after.match(
    /^(\d+)\s*(menit|jam|hari|detik)(?:\s+lagi)?\s*(?:(?:ada|untuk|kalo|kalau|buat|bahwa|soal|tentang)\s+)?(.+)$/i,
  );
  if (relMatch) {
    const val = parseInt(relMatch[1], 10);
    const unit = relMatch[2].toLowerCase();
    const reminderMsg = cleanMessagePrefix(relMatch[3]);
    if (val <= 0 || !reminderMsg) return null;

    let multiplierMs = 60 * 1000;
    if (unit === "detik") multiplierMs = 1000;
    if (unit === "jam") multiplierMs = 60 * 60 * 1000;
    if (unit === "hari") multiplierMs = 24 * 60 * 60 * 1000;

    const dueTime = now.getTime() + val * multiplierMs;
    return {
      dueTime,
      dueDateStr: formatWibDateTime(dueTime),
      message: reminderMsg,
    };
  }

  // 3. Specific time at start: e.g. "nanti jam 00.25 tugas agama"
  const specStart = after.match(
    /^(besok|nanti\s+malam|nanti\s+siang|nanti\s+sore|hari\s+ini|nanti)?\s*(?:jam|pukul)\s*(\d{1,2})(?:[:.](\d{2}))?\s*(pagi|siang|sore|malam)?\s*(?:(?:ada|untuk|kalo|kalau|buat|bahwa|soal|tentang)\s+)?(.+)$/i,
  );
  if (specStart) {
    const dayModifier = (specStart[1] || "").toLowerCase().trim();
    const hour = parseInt(specStart[2], 10);
    const minute = specStart[3] ? parseInt(specStart[3], 10) : 0;
    const timeOfDay = (specStart[4] || "").toLowerCase();
    const reminderMsg = cleanMessagePrefix(specStart[5]);

    if (
      reminderMsg &&
      hour >= 0 &&
      hour <= 23 &&
      minute >= 0 &&
      minute <= 59
    ) {
      const dueTime = computeJakartaTime(
        hour,
        minute,
        dayModifier,
        timeOfDay,
        now,
      );
      return {
        dueTime,
        dueDateStr: formatWibDateTime(dueTime),
        message: reminderMsg,
      };
    }
  }

  // 4. Specific time at end: e.g. "tugas agama nanti jam 00.25"
  const specEnd = after.match(
    /^(.+?)\s+(?:pada\s+)?(besok|nanti\s+malam|nanti\s+siang|nanti\s+sore|hari\s+ini|nanti)?\s*(?:jam|pukul)\s*(\d{1,2})(?:[:.](\d{2}))?\s*(pagi|siang|sore|malam)?$/i,
  );
  if (specEnd) {
    const rawMsg = specEnd[1];
    const dayModifier = (specEnd[2] || "").toLowerCase().trim();
    const hour = parseInt(specEnd[3], 10);
    const minute = specEnd[4] ? parseInt(specEnd[4], 10) : 0;
    const timeOfDay = (specEnd[5] || "").toLowerCase();
    const reminderMsg = cleanMessagePrefix(rawMsg);

    if (
      reminderMsg &&
      hour >= 0 &&
      hour <= 23 &&
      minute >= 0 &&
      minute <= 59
    ) {
      const dueTime = computeJakartaTime(
        hour,
        minute,
        dayModifier,
        timeOfDay,
        now,
      );
      return {
        dueTime,
        dueDateStr: formatWibDateTime(dueTime),
        message: reminderMsg,
      };
    }
  }

  return null;
}
