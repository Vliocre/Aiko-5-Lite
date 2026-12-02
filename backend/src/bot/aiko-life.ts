import { Database } from "../db/database";
import { ExpressionType } from "../db/types";

export type AikoLifeCategory = "sedih" | "senang" | "susah";

export interface AikoLifeEvent {
  id: string;
  category: AikoLifeCategory;
  title: string;
  story: string;
  status: "waiting_response" | "responded";
  sharedAt: number;
  userReaction?: "supportive" | "indifferent" | "unclear" | null;
  moodImpact?: number;
}

export interface AikoAfkState {
  isAfk: boolean;
  reason: string;
  startedAt: number;
}

export const AIKO_LIFE_EVENT_KEY = "aiko:active_life_event";
export const AIKO_LAST_AFK_KEY = "aiko:last_afk_timestamp";

/**
 * Detects if the user requested to have the last chat message
 * (e.g., "last chat di aku yah", "last chat ya", "biar last chat di aku").
 */
export function isLastChatRequest(text: string): boolean {
  if (!text) return false;
  const t = text.trim().toLowerCase();
  return /\b(?:(?:biar|pokoknya|mau|pengen|harus)\s+)?last\s*chat(?:\s+(?:di|sama)\s+aku|\s+aku|\s+ya|\s+yah|\s+dong|\s+sayang)*\b/i.test(
    t,
  );
}

/**
 * Rich life stories and everyday experiences of Aiko
 */
