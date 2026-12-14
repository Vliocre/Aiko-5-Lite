import { Database } from "../db/database";
import { getSchedule, GroupSchedule, validateSchedule } from "./group-schedule";
import { features } from "../ai/emotions";
import { getActiveWhatsAppModel, getModelDefinition } from "../models";

export const AIKO_VERSION = "5.0.1 Sakura";

export function maxWarnings(db: Database, groupId: string): number {
  const limit = db.getSetting<number>("max-warn:" + groupId, 3);
  return Number.isInteger(limit) && limit >= 1 && limit <= 100 ? limit : 3;
}

export function updateScheduleTime(
  db: Database, groupId: string, action: "open" | "close", value: string,
): GroupSchedule {
  const schedule = getSchedule(db, groupId);
  const enabled = action === "open" ? "openEnabled" : "enabled";
  const time = action === "open" ? "openTime" : "closeTime";
  if (value.toLowerCase() === "off") schedule[enabled] = false;
  else {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value))
      throw new Error("Pakai format HH:mm, misalnya 22:00 atau 07:00. Ketik off untuk menonaktifkan.");
    schedule[enabled] = true;
    schedule[time] = value;
  }
  validateSchedule(schedule);
  db.setSetting("schedule:" + groupId, schedule);
  return schedule;
}

/**
 * Formats uptime / runtime in seconds to human readable Indonesian duration.
 * e.g. "45 detik", "3 jam 20 menit", "2 hari 5 jam 10 menit".
 */
export function formatRuntime(totalSeconds: number = process.uptime()): string {
  const sec = Math.max(0, Math.floor(totalSeconds));
  const days = Math.floor(sec / 86400);
  const hours = Math.floor((sec % 86400) / 3600);
  const minutes = Math.floor((sec % 3600) / 60);
  const seconds = sec % 60;

  const parts: string[] = [];
  if (days > 0) parts.push(`${days} hari`);
  if (hours > 0) parts.push(`${hours} jam`);
  if (minutes > 0) parts.push(`${minutes} menit`);
  if (parts.length === 0 || (days === 0 && hours === 0 && minutes < 5)) {
    parts.push(`${seconds} detik`);
  }
  return parts.join(" ");
}

