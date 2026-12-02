import { Database } from "../db/database";
import { HomeworkRecord } from "../db/types";

// Common school subjects in Indonesian
const SUBJECTS = [
  "Matematika", "MTK", "Fisika", "Kimia", "Biologi", "IPA", "IPS",
  "Bahasa Indonesia", "B. Indonesia", "Bahasa Inggris", "B. Inggris", "English",
  "Sejarah", "Geografi", "Sosiologi", "Ekonomi", "Akuntansi",
  "Agama", "PAI", "PKN", "PPKN", "Seni Budaya", "PJOK", "Penjas",
  "TIK", "Informatika", "Komputer",
];

export function extractSubject(text: string): { subject: string; cleanText: string } {
  for (const sub of SUBJECTS) {
    const pattern = new RegExp(`\\b${sub.replace(".", "\\.")}\\b`, "i");
    if (pattern.test(text)) {
      const clean = text.replace(pattern, "").replace(/\s+/g, " ").trim();
      return { subject: sub.toUpperCase() === "MTK" ? "Matematika" : sub, cleanText: clean };
    }
  }
  return { subject: "Umum", cleanText: text };
}

export function detectHomeworkIntent(text: string): {
  title: string;
  subject: string;
  deadlineStr: string;
} | null {
  if (!text) return null;
  const t = text.trim();

  // 1. Must mention PR or tugas or pekerjaan rumah
  const prMatch = /\b(?:pr|tugas(?:\s+sekolah|\s+kuliah)?|pekerjaan\s+rumah)\b/i.test(t);
  if (!prMatch) return null;

  // 2. Questions are never intents to add homework:
  // - If it ends with or contains '?'
  // - Or has question/interrogative words
  // - Or is asking about Aiko's/someone's tasks ("kamu ... tugas", "dia ada tugas")
  if (t.includes("?")) return null;
  if (/\b(?:apakah|gimana|kapan|kenapa|mengapa|siapa|apa\s+ada)\b/i.test(t)) {
    return null;
  }
  if (/\b(?:kamu|lu|elo|kalian|dia)\s+(?:lagi\s+|ada\s+|gak\s+ada\s+|punya\s+|ngerjain\s+)?(?:tugas|pr)\b/i.test(t)) {
    return null;
  }

  // 3. Negations, refusals, corrections:
  // "aku gak nyuruh kamu untuk nyimpen tugas", "gak ada tugas", "jangan catat tugas", "bukan tugas"
  if (/\b(?:gak|nggak|ngga|tidak|bukan|jangan|belum)\s+(?:nyuruh|suruh|minta|perlu|usah|ada|catat|nyatet|simpen|nyimpen|inget|tulis|tambah)\b/i.test(t)) {
    return null;
  }
  if (/\b(?:gak|nggak|ngga|tidak|bukan|belum)\s+ada\s+(?:tugas|pr|pekerjaan\s+rumah)\b/i.test(t)) {
    return null;
  }
  if (/\bbukan\s+(?:tugas|pr)\b/i.test(t)) {
    return null;
  }
  if (/\baku\s+(?:gak|nggak|ngga|tidak)\s+(?:nyuruh|suruh|minta)\b/i.test(t)) {
    return null;
  }

  // 4. Exclude queries like "ada PR gak", "lihat PR", "cek tugas", "list tugas", "daftar tugas"
  if (/\b(?:ada\s+(?:pr|tugas)\s+(?:gak|nggak|ngga|kah)|lihat\s+(?:pr|tugas)|cek\s+(?:pr|tugas)|list\s+tugas|daftar\s+tugas|tugas\s+apa|pr\s+apa)\b/i.test(t)) {
    return null;
  }

  // 5. Exclude completions: "udah selesai PR", "tugasnya kelar"
  if (/\b(?:selesai|kelar|beres|abis|sudah|udah)\b/i.test(t)) {
    return null;
  }

  // 6. Exclude casual venting / studying / working on tasks:
  // "capek banyak tugas", "tugasnya numpuk", "lagi ngerjain tugas", "tugas kantor"
  if (/\b(?:banyak|numpuk|pusing|capek)\s+(?:pr|tugas)\b/i.test(t)) {
    return null;
  }
  if (/\b(?:pr|tugas)(?:nya)?\s+(?:banyak|numpuk|susah|ribet)\b/i.test(t)) {
    return null;
  }
  if (/\b(?:lagi|sedang|mau|otw)\s+(?:ngerjain|bikin|kerjaan)\s+(?:pr|tugas)\b/i.test(t)) {
    return null;
  }
  if (/\b(?:tugas\s+kantor|tugas\s+dinas|tugas\s+negara)\b/i.test(t)) {
    return null;
  }

  // 7. POSITIVE INTENT VERIFICATION:
  // Must match at least one adding pattern:
  // Pattern A: Action verb (catat, ingat, tulis, simpan, tambah)
  const isActionVerb = /\b(?:catat(?:in)?|ingat(?:in)?|tulis(?:in)?|simpen|simpan|tambah(?:in|kan)?|masuk(?:in|kan)?)\b/i.test(t);
  // Pattern B: Announcement of having/getting homework (ada pr, dapet tugas, dikasih tugas, dsb.)
  const isAnnouncement = /\b(?:ada|dapet|dapat|dikasih|ngasih)\s+(?:pr|tugas|pekerjaan\s+rumah)\b/i.test(t);
  // Pattern C: Starts with PR/Tugas (e.g. "PR MTK hal 45", "tugas fisika bab 2")
  const isDirectPrefix = /^(?:aiko[,\s]+)?(?:besok\s+|lusa\s+)?(?:pr|tugas)\b/i.test(t);

  if (!isActionVerb && !isAnnouncement && !isDirectPrefix) {
    return null;
  }

  // Extract deadline if present (e.g. deadline besok jam 10, dikumpul jumat, kumpul lusa, besok ada PR)
  let deadlineStr = "";
  let withoutDeadline = t;
  const deadlineMatch = t.match(
    /(?:deadline|dikumpul(?:kan)?|kumpul|paling\s+lambat|sebelum|buat\s+besok|buat\s+lusa)\s+([^,.\n]+)/i,
  );
  if (deadlineMatch) {
    deadlineStr = deadlineMatch[1].trim();
    withoutDeadline = t.replace(deadlineMatch[0], "").trim();
  } else {
    const simpleTimeMatch = t.match(/\b(besok(?:\s+pagi|\s+siang|\s+sore|\s+malam)?|lusa|minggu\s+depan|senin|selasa|rabu|kamis|jumat|sabtu|minggu)\b/i);
    if (simpleTimeMatch) {
      deadlineStr = simpleTimeMatch[1].trim();
      withoutDeadline = t.replace(simpleTimeMatch[0], "").trim();
    }
  }

  // Clean filler prefixes like "Aiko, ada PR...", "catatin PR...", "ingetin tugas..."
  let content = withoutDeadline
    .replace(/^(?:aiko[,\s]+)?(?:tolong\s+)?(?:tadi\s+)?(?:ada\s+|dikasih\s+|dapet\s+|catat(?:in)?\s+|ingat(?:in)?\s+|tulis(?:in)?\s+|simpen\s+|simpan\s+)?(?:pr|tugas|pekerjaan\s+rumah)\s*/i, "")
    .replace(/^[:\-–—]\s*/, "")
    .trim();

  const { subject, cleanText } = extractSubject(content);
  let title = cleanText
    .replace(/\b(?:halaman|hal)\b/i, "Hal.")
    .replace(/\s+/g, " ")
    .trim();

  if (!title) {
    title = `Tugas ${subject}`;
  }

  return {
    title,
    subject,
    deadlineStr,
  };
}