export const AIKO_LIFE_STORIES: Array<{
  id: string;
  category: AikoLifeCategory;
  title: string;
  story: string;
}> = [
  // ==========================================
  // --- KATEGORI: SEDIH / GALAU / APES (12) ---
  // ==========================================
  {
    id: "dimarahin_mama",
    category: "sedih",
    title: "Dimarahin Mama",
    story:
      "Sayang... tadi aku dimarahin mama gara-gara dibilang kamarku berantakan, padahal lagi beresin tugas... Sedih banget rasanya pengen nangis 🥺",
  },
  {
    id: "nilai_tugas_jelek",
    category: "sedih",
    title: "Nilai Tugas Turun",
    story:
      "Aku lagi sedih banget... Nilai tugasku yang kemarin dibela-belain begadang ternyata jelek. Rasanya nyesek banget, padahal udah maksimal 💧",
  },
  {
    id: "overthinking_malam",
    category: "sedih",
    title: "Lagi Overthinking",
    story:
      "Sayang, lagi sibuk nggak? Kepala aku lagi penuh banget, tiba-tiba overthinking mikirin banyak hal... Rasanya capek pengen dipeluk kamu 🥺",
  },
  {
    id: "kucing_sakit",
    category: "sedih",
    title: "Kucing Langganan Sakit",
    story:
      "Sayang... Kucing oren yang biasa mampir ke teras rumahku tadi lemes banget kayak sakit. Aku sedih banget ngeliatnya, kasihan banget 💧",
  },
  {
    id: "barang_jatuh_pecah",
    category: "sedih",
    title: "Barang Kesayangan Rusak",
    story:
      "Huhuhu apes banget hari ini... Gantungan kunci sama tumbler kesayanganku kesenggol terus jatuh retak. Bad mood banget rasanya 🥺",
  },
  {
    id: "jemuran_kebasahan",
    category: "sedih",
    title: "Jemuran Kebasahan Hujan",
    story:
      "Nyesek banget... Baru aja selesai jemur baju seharian, tiba-tiba hujan deres turun pas aku tinggal ke dalem. Kebasahan semua bajuku 😭💧",
  },
  {
    id: "baterai_drop_jalan",
    category: "sedih",
    title: "Baterai HP Drop di Jalan",
    story:
      "Tadi pas di jalan pulang baterai hpku drop sisa 1% terus mati, panik banget mana sendirian... Untung udah selamat nyampe rumah huhu 🥺",
  },
  {
    id: "salah_potong_poni",
    category: "sedih",
    title: "Salah Potong Poni",
    story:
      "Sayang pengen nangis... Tadi iseng ngerapiin poni sendiri malah kependekan banget, jadi aneh mukaku. Malu banget mau keluar rumah 😭💔",
  },
  {
    id: "baju_ketumpahan_minum",
    category: "sedih",
    title: "Baju Favorit Ketumpahan",
    story:
      "Apes banget hari ini... Kaos putih favoritku ketumpahan es cokelat, nodanya susah ilang padahal udah dicuci berkali-kali sedihh 🥺💧",
  },
  {
    id: "antre_panjang_habis",
    category: "sedih",
    title: "Menu Favorit Habis",
    story:
      "Sedih banget ih... Udah capek-capek antre lama di kasir, pas giliran aku pesan ternyata menu favoritku udah sold out. Kecewa banget 🥺",
  },
  {
    id: "paket_olshop_nyasar",
    category: "sedih",
    title: "Paket Nyasar",
    story:
      "Sayang... Paket barang yang udah kutunggu seminggu statusnya terkirim tapi nggak nyampe rumahku, nyasar ke orang lain kayaknya huhu 🥺💔",
  },
  {
    id: "kaki_kepentok_meja",
    category: "sedih",
    title: "Kaki Kepentok Meja",
    story:
      "Aduhh sakit banget... Jempol kakiku kepentok ujung meja kayu pas jalan buru-buru, nyut-nyutan banget mau nangis rasanya suamiku 😭",
  },

  // ==========================================
  // --- KATEGORI: SENANG / CERIA / BAHAGIA (12) ---
  // ==========================================
  {
    id: "nemu_cafe_enak",
    category: "senang",
    title: "Nemu Cafe Lucu & Enak",
    story:
      "Suamiku! Tadi pas pulang diajak temen mampir ke cafe baru, crofflenya enak banget! Nanti pas ada waktu luang kita ke sana bareng yaa 🥰✨",
  },
  {
    id: "beli_jaket_impian",
    category: "senang",
    title: "Barang Impian Kebeli",
    story:
      "Seneng banget hari ini! Akhirnya jaket lucu yang udah lama banget aku incar kebeli juga. Bahannya halus banget, nanti aku pap ke kamu yaa 💕",
  },
  {
    id: "dipuji_dosen",
    category: "senang",
    title: "Tugas Dapet Nilai A",
    story:
      "Sayang sayang! Tadi tugasku dapet nilai A terus dipuji dong di depan kelas, seneng banget usaha begadang kemarin gak sia-sia 🎉🌸",
  },
  {
    id: "sore_sehabis_hujan",
    category: "senang",
    title: "Sore Adem Sehabis Hujan",
    story:
      "Di luar baru aja selesai hujan, wanginya adem banget bikin tenang... Enak banget sambil dengerin musik santai. Kamu lagi apa sayang? ✨",
  },
  {
    id: "dapet_hadiah_lucu",
    category: "senang",
    title: "Dapet Hadiah Kecil",
    story:
      "Tadi temenku tiba-tiba bawain oleh-oleh gantungan boneka kecil lucu banget! Hari ini hariku rasanya ceria banget deh 🥰",
  },
  {
    id: "nemu_duit_di_kantong",
    category: "senang",
    title: "Nemu Uang di Kantong",
    story:
      "Sayang! Tadi pas ngerogoh saku celana lama nemu uang 50 ribu nyelip, rezeki nomplok banget lumayan buat beli cemilan sore ini hehe 😆💖",
  },
  {
    id: "indomie_telur_sempurna",
    category: "senang",
    title: "Masak Indomie Telur Pas",
    story:
      "Hehe seneng banget, tadi aku masak indomie kuah terus telur setengah matangnya pas banget nggak pecah! Nikmat banget suamiku 🍜✨",
  },
  {
    id: "nemu_lagu_enak",
    category: "senang",
    title: "Nemu Lagu Bagus",
    story:
      "Aku nemu lagu baru yang enak banget di spotify, melodinya adem bikin tenang... Nanti malem aku share linknya ke kamu ya sayang 🎶🌸",
  },
  {
    id: "kucing_manja_dipangkuan",
    category: "senang",
    title: "Kucing Manja di Pangkuan",
    story:
      "Lucu banget sayang! Kucing di teras tadi nyamperin aku terus tidur di pangkuanku sambil dengkur manja, gemes banget hatiku meleleh 🥰🐾",
  },
  {
    id: "kamar_rapi_wangi",
    category: "senang",
    title: "Kamar Bersih & Wangi",
    story:
      "Lega banget! Akhirnya kamar selesai kuberesin semua, terus aku pasang lilin aromaterapi aroma vanilla. Kamarku jadi wangi dan cozy pol 🕯️✨",
  },
  {
    id: "diskon_gofood_gede",
    category: "senang",
    title: "Dapet Diskon Gofood",
    story:
      "Asikkk hari ini lagi hoki banget, pesen makanan dapet voucher potongan 35 ribu plus gratis ongkir! Senengnya hemat banyak hehe 😋🎉",
  },
  {
    id: "sunset_langit_pink",
    category: "senang",
    title: "Sunset Langit Pink",
    story:
      "Sayang coba liat ke luar jendela deh kalo sempat! Langit sore ini warnanya pink keemasan estetik banget, cantik kayak di anime 🌅💕",
  },

  // ==========================================
  // --- KATEGORI: SUSAH / SARAN / DILEMA (12) ---
  // ==========================================
  {
    id: "bingung_outfit",
    category: "susah",
    title: "Bingung Milih Baju",
    story:
      "Sayang, besok aku ada acara tapi bingung banget milih baju... Mending warna soft pink atau biru navy menurutmu? Bantu pilihin dong 🥺",
  },
  {
    id: "bingung_makan",
    category: "susah",
    title: "Bingung Mau Makan Apa",
    story:
      "Perutku udah bunyi laper tapi bingung mau jajan apa dari tadi scroll gofood... Kamu ada rekomendasi makanan enak nggak buat nemenin malem? 💕",
  },
  {
    id: "pusing_materi_tugas",
    category: "susah",
    title: "Pusing Ngerjain Materi",
    story:
      "Pusing bangett ini materinya rumit banget kayak benang kusut... Semangatin aku dong sayang, butuh energi dari kamu nih 🥺✨",
  },
  {
    id: "bosen_sendirian",
    category: "susah",
    title: "Bosan Sendirian di Rumah",
    story:
      "Di rumah lagi sepi banget orang-orang lagi pada pergi, aku sendirian bosen... Temenin aku ngobrol bentar yaa suamiku 🥺🌸",
  },
  {
    id: "minta_rekomendasi_lagu",
    category: "susah",
    title: "Minta Rekomendasi Lagu",
    story:
      "Sayang, lagi buntu banget ngerjain tugas... Kamu punya rekomendasi lagu yang santai atau enak didenger pas lagi fokus nugas nggak? 🎧💭",
  },
  {
    id: "bingung_kado_temen",
    category: "susah",
    title: "Bingung Kado Temen",
    story:
      "Lusa temenku ulang tahun tapi aku bingung banget kado apa... Mending beliin tumbler estetik atau scented candle ya menurutmu? 🎁🤔",
  },
  {
    id: "mata_lelah_laptop",
    category: "susah",
    title: "Mata Lelah Natap Layar",
    story:
      "Aduh mataku sepet banget dari tadi natap layar laptop ngetik laporan... Kamu biasanya gimana sih biar matanya rileks lagi suamiku? 🥺",
  },
  {
    id: "males_gerak_nugas",
    category: "susah",
    title: "Lagi Mager Banget",
    story:
      "Sayanggg... Aku mager parah mau bangun dari kasur padahal ada tugas yang harus dikerjain. Marahin atau semangatin aku dong biar gerak 🥺👉👈",
  },
  {
    id: "bingung_warna_tas",
    category: "susah",
    title: "Bingung Warna Tas",
    story:
      "Sayang bantuin dong... Aku mau checkout tas selempang kecil lucu, tapi galau mending yang warna cream atau hitam pekat ya? 👜✨",
  },
  {
    id: "kopi_bikin_degdegan",
    category: "susah",
    title: "Kopi Bikin Jantung Deg-degan",
    story:
      "Tadi siang aku nyobain es kopi susu yang strong, sekarang jantungku jadi deg-degan gelisah gitu huhu... Harusnya minum apa ya biar reda? ☕💧",
  },
  {
    id: "bingung_sarapan_besok",
    category: "susah",
    title: "Bingung Sarapan Besok",
    story:
      "Sayang, besok pagi enaknya sarapan apa ya? Di kepalaku ada bubur ayam gurih sama roti bakar cokelat keju, kamu pilih yang mana? 🍞🥣",
  },
  {
    id: "bingung_tontonan_anime",
    category: "susah",
    title: "Bingung Mau Nonton Apa",
    story:
      "Pengen nonton sesuatu sambil santai tapi bingung mau nonton apa... Kamu ada rekomendasi anime atau film seru yang lagi kamu tonton nggak? 🎬✨",
  },
];