const menuTopics = [
  {
    key: "stiker", label: "Stiker, TikTok & Instagram",
    guide: [
      "*Unduh TikTok, Instagram & HD Status*\nTambahan: `.igm <link>` untuk MP3 IG, `.mp3` balas video untuk MP3, `.yt` / `.ytm` untuk video / MP3 YouTube, `.pin` untuk gambar/video Pinterest, `.fb` / `.fbm` untuk video / MP3 Facebook, dan `.rvo` balas pesan sekali lihat yang masih tersedia.\nKirim `.sw <link tiktok/ig>` untuk langsung unduh dan siapkan video menjadi HD siap Status WA sesuai resolusi & FPS sumber (gabungan `.tt`/`.ig` + `.hd status` dalam satu perintah).\nKirim `.tt <link video>` untuk unduh MP4 TikTok siap putar di WhatsApp.\nBalas video atau dokumen MP4 dengan `.hd` untuk versi dokumen, atau `.hd status` untuk video HD Status sesuai kualitas sumber.\nKirim `.ttm <link tiktok>` untuk mengubah video TikTok menjadi audio MP3 (Aiko 5 Sakura).\nKirim `.ig <link instagram>` untuk unduh foto, reel, atau video Instagram (Aiko 5 Sakura).\nKirim `.report <deskripsi masalah>` untuk melaporkan masalah Aiko.\nKirim `.report` jika hasil `.sw` / `.hd status` masih burik agar link dan detail videonya langsung diteruskan ke owner.\nKirim `.cancel` (atau `.batal`) kapan saja untuk membatalkan proses unduh atau konversi yang sedang berjalan.",
      "Balas foto, GIF, atau satu album dengan `.s`. Tiap foto jadi satu stiker. Untuk stiker bergerak, kirim/balas GIF (otomatis dipotong maks. 15 detik) atau video berdurasi maksimal 15 detik.",
      "*Stiker Audio (Bersuara)*\nKirim/balas video dengan `.sa` (default 15 detik 15-24fps 512x512 <1 MB + suaranya; pakai `.sa max` untuk 24-30fps ~3 detik, atau atur durasi hingga 30 detik misal `.sa 10` / `.sa 25` / `.sa 5-20`), balas VN/audio dengan `.sa` dulu lalu balas foto/stiker dengan `.sa`.",
      "*Stiker ke Gambar PNG*\nBalas stiker dengan `.toimg` untuk mengubah stiker menjadi gambar PNG.",
      "*Ubah Rasio 1:1*\nKirim/balas foto atau video (maks. 60 detik) dengan `.rr` untuk crop tengah 1:1, atau pakai `.rr blur`, `.rr fit`, `.rr putih`, `.rr stretch`.",
      "*Watermark Stiker*\nBalas stiker/foto/video dengan `.wm kira` untuk mengubah nama stiker menjadi `kira` (atau `.wm Nama Pack | Author`).",
      "*Tulis di stikernya*\nBalas foto atau stiker dengan `.caption DAUD`. Untuk tulisan di atas dan bawah, pakai `.caption PAGI | SORE`.",
      "`.sticker` dan `.stiker` juga bisa dipakai untuk `.s`.",
    ],
  },
  {
    key: "cerita", label: "Obrolan, jurnal & mood",
    guide: [
      "*Ngobrol*\n`.curhat hari ini aku capek` untuk cerita. Penasaran sama hariku? Kirim `.curhataiko`.",
      "*Jurnalmu*\n`.diary tadi aku ketemu teman lama` untuk menyimpan cerita hari ini.\n`.mood senang` untuk mencatat perasaanmu.\n`.moodku` atau `.rekapmood` untuk melihat tujuh hari terakhir.\n`.hapusmood 3` untuk menghapus catatan nomor 3.",
      "Mau cari info? Coba kirim “cari mod Minecraft”. Di grup, sebut namaku atau balas pesanku dulu.",
    ],
  },
  {
    key: "memori", label: "Ingatan & hubungan",
    guide: [
      "*Yang kamu ingin aku ingat*\n`.ingat aku suka teh tawar` untuk menyimpan satu fakta.\n`.memori` atau `.ingatan` untuk melihat daftar ingatan.\n`.lupa 2` untuk menghapus ingatan nomor 2.",
      "*Tentang kita*\n`.statusrelasi` untuk melihat kedekatan kita sekarang.\n`.rekapmingguan` untuk membaca rekap minggu ini.",
    ],
  },
  {
    key: "harian", label: "PR, uang & pengingat",
    guide: [
      "*Catatan harian & Mode Tugas*\n`.mode tugas` untuk masuk mode pengerjaan soal (penalaran mendalam + cari referensi web/Google otomatis); `.mode normal` / `.mode off` untuk keluar.\n`.pr` atau `.tugas` untuk melihat daftar PR.\n`.uang` atau `.budget` untuk mengecek uang saku.\n`.koreksi boba | 15rb` untuk meralat harga jajan.\n`.wishlist` atau `.keinginan` untuk melihat daftar keinginan.",
      "*Pasang pengingat*\n`.remind 10 menit | angkat jemuran`\n`.reminders` untuk melihat pengingat aktif.\n`.batalremind 2` untuk membatalkan pengingat nomor 2.",
    ],
  },
  {
    key: "grup", label: "Jadwal & moderasi",
    guide: [
      "*Perintah admin*\n`.del` (balas pesan) untuk menghapus pesan di grup (atau pesan Aiko di chat pribadi).\n`.buka` atau `.tutup` untuk mengubah siapa yang bisa mengirim pesan.\n`.setbuka 07:00` dan `.settutup 22:00` untuk mengatur jadwal. Ganti jam dengan `off` untuk mematikan jadwal itu.",
      "*Anggota, tautan & anti-toxic*\n`.warn @anggota` untuk memberi peringatan (-15 poin EXP).\n`.cekwarn` (reply/@anggota) untuk mengecek jumlah peringatan.\n`.delwarn` (hapus semua) atau `.delwarn 1` (hapus 1) untuk mengurangi peringatan member.\n`.setwarn 3` untuk menetapkan batas tiga peringatan.\nSambutan masuk & keluar grup aktif otomatis; ubah teksnya dengan `.setwelcome Halo, selamat datang!`.\n`.antilink on` dan `.antilink off` untuk mengatur filter tautan.\n`.setantilink warn` untuk memilih tindakan. Pilihannya `warn`, `delete`, atau `kick`.\n`.allowlink @anggota` untuk mengizinkan satu tautan.\n`.antitoxic on` dan `.antitoxic off` untuk filter bahasa kasar (Aiko 5 Sakura, default hapus + warn).\n`.setantitoxic warn` untuk memilih tindakan (`warn`, `delete`, atau `kick`).\n`.addtoxic <kata>`, `.deltoxic <kata>`, dan `.toxiclist` untuk melihat seluruh kata bawaan dan tambahan tanpa sensor.",
      "*Rank, Streak, Kuota, MOTW/MOTM & Dana Kaget*\n`.me` (member & admin) untuk cek profil, rank, streak harian, sisa kuota harian/MOTW, dan jumlah warn.\n`.rank` (`week` / `month` / `all`) untuk melihat klasemen grup (khusus member non-admin).\n`.daget` (member & admin) untuk klaim link Dana Kaget ke DM.\nKuota harian (reset 00:00 WIB): Chat AI Admin 5x/hari, Member 1x/hari; Stiker/Stiker Audio/ToImg/Rasio 1:1/WM/Caption/TikTok/IG mulai 0x (Rakyat Jelata) dan +2x per kenaikan rank (Prajurit 2x, Ksatria 4x, Bangsawan 6x, Kaisar 8x); pemenang MOTW dapat bonus 5x berlaku 7 hari.\n`.setdagetsticker` (balas stiker/foto, khusus admin) untuk mengganti stiker balasan `.daget`.\n`.rankmode on/off`, `.quotamode on/off`, `.setranks`, `.announceweek`, `.announcemonth`, dan `.resetrank` untuk pengaturan admin.",
    ],
  },
];

