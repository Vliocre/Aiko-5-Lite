import { Database } from "../db/database";
import { UserMoodEntry } from "../db/types";

export interface MoodAnalysis {
  label: string;
  score: number; // 1 to 5
  emoji: string;
  encouragement: string;
  quote: string;
}

const SCORE_EMOJIS: Record<number, string> = {
  5: "🤩✨",
  4: "😊🌸",
  3: "😌🍃",
  2: "🥺🫂",
  1: "🌧️🤍",
};

/**
 * Analyzes user text/story to determine mood category, score (1-5), empathetic validation, and motivation.
 */
export function analyzeUserMood(text: string): MoodAnalysis {
  const lower = text.toLowerCase();

  // Score 1: Sedih / Down / Berat
  if (
    /\b(?:sedih|nangis|menangis|kecewa|hancur|down|putus\s+asa|kesepian|sendirian|gagal|patah\s+hati|terpuruk|sakit\s+hati|nyesek|perih|kehilangan|trauma|hopeless|merana)\b/i.test(
      lower,
    )
  ) {
    return {
      label: "Sedih & Berat",
      score: 1,
      emoji: "🌧️🤍",
      encouragement:
        "Sini, cerita aja semuanya ke Aiko... Nggak apa-apa kok kalau hari ini rasanya berat atau kamu pengen nangis. Perasaanmu valid banget, dan kamu nggak sendirian. Pelan-pelan aja ya, Aiko selalu ada di sini buat dengerin dan nemenin kamu 🤍🫂",
      quote:
        "\"Hujan deras pun pasti akan reda, dan bunga Lotus tetap bisa mekar setelah melewati air yang keruh. Kamu jauh lebih kuat dari yang kamu kira.\" 🪷",
    };
  }

  // Score 2: Lelah / Cemas / Kesal / Stres
  if (
    /\b(?:capek|cape|lelah|letih|burnout|cemas|gelisah|overthinking|takut|khawatir|kesal|kesel|sebel|badmood|bad\s+mood|pusing|stres|stress|jenuh|bosan|muak|bingung|marah|emosi|kewalahan|berat)\b/i.test(
      lower,
    )
  ) {
    return {
      label: "Lelah & Cemas",
      score: 2,
      emoji: "🥺🫂",
      encouragement:
        "Terima kasih udah mau jujur sama perasaanmu dan berbagi ke Aiko ya. Wajar banget kok kalau kamu merasa lelah, cemas, atau kewalahan setelah berjuang seharian. Istirahat sebentar ya, tarik napas pelan-pelan, dan jangan terlalu keras sama diri sendiri 🫂🌸",
      quote:
        "\"Istirahat itu bukan berarti menyerah, tapi cara terbaik untuk menghargai dirimu yang sudah berjuang sejauh ini.\" ✨",
    };
  }

  // Score 5: Sangat Bahagia / Bersemangat
  if (
    /\b(?:bahagia|senang\s+banget|seneng\s+banget|happy\s+banget|hepi\s+banget|excited|semangat\s+banget|bersyukur\s+banget|bangga|lulus|berhasil|menang|seru\s+banget|luar\s+biasa|indah\s+banget|ketrima|diterima)\b/i.test(
      lower,
    )
  ) {
    return {
      label: "Sangat Bahagia",
      score: 5,
      emoji: "🤩✨",
      encouragement:
        "Wahh, ikut seneng dan bangga banget dengernya!! Senyum kamu hari ini pasti cerah banget~ Semoga kebahagiaan dan energi positifmu hari ini bertahan lama dan nular ke hari-hari berikutnya ya! 🤩💖🌸",
      quote:
        "\"Simpan momen bahagia ini baik-baik di hatimu sebagai pengingat betapa indahnya hasil dari setiap langkahmu.\" 🌸",
    };
  }

  // Score 4: Senang & Tenang
  if (
    /\b(?:senang|seneng|happy|hepi|baik|tenang|lega|nyaman|aman|damai|santai|produktif|lancar|ceria|enak|syukur|bersyukur|semangat|seru)\b/i.test(
      lower,
    )
  ) {
    return {
      label: "Senang & Tenang",
      score: 4,
      emoji: "😊🌸",
      encouragement:
        "Syukurlah kalau harimu berjalan baik dan perasaanmu tenang~ Senang banget bisa lihat kamu dalam suasana hati yang hangat seperti ini. Pertahankan ritme yang nyaman buat dirimu ya! 😊🌷",
      quote:
        "\"Ketenangan hati adalah kekuatan terbaik untuk menjalani hari dengan penuh makna.\" 🪷",
    };
  }

  // Score 3: Biasa / Netral
  return {
    label: "Biasa & Netral",
    score: 3,
    emoji: "😌🍃",
    encouragement:
      "Makasih udah berbagi cerita harimu sama Aiko! Hari yang tenang dan berjalan biasa aja juga bagian berharga dari perjalananmu kok. Semoga sisa harimu terasa hangat dan damai ya~ 🍃🌸",
    quote:
      "\"Tidak setiap hari harus penuh kejutan besar; hari yang tenang juga adalah anugerah yang patut disyukuri.\" 🌷",
  };
}