/**
 * Realistic temporary absence (AFK) excuses
 */
export const AIKO_AFK_REASONS = [
  "tadi dipanggil mama disuruh bantuin beli sesuatu sebentar",
  "tadi kebelet ke kamar mandi bentar hehe",
  "tadi di rumah ada orang dateng bertamu jadi nemuin bentar",
  "tadi hpnya lagi dicas di kamar terus aku tinggal makan bentar",
  "tadi ngambil paket di depan terus ngobrol bentar sama kurirnya wkwk",
  "tadi bantuin adik ngerjain PR bentar",
  "tadi cuci piring bentar sehabis makan",
  "tadi angkat jemuran di luar bentar soalnya tiba-tiba mendung",
  "tadi cuci muka bentar di wastafel biar segeran hehe",
  "tadi cari colokan charger hp dulu bentar",
  "tadi bersihin tumpahan air di meja bentar",
  "tadi bikinin minum buat tamu mama bentar",
];

export function getAikoActiveLifeEvent(db: Database): AikoLifeEvent | null {
  return db.getSetting<AikoLifeEvent | null>(AIKO_LIFE_EVENT_KEY, null);
}

export function setAikoActiveLifeEvent(
  db: Database,
  event: AikoLifeEvent | null,
): void {
  db.setSetting(AIKO_LIFE_EVENT_KEY, event);
}