function groupMenuStatus(db: Database, groupId: string): string {
  const schedule = getSchedule(db, groupId);
  const timezone = {
    "Asia/Jakarta": "WIB", "Asia/Makassar": "WITA", "Asia/Jayapura": "WIT",
  }[schedule.timezone] || schedule.timezone;
  const open = schedule.openEnabled ? `${schedule.openTime} ${timezone}` : "nonaktif";
  const close = schedule.enabled ? `${schedule.closeTime} ${timezone}` : "nonaktif";
  const antiLink = db.getSetting<boolean>("antilink:" + groupId, false);
  const linkStatus = antiLink ? `aktif (${db.getSetting("antilink-mode:" + groupId, "warn")})` : "nonaktif";
  const antiToxic = db.getSetting<boolean>("antitoxic:" + groupId, false);
  const toxicStatus = antiToxic
    ? `aktif (${db.getSetting("antitoxic-mode:" + groupId, "warn")})`
    : "nonaktif";
  const moderation = features(db).moderation && db.getGroupSettings(groupId).moderationEnabled;

  return [
    "*Grup ini*",
    `Buka: ${open} · Tutup: ${close}`,
    `Batas warn: ${maxWarnings(db, groupId)} · Sambutan: aktif (otomatis)`,
    `Anti-link: ${linkStatus} · Anti-toxic: ${toxicStatus}`,
    `Chat AI: ${db.getGroupSettings(groupId).aiChatEnabled ? "aktif" : "nonaktif"} (.aichat on/off)`,
    ...(moderation ? [] : ["_Moderasi sedang nonaktif._"]),
  ].join("\n");
}