/**
 * Detects if a natural chat message is a venting/curhat or daily mood sharing statement.
 */
export function detectCurhatOrMoodIntent(text: string): {
  isCurhat: boolean;
  moodLabel: string;
  moodScore: number;
  note: string;
} {
  const clean = text.trim();
  if (clean.length < 8) {
    return { isCurhat: false, moodLabel: "", moodScore: 3, note: "" };
  }

  // Explicit curhat / venting / daily story triggers
  const isExplicitCurhat =
    /\b(?:mau\s+curhat|pengen\s+curhat|boleh\s+curhat|mau\s+cerita|pengen\s+cerita|dengerin\s+aku|hari\s+ini\s+aku|perasaanku\s+hari\s+ini|mood\s+aku\s+hari\s+ini|aku\s+lagi\s+(?:sedih|capek|lelah|down|stres|stress|cemas|overthinking|kesepian|senang|bahagia|kesal|badmood|bad\s+mood|galau|bingung|patah\s+hati)|rasanya\s+(?:capek|berat|sedih|lelah|nyesek|hancur)\s+banget)\b/i.test(
      clean,
    );

  if (!isExplicitCurhat) {
    return { isCurhat: false, moodLabel: "", moodScore: 3, note: "" };
  }

  const analysis = analyzeUserMood(clean);
  return {
    isCurhat: true,
    moodLabel: analysis.label,
    moodScore: analysis.score,
    note: clean,
  };
}

/**
 * Records a user's mood/diary entry in the database and returns an empathetic, motivating response.
 */
export function recordMoodAndBuildReply(
  db: Database,
  userId: string,
  rawText: string,
  mode: "mood" | "diary" | "curhat" = "mood",
): { id: number; replyText: string; analysis: MoodAnalysis } {
  const clean = rawText.trim();
  const analysis = analyzeUserMood(clean);
  const id = db.addUserMood(userId, analysis.label, analysis.score, clean);

  const headerTitle =
    mode === "curhat"
      ? "TEMAN CURHAT AIKO"
      : mode === "diary"
        ? "CATATAN JURNAL HARIAN"
        : "PELACAK MOOD HARIAN";

  const replyText = `╭─── 🌸 🪷 🌷 🪷 🌸 ───╮
  🎀 *${headerTitle}* 🎀
╰─── 🌸 💖 ✨ 💖 🌸 ───╯

${analysis.emoji} *Suasana Hati Tercatat:* ${analysis.label} (Skor: ${analysis.score}/5)
📝 *Catatanmu (ID: #${id}):*
"${clean}"

💌 *Pesan Empati Aiko:*
${analysis.encouragement}

✨ *Motivasi Hari Ini:*
${analysis.quote}

_Ketik *.moodku* atau *.rekapmood* kapan saja untuk melihat grafik mood mingguanmu ya!_`;

  return { id, replyText, analysis };
}

/**
 * Builds visual 5-block bar for mood score (1-5).
 */
function buildMoodBar(score: number): string {
  const filled = Math.max(1, Math.min(5, Math.round(score)));
  return "█".repeat(filled) + "░".repeat(5 - filled);
}

/**
 * Formats the user's 7-day mood & diary history into a comprehensive weekly report.
 */