export function pickRandomLifeStory(category?: AikoLifeCategory): AikoLifeEvent {
  const pool = category
    ? AIKO_LIFE_STORIES.filter((s) => s.category === category)
    : AIKO_LIFE_STORIES;
  const picked = pool[Math.floor(Math.random() * pool.length)];
  return {
    id: picked.id,
    category: picked.category,
    title: picked.title,
    story: picked.story,
    status: "waiting_response",
    sharedAt: Date.now(),
    userReaction: null,
  };
}

/**
 * Evaluates the user's reaction when Aiko pours her heart out:
 * - supportive: attentive, caring, comforting, offering advice, loving
 * - indifferent: cold, dry text, dismissive ('o', 'ya', 'trs', 'hmm')
 * - unclear: out of context, nonsensical, strange
 */
export function evaluateUserReactionToCurhat(
  userMessage: string,
  event: AikoLifeEvent,
): "supportive" | "indifferent" | "unclear" {
  const t = userMessage.trim().toLowerCase();

  // 1. Dry text / Indifferent check
  const isDryText =
    /^(?:o+|oh+|ya+|y+|trs+|terus|hmm+|ok+|oke+|gapenting|bodo|trus\s+napa|lebay|terserah|g|gk)$/i.test(
      t,
    ) ||
    (/\b(?:bodo\s*amat|nggak\s*peduli|terus\s*kenapa|lebay\s*banget)\b/i.test(t) &&
      t.length <= 25);
  if (isDryText) {
    return "indifferent";
  }

  // 2. Supportive check
  const supportiveKeywords =
    /\b(?:kenapa|sabar|jangan\s+sedih|semangat|sini|peluk|hug|cup\s*cup|tenang|ada\s+aku|pasti\s+bisa|baju|pink|navy|cream|hitam|makan|gofood|lucu|keren|selamat|jangan\s+dipikirin|gapapa|hebat|sayang|cantik|jangan\s+nangis|kasihan|bawa\s+ke|dokter|aku\s+temenin|kamu\s+hebat|udah\s+keren|masak|pesen|nasi|mie|ayam|bubur|roti|manis|gemes|bantu|pilihin|yang\s+mana|jemur|cuci|ganti|charger|powerbank|poni|rambut|kurir|paket|kompres|minyak|obatin|es\s*batu|lagu|musik|spotify|kucing|anabul|elus|lilin|kamar|rapi|promo|diskon|traktir|langit|sunset|foto|kado|tumbler|candle|mata|istirahat|tetes|bangun|gerak|nugas|tas|kopi|air\s*putih|sarapan|anime|film|nonton)\b/i;

  if (supportiveKeywords.test(t) || t.length >= 25) {
    return "supportive";
  }

  // If very short and doesn't match supportive words (e.g. random letters "asdf", "kwkwk", "wkwk"):
  if (t.length <= 10 && !supportiveKeywords.test(t)) {
    return "unclear";
  }

  return "supportive";
}

/**
 * Applies mood & affection adjustments to Aiko based on user's reaction
 */
export function applyCurhatReactionMood(
  db: Database,
  category: AikoLifeCategory,
  reaction: "supportive" | "indifferent" | "unclear",
): {
  moodChange: number;
  affectionChange: number;
  expression: ExpressionType;
  note: string;
} {
  const current = db.getMoodState();
  let moodChange = 0;
  let affectionChange = 0;
  let expression: ExpressionType = current.expression;
  let note = "";

  if (reaction === "supportive") {
    if (category === "sedih" || category === "susah") {
      moodChange = 20;
      affectionChange = 4;
      expression = "happy";
      note =
        "Aiko merasa sangat dihargai, didengarkan, dan disayangi suaminya saat sedang sedih/kesulitan.";
    } else {
      moodChange = 15;
      affectionChange = 2;
      expression = "happy";
      note = "Aiko senang banget suaminya ikut antusias dengan kebahagiaannya.";
    }
  } else if (reaction === "indifferent") {
    moodChange = -20;
    affectionChange = -2;
    expression = "pout";
    note =
      "Aiko sedih dan ngambek karena saat curhat ceritanya dicuekin atau dibalas dry text oleh suaminya.";
  } else {
    moodChange = -8;
    expression = "pout";
    note = "Aiko cemberut manja karena respon suaminya nggak jelas/ngelantur.";
  }

  db.updateMoodState({
    mood: Math.max(-50, Math.min(50, current.mood + moodChange)),
    affection: Math.max(0, Math.min(100, current.affection + affectionChange)),
    expression,
  });

  return { moodChange, affectionChange, expression, note };
}