export function aikoMenuTopic(db: Database, key: string, groupId?: string): string {
  const topic = menuTopics.find(item => item.key === (key.toLowerCase() === "tool" ? "stiker" : key.toLowerCase()));
  const back = "Kirim `.aiko` untuk kembali ke menu.";
  if (!topic) return `Topik itu belum ada. ${back}`;
  const sections = [`*${topic.label}*`];
  if (topic.key === "grup") {
    if (!groupId) return `Menu admin tersedia di dalam grup. ${back}`;
    sections.push(groupMenuStatus(db, groupId));
  }
  return [...sections, ...topic.guide, back].join("\n\n");
}

function resolveMenuVersionLabel(db?: Database): string {
  if (!db) return AIKO_VERSION;
  const activeModelId = getActiveWhatsAppModel(db);
  const activeDef = getModelDefinition(activeModelId);
  if (!activeDef || activeModelId === "aiko-5-sakura") return AIKO_VERSION;
  return `${activeDef.version} ${activeDef.codename}`;
}

const releases = [{
  title: "Roleplay 1.0",
  date: "24 November 2026",
  notes: [
    "Kirim `.rp <premis>` di chat pribadi untuk memulai adegan. Balas seperti chat biasa untuk melanjutkan.",
    "Gunakan `.rp off` untuk kembali ke obrolan biasa atau kirim premis baru untuk mengganti cerita.",
  ],
}];

export function updateHistory(): string {
  return ["*Catatan rilis Aiko*", ...releases.map(r =>
    [`*${r.date} · ${r.title}*`, ...r.notes].join("\n")
  )].join("\n\n");
}

export function aikoMenu(db: Database, groupId?: string, delayMs?: number, runtimeSeconds?: number): string {
  const botName = process.env.BOT_NAME || "Aiko";
  const versionLabel = resolveMenuVersionLabel(db);
  const mood = db.getMoodState();
  const expression = { happy: "senang", neutral: "santai", blush: "malu", pout: "merajuk", angry: "kesal" }[mood.expression];
  const topics = menuTopics.filter(topic => groupId ? ["stiker", "grup"].includes(topic.key) : topic.key !== "grup");
  const index = topics.map(topic => `\`.aiko ${groupId && topic.key === "stiker" ? "tool" : topic.key}\` · ${topic.label}`).join("\n");
  const model = getModelDefinition(getActiveWhatsAppModel(db));
  const status = [
    `*Kabar ${botName}*`,
    `Mood: ${mood.mood} (${expression}) · Energi ${mood.energy}%`,
    `Kedekatan ${mood.affection}%`,
    `Runtime: ${formatRuntime(runtimeSeconds)} · Respon: ${delayMs === undefined ? "belum diukur" : `${delayMs} ms`}`,
    "`.ping` atau `.speed` untuk cek respons. `.about` untuk profil.",
  ].join("\n");

  return [
    ...(!groupId ? [`*Update terbaru · ${releases[0].title}*\nMulai cerita di chat pribadi dengan \`.rp <premis>\`. Lihat catatan rilis di \`.upd\`.`] : []),
    groupId
      ? `*Menu ${model ? model.name + " " + model.codename : botName}*\nKirim salah satu perintah di bawah ini.`
      : `*Menu ${botName}* · v.${versionLabel}\nKirim salah satu perintah di bawah ini.`,
    index,
    status,
    groupId ? groupMenuStatus(db, groupId) : "Menu admin tersedia di dalam grup.",
  ].join("\n\n");
}