export function detectHomeworkCompletionIntent(
  text: string,
  pendingTasks: HomeworkRecord[],
): HomeworkRecord | null {
  if (!pendingTasks || pendingTasks.length === 0) return null;
  const t = text.toLowerCase();

  // Questions are not completions
  if (t.includes("?")) return null;

  // Must have completion keywords
  const hasCompleted = /\b(?:udah\s+selesai|selesai|kelar|beres|udah\s+dikerjain|sudah\s+selesai)\b/i.test(t);
  if (!hasCompleted) return null;

  const { subject: detectedSub } = extractSubject(t);

  // Match against subject or words in title
  for (const task of pendingTasks) {
    const sub = task.subject.toLowerCase();
    const titleWords = task.title.toLowerCase().split(/\s+/).filter((w) => w.length > 2);

    if (sub !== "umum" && (t.includes(sub) || (detectedSub !== "Umum" && detectedSub.toLowerCase() === sub))) {
      return task;
    }

    const matchesWord = titleWords.some((w) => t.includes(w));
    if (matchesWord && /\b(?:pr|tugas)\b/i.test(t)) {
      return task;
    }
  }

  // If user says "PR aku udah selesai semua" or "tugasnya udah beres" and there's exactly 1 task
  if (pendingTasks.length === 1 && /\b(?:pr|tugas)\b/i.test(t)) {
    return pendingTasks[0];
  }

  return null;
}

export function formatHomeworkListForWhatsApp(tasks: HomeworkRecord[]): string {
  if (!tasks || tasks.length === 0) {
    return "📝 *Daftar Tugas & PR Sekolah*\n\nBelum ada PR atau tugas yang tersimpan nih. Santai dulu atau mau catat PR baru? ✨";
  }

  const pending = tasks.filter((t) => t.status === "pending");
  const completed = tasks.filter((t) => t.status === "completed").slice(0, 5);

  let out = "📝 *Daftar Tugas & PR Sekolah*\n";

  if (pending.length > 0) {
    out += "\n⏳ *Belum Selesai:*\n";
    pending.forEach((t) => {
      const dl = t.deadlineStr ? ` ⏰ _(${t.deadlineStr})_` : "";
      out += `• [ID #${t.id}] *[${t.subject}]* ${t.title}${dl}\n`;
    });
  } else {
    out += "\n✨ Semua tugas sudah selesai! Hebat banget kamu 🎉\n";
  }

  if (completed.length > 0) {
    out += "\n✅ *Baru Selesai:*\n";
    completed.forEach((t) => {
      out += `• ~[${t.subject}] ${t.title}~\n`;
    });
  }

  out += "\n💡 _Ketik '.tugas selesai <ID>' untuk mencentang tugas selesai_";
  return out;
}

export function formatHomeworkForPrompt(tasks: HomeworkRecord[]): string {
  const pending = tasks.filter((t) => t.status === "pending").slice(0, 5);
  if (pending.length === 0) return "";

  const items = pending.map(
    (t) => `- [${t.subject}] "${t.title}" (ID #${t.id}${t.deadlineStr ? `, deadline: ${t.deadlineStr}` : ""})`,
  );

  return `\n\n=== DAFTAR TUGAS & PR SEKOLAH AKTIF PENGGUNA ===
${items.join("\n")}
Pahami bahwa pengguna punya tugas-tugas di atas. Jika relevan, berikan semangat yang wajar dan natural tanpa terdengar seperti guru atau orang tua.`;
}