export function formatWeeklyMoodReport(entries: UserMoodEntry[]): string {
  if (!entries.length) {
    return `╭─── 🌸 🪷 🌷 🪷 🌸 ───╮
  📖 *JURNAL & MOOD MINGGUAN* 📖
╰─── 🌸 💖 ✨ 💖 🌸 ───╯

Belum ada catatan suasana hati atau curhatan dalam 7 hari terakhir nih~ 🌸

💡 *Cara Mencatat Mood & Curhat Bersama Aiko:*
• *.curhat <ceritamu>* — Curhat & minta dukungan empati Aiko
• *.diary <cerita harimu>* — Tulis jurnal harianmu
• *.mood <perasaanmu>* — Catat mood cepat (contoh: *.mood senang hari ini lancar*)
• Atau cerita langsung di chat seperti: _"Aiko, hari ini aku capek banget..."_`;
  }

  const total = entries.length;
  const sumScore = entries.reduce((acc, item) => acc + item.moodScore, 0);
  const avgScore = sumScore / total;
  const avgFormatted = avgScore.toFixed(1);
  const bar = buildMoodBar(avgScore);

  // Dominant mood label
  const counts: Record<string, number> = {};
  for (const e of entries) {
    counts[e.moodLabel] = (counts[e.moodLabel] || 0) + 1;
  }
  const dominantMood =
    Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0] || "Biasa & Netral";

  // Trend analysis (compare newest half vs older half if >= 2 entries)
  let trendText = "Stabil ✨";
  if (entries.length >= 2) {
    const mid = Math.ceil(entries.length / 2);
    const recentSlice = entries.slice(0, mid);
    const olderSlice = entries.slice(mid);
    const recentAvg =
      recentSlice.reduce((a, b) => a + b.moodScore, 0) / recentSlice.length;
    const olderAvg =
      olderSlice.reduce((a, b) => a + b.moodScore, 0) / olderSlice.length;

    if (recentAvg - olderAvg >= 0.4) {
      trendText = "Membaik & Lebih Positif 📈🌸";
    } else if (olderAvg - recentAvg >= 0.4) {
      trendText = "Sedang Menurun (Butuh Istirahat & Pelukan) 🫂🌷";
    }
  }

  // Overall weekly motivation based on average
  let weeklyAdvice = "";
  if (avgScore >= 4.0) {
    weeklyAdvice =
      "Minggu ini kamu dipenuhi energi yang hangat dan positif! Terus pertahankan hal-hal yang bikin hatimu bahagia ya, Aiko ikut bangga sama kamu! 🌟💖";
  } else if (avgScore >= 3.0) {
    weeklyAdvice =
      "Minggu yang cukup seimbang! Ada momen naik-turun, tapi kamu berhasil menjalaninya dengan baik. Jangan lupa luangkan waktu buat hal yang kamu sukai ya~ 🌷✨";
  } else {
    weeklyAdvice =
      "Sepertinya 7 hari terakhir ini terasa cukup menguras energi dan perasaanmu ya... Terima kasih sudah bertahan sejauh ini. Jangan memaksakan diri, istirahat yang cukup, dan ingat kalau Aiko selalu siap jadi tempat aman buat kamu bersandar kapan pun kamu butuh 🫂🤍🪷";
  }

  const recentLines = entries.slice(0, 7).map((e) => {
    const emoji = SCORE_EMOJIS[e.moodScore] || "🌸";
    const snippet =
      e.note.length > 65 ? e.note.slice(0, 62).trim() + "..." : e.note;
    const dateStr = e.createdAt ? e.createdAt.slice(0, 16) : "Baru saja";
    return `├ ${emoji} *[ID: #${e.id}] ${e.moodLabel}* (${e.moodScore}/5) — _${dateStr}_\n│  "${snippet}"`;
  });

  return `╭─── 🌸 🪷 🌷 🪷 🌸 ───╮
  📖 *REKAP MOOD & JURNAL 7 HARI* 📖
╰─── 🌸 💖 ✨ 💖 🌸 ───╯

📊 *Ringkasan Emosi Mingguanmu*
├ 📝 Total Catatan: *${total} jurnal*
├ ⭐ Rata-rata Mood: *${avgFormatted} / 5.0* [${bar}]
├ 🎭 Mood Dominan: *${dominantMood}*
╰ 📈 Tren Minggu Ini: *${trendText}*

🕰️ *Riwayat Catatan Terakhir:*
${recentLines.join("\n")}

💌 *Pesan Aiko untuk Minggu Ini:*
${weeklyAdvice}

_Ketik *.hapusmood <ID>* jika ingin menghapus catatan tertentu._`;
}

/**
 * Formats recent mood & diary entries for injection into the AI system prompt.
 */
export function formatMoodDiaryForPrompt(
  entries: UserMoodEntry[],
  isCurhatContext = false,
): string {
  if (!entries.length && !isCurhatContext) return "";

  let block = "\n\n=== KONTEKS SUASANA HATI & JURNAL CURHAT PENGGUNA (AIKO 3.3 LOTUS) ===";

  if (entries.length > 0) {
    const recent = entries
      .slice(0, 5)
      .map((e) => `- [${e.moodLabel} (${e.moodScore}/5)]: "${e.note}"`)
      .join("\n");
    block += `\nCatatan suasana hati & cerita pengguna belakangan ini:\n${recent}`;
  }

  if (isCurhatContext) {
    block += `\n[MODE TEMAN CURHAT AKTIF]: Pengguna sedang mencurahkan perasaan atau bercerita tentang harinya. Posisikan dirimu sebagai tempat aman yang penuh empati, hangat, peka, memvalidasi perasaannya tanpa menghakimi atau menggurui, serta berikan semangat/motivasi yang tulus. Boleh menjawab 2–4 kalimat yang hangat dan menenangkan.`;
  } else {
    block += `\nGunakan konteks suasana hati pengguna di atas secara halus agar responsmu lebih berempati dan perhatian bila relevan.`;
  }

  return block;
}