export function aikoAllCommands(db?: Database): string {
  const botName = process.env.BOT_NAME || "Aiko";
  const versionLabel = resolveMenuVersionLabel(db);
  return [
    `*Semua Perintah ${botName}* · v.${versionLabel}`,
    [
      "*Media, Stiker & Unduhan*",
      "`.s` (`.sticker`, `.stiker`) — Foto/GIF/album/video jadi stiker",
      "`.sa` (`.stickeraudio`, `.stikeraudio`, `.audiosticker`) — Stiker bersuara",
      "`.toimg` (`.toimage`, `.topng`) — Stiker jadi gambar PNG",
      "`.rr` (`.ratio`, `.square`, `.1:1`) — Ubah rasio foto/video ke 1:1",
      "`.wm` (`.watermark`, `.take`, `.swm`) — Ubah nama pack & author stiker",
      "`.caption` (`.smeme`, `.scaption`, `.stickercaption`) — Tulis teks di stiker/foto",
      "`.tt` (`.tiktok`) — Unduh video TikTok MP4",
      "`.ttm` — Unduh audio MP3 TikTok",
      "`.igm <link IG>` / `.mp3` (balas video) - Ubah video menjadi MP3",
      "`.yt <link>` / `.ytm <link>` - Video / MP3 YouTube",
      "`.pin <link>` - Gambar atau video Pinterest",
      "`.fb <link>` / `.fbm <link>` - Video / MP3 Facebook",
      "`.rvo` (balas pesan sekali lihat) - Kirim ulang media yang masih tersedia",
      "`.ig` — Unduh foto, reel, atau video Instagram",
      "`.sw <link>` — Gabungan `.tt`/`.ig` + `.hd status` (unduh & langsung optimalkan jadi video HD siap Status WA)",
      "`.hd` — Ubah video jadi dokumen MP4 / `.hd status` untuk optimasi HD Status",
      "`.report <deskripsi masalah>` untuk melaporkan masalah Aiko ke owner. Bisa juga membalas hasil `.sw` atau `.hd status`. Pelapor dikabari lewat chat pribadi saat laporan selesai.",
      "`.cancel` (`.batal`) — Batalkan proses unduh/konversi yang sedang berjalan (`.cancel all` khusus owner)",
    ].join("\n"),
    [
      "*AI & Roleplay*",
      "`.mode tugas` (`.mode normal`, `.mode off`, `.mode tugas reset`) — Mode pengerjaan tugas dengan penalaran mendalam + pencarian web/Google",
      "`.curhat`, `.curhataiko`, `.cerita` — Ngobrol / curhat dengan Aiko",
      "`.rp` — Mode roleplay di chat pribadi",
    ].join("\n"),
    [
      "*Jurnal, Mood, Memori & Relasi*",
      "`.diary`, `.jurnal`, `.hapusdiary`, `.hapusjurnal`",
      "`.mood`, `.catatmood`, `.moodku`, `.rekapmood`, `.moodtrack`, `.hapusmood`",
      "`.ingat`, `.memori`, `.ingatan`, `.lupa`, `.lupasemua`",
      "`.statusrelasi`, `.relasi`, `.tahaprelasi`, `.rekapmingguan`, `.rekaprelasi`",
    ].join("\n"),
    [
      "*Catatan Harian, Keuangan & Pengingat*",
      "`.pr`, `.tugas`, `.koreksi`, `.ralat`",
      "`.uang`, `.budget`, `.wishlist`, `.keinginan`, `.todolist`",
      "`.remind`, `.ingatkan`, `.reminders`, `.daftarpengingat`, `.batalremind`, `.cancelremind`",
    ].join("\n"),
    [
      "*Grup: Member, Rank & Kuota*",
      "`.me` — Profil, rank, streak, sisa kuota & warn",
      "`.rank` — Klasemen grup (`week` / `month` / `all`)",
      "`.global` — Top 10 total poin seluruh grup, termasuk admin dan owner",
      "`.daget` — Klaim link Dana Kaget ke DM",
    ].join("\n"),
    [
      "*Grup: Moderasi & Admin*",
      "`.del` (`.delete`, `.hapus`) — Hapus pesan",
      "`.buka`, `.tutup`, `.setbuka`, `.settutup` — Buka/tutup & jadwal grup",
      "`.warn`, `.cekwarn`, `.delwarn`, `.hapuswarn`, `.setwarn` — Peringatan member",
      "`.welcome`, `.setwelcome` — Pesan sambutan member baru",
      "`.antilink`, `.setantilink`, `.allowlink` (`.izinkanlink`, `.passlink`), `.revokelink` (`.batallink`)",
      "`.antitoxic`, `.setantitoxic`, `.addtoxic`, `.deltoxic`, `.toxiclist` (`.listtoxic`)",
      "`.aichat` — Aktif/nonaktifkan AI chat di grup",
      "`.rankmode`, `.quotamode`, `.setranks`, `.announceweek`, `.announcemonth`, `.resetrank`, `.setdagetsticker`",
    ].join("\n"),
    [
      "*Sistem, Info & Owner*",
      "`.aiko`, `.menu`, `.help`, `.allcom` (`.allcmd`)",
      "`.ping`, `.speed`, `.delay`, `.runtime`, `.uptime`, `.about`, `.tentang`, `.info`, `.upd`",
      "`.owneronly`, `.lockdown`, `.maintenancedl` (`.mtndl`), `.reports` (Khusus Owner)",
    ].join("\n"),
    "Kirim `.aiko <topik>` (`stiker`, `cerita`, `memori`, `harian`, `grup`) untuk panduan detail.",
  ].join("\n\n");
}