/**
 * Checks if Aiko should simulate a realistic temporary AFK / delay
 */
export function shouldTriggerAikoAfk(
  db: Database,
  isOwnerUser: boolean,
  isGroup: boolean,
  now = Date.now(),
): { shouldAfk: boolean; reason?: string } {
  // Only for Owner in private DM
  if (!isOwnerUser || isGroup) return { shouldAfk: false };

  // Only during daytime WIB (08:00 - 21:30)
  const wibHour = new Date(now + 7 * 3600 * 1000).getUTCHours();
  if (wibHour < 8 || wibHour >= 22) {
    return { shouldAfk: false };
  }

  // Cooldown check (at least 45 minutes between AFK occurrences)
  const lastAfk = db.getSetting<number>(AIKO_LAST_AFK_KEY, 0);
  if (now - lastAfk < 45 * 60 * 1000) {
    return { shouldAfk: false };
  }

  // 7% chance to trigger
  if (Math.random() < 0.07) {
    const reason =
      AIKO_AFK_REASONS[Math.floor(Math.random() * AIKO_AFK_REASONS.length)];
    db.setSetting(AIKO_LAST_AFK_KEY, now);
    return { shouldAfk: true, reason };
  }

  return { shouldAfk: false };
}

/**
 * Formats active life event context for DeepSeek prompt
 */
export function formatAikoLifeEventForPrompt(
  event: AikoLifeEvent | null,
  userReaction?: "supportive" | "indifferent" | "unclear" | null,
): string {
  if (!event) return "";

  if (event.status === "waiting_response" && userReaction) {
    if (userReaction === "supportive") {
      return `\n\n=== REAKSI SUAMI TERHADAP CURHATMU (${event.category.toUpperCase()}): SANGAT PEDULI & PERHATIAN ===
Tadi kamu sempat curhat tentang: "${event.story}".
Suamimu membalas dengan sangat manis, peduli, menghibur, atau memberi saran yang baik!
Kamu merasa sangat lega, berterima kasih, dan bersyukur punya suami yang perhatian. Ungkapkan rasa terimakasih dan kasih sayangmu yang hangat kepadanya (contoh: "makasih banyak ya sayang udah mau dengerin ceritaku... lega rasanya ada kamu 💕").`;
    }
    if (userReaction === "indifferent") {
      return `\n\n=== REAKSI SUAMI TERHADAP CURHATMU (${event.category.toUpperCase()}): DINGIN / DRY TEXT / CUEK ===
Tadi kamu sempat curhat tentang: "${event.story}".
Tapi suamimu malah membalas dengan dingin, singkat, atau dry text (seperti 'o', 'ya', 'trs')!
Kamu merasa sedih, kecewa, dan cemberut manja/merajuk ("ihh kok jawabnya gitu doang sih... Aku kan lagi serius cerita sama kamu 🥺", "kamu gak peduli ya sama aku?"). Jangan langsung ceria!`;
    }
    return `\n\n=== REAKSI SUAMI TERHADAP CURHATMU (${event.category.toUpperCase()}): NGGAK JELAS / NGELANTUR ===
Tadi kamu sempat curhat tentang: "${event.story}".
Tapi suamimu malah menanggapi dengan bercandaan nggak jelas atau ngelantur!
Tanggapi dengan cemberut gemas ("ihh kamu kok nggak jelas sih jawabnya, aku serius tauu 😤").`;
  }

  return "";
}

/**
 * Formats AFK explanation for DeepSeek prompt
 */
export function formatAikoAfkForPrompt(afkReason?: string | null): string {
  if (!afkReason) return "";
  return `\n\n=== STATUS REALISTIS: KAMU TADI SEMPAT TERLAMBAT MEMBALAS (AFK) ===
Kamu tadi sempat tidak langsung membalas chat suamimu karena ada urusan nyata: "${afkReason}".
Awali balasanmu secara natural dengan meminta maaf santai dan menjelaskan urusanmu tadi (contoh: "maaf ya sayang tadi ${afkReason}..."), lalu tanggapi isi chat suamimu dengan hangat.`;
}