export function aikoAbout(runtimeSeconds?: number, db?: Database): string {
  const botName = process.env.BOT_NAME || "Aiko";
  const versionLabel = resolveMenuVersionLabel(db);
  return `🌸 *Tentang ${botName.toUpperCase()} ${versionLabel.toUpperCase()} (LOTUS ENGINE)* 🌸
   _The Next Generation AI Life Companion_

⏳ *Runtime Sistem:* Aktif selama *${formatRuntime(runtimeSeconds)}*

🌸 *Apa itu ${botName} ${versionLabel}?*
*${botName}* adalah asisten kecerdasan buatan (AI) generasi baru yang dirancang cerdas, ekspresif, dan natural untuk menemani obrolan harian, memahami foto, mengelola grup dan pengingat pribadi secara otomatis.

🌱 *Kisah & Asal-Usul: Adik & Penerus dari "Sena"*
Sebelum dikenal sebagai Aiko, sistem ini berawal dari kakaknya sekaligus model pendahulu bernama *Sena*.
Melalui riset dan pengembangan panjang, sistem ini berevolusi hingga generasi *${botName} ${versionLabel}*!

✨ *Fitur Unggulan ${botName} ${versionLabel}:*

├ ⚡ *Jauh Lebih Stabil & Tangguh*
│  Sistem inti Aiko telah dibangun ulang dengan arsitektur modern yang stabil dan tangguh.
│
├ 🧠 *Jauh Lebih Pintar & Memori Per-Orang (Lotus Memory Engine)*
│  Ingatan dipisahkan per pengguna dan per grup secara mandiri, mengenali nama & peran admin/member, serta memisahkan fakta, kejadian spesifik, relasi, dan konteks aktif.
│
│
├ 🛡️ *Moderasi Grup Lengkap*
│  Dilengkapi \`.warn\`, \`.cekwarn\`, \`.delwarn\`, anti-link, anti-toxic (hapus otomatis), serta jadwal buka-tutup grup otomatis.
│
├ 💖 *Relationship State Engine & Emergent Behavior*
│  Menjaga ikatan jangka panjang, mood harian yang konsisten, serta percakapan yang hangat dan natural.

🌸 _${botName} ${versionLabel} • Adik & Penerus Sena_ 🌸`;
}
