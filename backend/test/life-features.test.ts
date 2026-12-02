import { test } from "node:test";
import assert from "node:assert/strict";
import { Database } from "../src/db/database";
import {
  stripTrailingPeriod,
  sanitizeNaturalSpeech,
  buildSystemPrompt,
} from "../src/ai/deepseek";
import {
  detectHomeworkIntent,
  detectHomeworkCompletionIntent,
  formatHomeworkListForWhatsApp,
  formatHomeworkForPrompt,
} from "../src/bot/homework";
import {
  parseAmount,
  calculateDailyBudgetStatus,
  detectExpenseIntent,
  formatBudgetStatusForWhatsApp,
  formatFinanceForPrompt,
  parseDayName,
  getWeekBoundaries,
  adjustRemainingBalance,
  formatNaturalExpenseReply,
  formatNaturalCorrectionReply,
  formatNaturalBudgetCheck,
  formatNaturalBalanceUpdate,
  formatNaturalIncomeReply,
} from "../src/bot/finance";
import {
  detectWishlistAddIntent,
  detectWishlistCompleteIntent,
  formatWishlistForWhatsApp,
  formatWishlistForPrompt,
} from "../src/bot/wishlist";
import { setupRouter } from "../src/bot/router";
import { WASocket } from "@whiskeysockets/baileys";
import { HomeworkRecord } from "../src/db/types";

test("stripTrailingPeriod removes lone trailing periods while preserving ellipsis and emojis", () => {
  assert.equal(stripTrailingPeriod("Halo sayang."), "Halo sayang");
  assert.equal(stripTrailingPeriod("Halo sayang..."), "Halo sayang...");
  assert.equal(stripTrailingPeriod("Semangat ya!"), "Semangat ya!");
  assert.equal(stripTrailingPeriod("Lagi apa?"), "Lagi apa?");
  assert.equal(stripTrailingPeriod("Iya nih 🌸."), "Iya nih 🌸");
  assert.equal(
    stripTrailingPeriod("Baris pertama.\nBaris kedua."),
    "Baris pertama\nBaris kedua",
  );
  assert.equal(stripTrailingPeriod("wkwk."), "wkwk");
});

test("sanitizeNaturalSpeech cleans clunky MT artifacts like 'kenapa emangnya'", () => {
  assert.equal(
    sanitizeNaturalSpeech("Iyaa sayang, kenapa emangnya? kangen ya?"),
    "Iyaa sayang, kenapa? kangen ya?",
  );
  assert.equal(sanitizeNaturalSpeech("kenapa emang?"), "kenapa?");
  assert.equal(sanitizeNaturalSpeech("ada apa emangnya?"), "ada apa?");
  assert.equal(
    sanitizeNaturalSpeech("Iya sayang, kenapa emangnya manggil-manggil?"),
    "Iya sayang, kenapa manggil-manggil?",
  );
});

test("sanitizeNaturalSpeech fixes reversed invitations and prompt demands clear subjects", () => {
  assert.equal(
    sanitizeNaturalSpeech("Iyaa tau, makanya sekarang aku temenin kamu ngobrol dong, jangan diem aja"),
    "Iyaa tau, makanya sekarang temenin aku ngobrol dong, jangan diem aja",
  );
  const db = new Database(":memory:");
  try {
    const prompt = buildSystemPrompt(db.getPersonaConfig(), db.getMoodState(), true);
    assert.match(prompt, /JELAS SIAPA PELAKUNYA/);
    assert.match(prompt, /JIKA PENGGUNA BINGUNG/);
  } finally {
    db.close();
  }
});

test("buildSystemPrompt contains anti-cringe, natural youth slang, and no trailing period rules", () => {
  const db = new Database(":memory:");
  const prompt = buildSystemPrompt(db.getPersonaConfig(), db.getMoodState(), true);

  assert.ok(
    prompt.includes("DILARANG MENGAKHIRI PESAN ATAU BUBBLE CHAT DENGAN TANDA TITIK"),
    "Should forbid trailing periods",
  );
  assert.ok(
    prompt.includes("HINDARI FRASA KAKU DAN CRINGE"),
    "Should include anti-cringe rule",
  );
  assert.ok(
    prompt.includes("kenapa emangnya?"),
    "Should ban 'kenapa emangnya?'",
  );
  assert.ok(
    prompt.includes("Iyaa sayang, kenapa? kangen ya?"),
    "Should include natural girlfriend response example",
  );
  assert.ok(
    prompt.includes("paling juara"),
    "Should ban 'paling juara'",
  );
  assert.ok(
    prompt.includes("ketawanya nakal banget"),
    "Should ban 'ketawanya nakal banget'",
  );
  assert.ok(
    prompt.includes("jangan godain aku terus"),
    "Should ban 'jangan godain aku terus'",
  );
});

test("Homework helper parses natural intent and completes homework", () => {
  const intent1 = detectHomeworkIntent("Aiko besok ada PR MTK halaman 45");
  assert.ok(intent1 !== null);
  assert.equal(intent1?.subject, "Matematika");
  assert.ok(intent1?.title.includes("45"));
  assert.equal(intent1?.deadlineStr.toLowerCase(), "besok");

  const intent2 = detectHomeworkIntent("tadi dikasih tugas Fisika bab 3");
  assert.ok(intent2 !== null);
  assert.equal(intent2?.subject, "Fisika");

  const nonIntent = detectHomeworkIntent("halo aiko apa kabar");
  assert.equal(nonIntent, null);

  // False positive protections: questions, negations, casual chat
  assert.equal(detectHomeworkIntent("kamu gak ada tugas?"), null);
  assert.equal(detectHomeworkIntent("aku gak nyuruh kamu untuk nyimpen tugas"), null);
  assert.equal(detectHomeworkIntent("ada tugas gak?"), null);
  assert.equal(detectHomeworkIntent("tadi abis ngerjain tugas"), null);
  assert.equal(detectHomeworkIntent("bukan tugas kok"), null);
  assert.equal(detectHomeworkIntent("capek banget banyak tugas"), null);
  assert.equal(detectHomeworkIntent("jangan dicatat tugasnya"), null);
  assert.equal(detectHomeworkIntent("kamu ada tugas?"), null);

  const sampleTasks: HomeworkRecord[] = [
    {
      id: 1,
      userId: "u1",
      title: "Halaman 45",
      subject: "Matematika",
      deadlineTime: null,
      deadlineStr: "Besok",
      notes: "",
      status: "pending",
      createdAt: "",
      completedAt: null,
    },
    {
      id: 2,
      userId: "u1",
      title: "Bab 3",
      subject: "Fisika",
      deadlineTime: null,
      deadlineStr: "Lusa",
      notes: "",
      status: "pending",
      createdAt: "",
      completedAt: null,
    },
  ];

  const done1 = detectHomeworkCompletionIntent("aku udah selesai ngerjain PR MTK tadi", sampleTasks);
  assert.ok(done1 !== null);
  assert.equal(done1?.subject, "Matematika");

  const done2 = detectHomeworkCompletionIntent("tugas fisika udah kelar dong", sampleTasks);
  assert.ok(done2 !== null);
  assert.equal(done2?.subject, "Fisika");
});

test("Database homework CRUD and prompt formatter", () => {
  const db = new Database(":memory:");
  const id = db.addHomework("owner123", "Latihan Bab 4 Hal 60", "Matematika", null, "Besok jam 7 pagi");
  const task = db.getHomeworkById("owner123", id);
  assert.ok(task !== null);
  assert.equal(task?.subject, "Matematika");
  assert.equal(task?.status, "pending");

  const list = db.getHomeworkList("owner123", "pending");
  assert.equal(list.length, 1);
  assert.equal(list[0].id, id);

  const promptText = formatHomeworkForPrompt(list);
  assert.ok(promptText.includes("Matematika"));
  assert.ok(promptText.includes("Latihan Bab 4 Hal 60"));

  const formattedWA = formatHomeworkListForWhatsApp(list);
  assert.ok(formattedWA.includes("Matematika"));

  const completed = db.completeHomework("owner123", id);
  assert.ok(completed);

  const remaining = db.getHomeworkList("owner123", "pending");
  assert.equal(remaining.length, 0);
});

test("Finance parseAmount supports Indonesian formats (rb, k, Rp)", () => {
  assert.equal(parseAmount("650rb"), 650000);
  assert.equal(parseAmount("650k"), 650000);
  assert.equal(parseAmount("Rp 60.000"), 60000);
  assert.equal(parseAmount("25.000"), 25000);
  assert.equal(parseAmount("20rb"), 20000);
  assert.equal(parseAmount("1.5jt"), 1500000);
  assert.equal(parseAmount("invalid"), null);
});

test("Finance dynamic daily calculation and overspending adaptive advice", () => {
  const db = new Database(":memory:");
  const userId = "user1";

  // Default weekly is 650.000
  db.setUserWeeklyBudget(userId, 650000);

  // Status with 0 expenses
  const initialStatus = calculateDailyBudgetStatus(db, userId);
  assert.equal(initialStatus.weeklyBudget, 650000);
  assert.equal(initialStatus.totalSpentThisWeek, 0);
  assert.ok(initialStatus.idealDailyLimitToday > 0);

  // Simulate spending 60.000 today
  db.addExpense(userId, 60000, "boba & makan siang", "food");

  const updatedStatus = calculateDailyBudgetStatus(db, userId);
  assert.equal(updatedStatus.totalSpentThisWeek, 60000);
  assert.equal(updatedStatus.spentToday, 60000);
  assert.equal(updatedStatus.remainingWeeklyBudget, 590000);

  // Formatting message should include friendly breakdown
  const msg = formatBudgetStatusForWhatsApp(updatedStatus);
  assert.ok(msg.includes("Manajemen Keuangan"));
  assert.ok(msg.includes("590.000"));

  // Format for AI prompt
  const promptBudget = formatFinanceForPrompt(updatedStatus);
  assert.ok(promptBudget.includes("STATUS KEUANGAN & ANGGARAN UANG SAKU"));
});

test("Finance detectExpenseIntent parses natural chat expenses, income, allowance day, and remaining questions", () => {
  const exp1 = detectExpenseIntent("Aiko, aku jajan boba 25rb");
  assert.ok(exp1 !== null);
  assert.equal(exp1?.amount, 25000);
  assert.ok(exp1?.description.toLowerCase().includes("boba"));

  const exp2 = detectExpenseIntent("aku habis beli paket data 50k");
  assert.ok(exp2 !== null);
  assert.equal(exp2?.amount, 50000);

  // Multi-line expense intent (user screenshot case: warteg 30rb, galon 22rb, kupat tahu 15rb)
  const multiExp = detectExpenseIntent(
    "aku beli warteg di meta 30rb\nbeli galon 22rb\nbeli kupat tahu 15rb",
  );
  assert.ok(multiExp !== null);
  assert.equal(multiExp?.type, "log_expense");
  assert.equal(multiExp?.amount, 67000);
  assert.equal(multiExp?.items?.length, 3);
  assert.equal(multiExp?.items?.[0].amount, 30000);
  assert.equal(multiExp?.items?.[1].amount, 22000);
  assert.equal(multiExp?.items?.[2].amount, 15000);

  // Comma/inline multiple expense intent
  const commaExp = detectExpenseIntent("beli warteg 30rb, galon 22rb, sama kupat tahu 15rb");
  assert.ok(commaExp !== null);
  assert.equal(commaExp?.amount, 67000);
  assert.equal(commaExp?.items?.length, 3);

  // Correction / ralat intent (user screenshot case: "itu yang kupat tahu 15rb")
  const corr1 = detectExpenseIntent("itu yang kupat tahu 15rb");
  assert.ok(corr1 !== null);
  assert.equal(corr1?.type, "correct_expense");
  assert.equal(corr1?.amount, 15000);
  assert.equal(corr1?.targetQuery, "kupat tahu");

  const corr2 = detectExpenseIntent("koreksi kupat tahu jadi 15rb");
  assert.ok(corr2 !== null);
  assert.equal(corr2?.type, "correct_expense");
  assert.equal(corr2?.amount, 15000);
  assert.equal(corr2?.targetQuery, "kupat tahu");

  const corr3 = detectExpenseIntent("ralat yang tadi jadi 25rb");
  assert.ok(corr3 !== null);
  assert.equal(corr3?.type, "correct_expense");
  assert.equal(corr3?.amount, 25000);
  assert.equal(corr3?.targetQuery, undefined);

  // 15r typo parsing
  assert.equal(parseAmount("15r"), 15000);

  // Set allowance day intent
  const dayIntent = detectExpenseIntent("dikasih uang setiap hari minggu");
  assert.ok(dayIntent !== null);
  assert.equal(dayIntent?.type, "set_allowance_day");
  assert.equal(dayIntent?.allowanceDay, 0);

  // Set budget with allowance day
  const setBudgetWithDay = detectExpenseIntent("uang jajan per minggu 650rb tiap hari minggu");
  assert.ok(setBudgetWithDay !== null);
  assert.equal(setBudgetWithDay?.type, "set_budget");
  assert.equal(setBudgetWithDay?.amount, 650000);
  assert.equal(setBudgetWithDay?.allowanceDay, 0);

  // Log income intent
  const incIntent = detectExpenseIntent("uang saku masuk 650rb");
  assert.ok(incIntent !== null);
  assert.equal(incIntent?.type, "log_income");
  assert.equal(incIntent?.amount, 650000);

  // Stated remaining balance updates (e.g. user screenshot: "aiko hari ini uangku sisa 214rb")
  const remain1 = detectExpenseIntent("aiko hari ini uangku sisa 214rb");
  assert.ok(remain1 !== null);
  assert.equal(remain1?.type, "adjust_balance");
  assert.equal(remain1?.amount, 214000);

  const remain2 = detectExpenseIntent("sisa uang kita sisa 230rb di hari rabu");
  assert.ok(remain2 !== null);
  assert.equal(remain2?.type, "adjust_balance");
  assert.equal(remain2?.amount, 230000);

  const remain3 = detectExpenseIntent("uangku tinggal 50k");
  assert.ok(remain3 !== null);
  assert.equal(remain3?.type, "adjust_balance");
  assert.equal(remain3?.amount, 50000);

  // Question without specific amount
  const checkQ = detectExpenseIntent("idealnya sehari make duit berapa");
  assert.ok(checkQ !== null);
  assert.equal(checkQ?.type, "check_budget");

  const checkDailyUser = detectExpenseIntent("aku hari ini bisa make berapa duit?");
  assert.ok(checkDailyUser !== null);
  assert.equal(checkDailyUser?.type, "check_budget");

  const checkDailyUser2 = detectExpenseIntent("bisa pake berapa hari ini?");
  assert.ok(checkDailyUser2 !== null);
  assert.equal(checkDailyUser2?.type, "check_budget");

  const checkDailyUser3 = detectExpenseIntent("sisa uangku berapa");
  assert.ok(checkDailyUser3 !== null);
  assert.equal(checkDailyUser3?.type, "check_budget");

  const notExp = detectExpenseIntent("kamu suka warna apa?");
  assert.equal(notExp, null);
});

test("Finance adjustRemainingBalance sets remaining balance and calculates daily allowance accurately", () => {
  const db = new Database(":memory:");
  const userId = "owner123";

  // Budget is 650.000 starting on Sunday (allowanceDay = 0)
  db.setUserWeeklyBudget(userId, 650000, "2026-10-18", 0);

  // Today is Tuesday (2026-10-20), remaining days: 5 (Selasa, Rabu, Kamis, Jumat, Sabtu)
  const tuesday = new Date("2026-10-20T12:00:00+07:00");
  const initStatus = calculateDailyBudgetStatus(db, userId, tuesday);
  assert.equal(initStatus?.remainingWeeklyBudget, 650000);
  assert.equal(initStatus?.totalSpentThisWeek, 0);

  // User tells Aiko: "aiko hari ini uangku sisa 214rb"
  const updatedStatus = adjustRemainingBalance(db, userId, 214000, tuesday);
  assert.equal(updatedStatus.remainingWeeklyBudget, 214000);
  assert.equal(updatedStatus.totalSpentThisWeek, 436000); // 650.000 - 214.000 = 436.000
  assert.equal(updatedStatus.daysRemaining, 5);
  // Ideal daily limit: 214.000 / 5 = 42.800 / day
  assert.equal(updatedStatus.idealDailyLimitToday, 42800);
  assert.ok(updatedStatus.advice.includes("42.800") || updatedStatus.advice.includes("42800"));
});

test("Finance configurable allowance day and Wednesday Rp 230.000 calculation (User Scenario)", () => {
  const db = new Database(":memory:");
  const userId = "rakha_owner";

  // Allowance given every Sunday (allowanceDay = 0) with Rp 650.000
  db.setUserWeeklyBudget(userId, 650000, "2026-10-18", 0);

  const budget = db.getUserBudget(userId);
  assert.equal(budget?.allowanceDay, 0);
  assert.equal(budget?.weeklyBudget, 650000);

  // Wednesday (e.g. 2026-10-21)
  // 2026-10-18 was Sunday (Day 0)
  // 2026-10-21 is Wednesday (Day 3 of week, daysSinceStart = 3, remaining days = 7 - 3 = 4: Rabu, Kamis, Jumat, Sabtu)
  const wednesday = new Date("2026-10-21T12:00:00+07:00");
  const boundaries = getWeekBoundaries(wednesday, 0);
  assert.equal(boundaries.dayName, "Rabu");
  assert.equal(boundaries.allowanceDayName, "Minggu");
  assert.equal(boundaries.endDayName, "Sabtu");
  assert.equal(boundaries.daysRemaining, 4); // Rabu, Kamis, Jumat, Sabtu
  assert.equal(boundaries.daysAfterToday, 3); // Kamis, Jumat, Sabtu

  // When remaining balance is Rp 230.000 on Wednesday:
  // Rp 230.000 / 4 days = Rp 57.500 / day
  const wednesdayStatus = calculateDailyBudgetStatus(db, userId, wednesday, 230000);
  assert.ok(wednesdayStatus !== null);
  assert.equal(wednesdayStatus.remainingWeeklyBudget, 230000);
  assert.equal(wednesdayStatus.daysRemaining, 4);
  assert.equal(wednesdayStatus.idealDailyLimitToday, 57500); // 230.000 / 4
  assert.ok(
    wednesdayStatus.advice.includes("57.500") || wednesdayStatus.advice.includes("57500"),
    "Advice should tell user that the ideal daily limit is Rp 57.500",
  );
  assert.ok(
    wednesdayStatus.advice.includes("Sabtu"),
    "Advice should mention end of cycle is Saturday (Sabtu)",
  );
  assert.ok(
    wednesdayStatus.advice.includes("Minggu"),
    "Advice should mention next allowance is Sunday (Minggu)",
  );

  // Test Income Tracking: user gets additional Rp 100.000
  db.addIncome(userId, 100000, "Bonus kerjaan", "2026-10-21");
  const incomes = db.getRecentIncomes(userId, 10);
  assert.equal(incomes.length, 1);
  assert.equal(incomes[0].amount, 100000);
  assert.equal(incomes[0].description, "Bonus kerjaan");

  // Incomes increase total money available
  const statusWithIncome = calculateDailyBudgetStatus(db, userId, wednesday);
  assert.equal(statusWithIncome?.totalIncomeThisWeek, 750000); // 650.000 + 100.000
});

test("Wishlist CRUD, natural add intent, and auto-complete intent", () => {
  const db = new Database(":memory:");
  const userId = "owner123";

  // Detect add intent
  const add1 = detectWishlistAddIntent("Aiko rasanya aku pengen beli novel detective conan ah");
  assert.ok(add1 !== null);
  assert.ok(add1?.title.toLowerCase().includes("novel detective conan"));

  const add2 = detectWishlistAddIntent("aku pengen main game Genshin bareng temen");
  assert.ok(add2 !== null);
  assert.ok(add2?.title.toLowerCase().includes("main game genshin"));

  // Add to DB
  const id = db.addWishlist(userId, "Main game Genshin", "main");
  const item = db.getWishlistById(userId, id);
  assert.ok(item !== null);
  assert.equal(item?.status, "pending");

  const list = db.getWishlist(userId);
  assert.equal(list.length, 1);

  // Detect completion intent
  const completedMatch = detectWishlistCompleteIntent("Aiko tadi aku abis main game Genshin seru banget", list);
  assert.ok(completedMatch !== null);
  assert.equal(completedMatch?.id, id);

  // Complete item
  const ok = db.completeWishlist(userId, id);
  assert.ok(ok);

  const afterList = db.getWishlist(userId);
  assert.equal(afterList[0].status, "completed");

  const msg = formatWishlistForWhatsApp(afterList);
  assert.ok(msg.includes("Sudah Kesampaian"));
  assert.ok(msg.includes("Main game Genshin"));

  const promptWishlist = formatWishlistForPrompt(list);
  assert.ok(promptWishlist.includes("Main game Genshin") || promptWishlist === "");
});

test("Group chat strictly requires tag/mention, reply, or dot command (ignores plain 'aiko' text)", async () => {
  const db = new Database(":memory:");
  db.updateGroupSettings("group123@g.us", { name: "Kelas XII IPA 2" });

  let handler: (packet: any) => Promise<void> = async () => {};
  const replies: string[] = [];

  const sock = {
    user: { id: "628999:1@s.whatsapp.net", lid: "112233:1@lid" },
    ev: {
      on: (_event: string, callback: typeof handler) => {
        handler = callback;
      },
    },
    sendMessage: async (_id: string, message: { text: string }) => {
      replies.push(message.text);
    },
    sendPresenceUpdate: async () => {},
    groupMetadata: async () => ({
      participants: [{ id: "112233@lid", jid: "628999@s.whatsapp.net" }],
    }),
  } as unknown as WASocket;

  setupRouter(
    sock,
    db,
    undefined,
    async () => ({
      reply: "Halo juga dari Aiko!",
      mood_change: 0,
      affection_change: 0,
      expression: "happy",
    }),
  );

  async function sendGroupMessage(text: string, contextInfo?: any) {
    await handler({
      type: "notify",
      messages: [
        {
          key: {
            remoteJid: "group123@g.us",
            participant: "628111@s.whatsapp.net",
          },
          message: {
            conversation: text,
            extendedTextMessage: contextInfo ? { text, contextInfo } : undefined,
          },
        },
      ],
    });
  }

  // 1. Plain text with 'aiko' in group -> MUST BE IGNORED
  await sendGroupMessage("eh kemaren aiko ngomong apa ya?");
  assert.equal(replies.length, 0, "Bot should ignore plain text containing 'aiko' without tag/reply");

  // 2. Mentioned / Tagged in group -> RESPONDS
  await sendGroupMessage("@628999 halo aiko!", {
    mentionedJid: ["628999@s.whatsapp.net"],
  });
  assert.equal(replies.length, 1, "Bot should respond when mentioned/tagged");

  // 3. Quoted / Replied to in group -> RESPONDS
  await sendGroupMessage("kamu lagi ngapain?", {
    participant: "628999@s.whatsapp.net",
    quotedMessage: { conversation: "Halo juga dari Aiko!" },
  });
  assert.equal(replies.length, 2, "Bot should respond when replied/quoted");

  // 4. Dot Command in group (.ping) -> RESPONDS
  await sendGroupMessage(".ping");
  assert.ok(replies.length >= 3, "Bot should respond to commands like .ping");
});

test("Finance natural conversational girlfriend replies (no robotic headers/cards in chat)", () => {
  const db = new Database(":memory:");
  const userId = "mobile-owner";

  // Setup weekly budget 650.000 starting Sunday
  db.setUserWeeklyBudget(userId, 650000, "2026-10-18", 0);
  const tuesday = new Date("2026-10-20T12:00:00+07:00");

  // Adjust remaining to 214.000
  const statusBefore = adjustRemainingBalance(db, userId, 214000, tuesday);

  // 1. User says: "tadi aku beli makan 12rb"
  const expIntent = detectExpenseIntent("tadi aku beli makan 12rb");
  assert.equal(expIntent?.type, "log_expense");
  assert.equal(expIntent?.amount, 12000);
  assert.equal(expIntent?.description, "beli makan");

  db.addExpense(userId, 12000, expIntent.description || "beli makan", "makan", "2026-10-20");
  const statusAfterExpense = calculateDailyBudgetStatus(db, userId, tuesday)!;
  assert.equal(statusAfterExpense.remainingWeeklyBudget, 202000);

  const naturalExpReply = formatNaturalExpenseReply(
    statusAfterExpense,
    12000,
    expIntent.description,
  );

  // Must be conversational, sweet, and NO robotic bot markers
  assert.ok(naturalExpReply.toLowerCase().includes("sayang"));
  assert.ok(naturalExpReply.includes("Rp12.000"));
  assert.ok(naturalExpReply.includes("beli makan"));
  assert.ok(naturalExpReply.includes("Rp202.000"));
  assert.ok(!naturalExpReply.includes("Catatan pengeluaran tersimpan"), "No robotic receipt header");
  assert.ok(!naturalExpReply.includes("💡 Solusi Aiko"), "No robotic tip header");

  // Multi-item formatting
  const sampleItems = [
    { amount: 30000, description: "beli warteg di meta", category: "makan" },
    { amount: 22000, description: "beli galon", category: "jajan" },
    { amount: 15000, description: "beli kupat tahu", category: "makan" },
  ];
  const multiReply = formatNaturalExpenseReply(
    statusAfterExpense,
    67000,
    undefined,
    sampleItems,
  );
  assert.ok(multiReply.includes("Total pengeluaran *Rp67.000*"));
  assert.ok(multiReply.includes("beli warteg di meta: *Rp30.000*"));
  assert.ok(multiReply.includes("beli galon: *Rp22.000*"));
  assert.ok(multiReply.includes("beli kupat tahu: *Rp15.000*"));

  // Correction update and natural reply
  const recent = db.getRecentExpenses(userId, 1);
  assert.ok(recent.length > 0);
  const updated = db.updateExpense(userId, recent[0].id, {
    amount: 15000,
    description: "beli kupat tahu",
  });
  assert.equal(updated, true);
  const statusAfterCorrection = calculateDailyBudgetStatus(db, userId, tuesday)!;
  const correctionReply = formatNaturalCorrectionReply(
    statusAfterCorrection,
    "beli kupat tahu",
    12000,
    15000,
  );
  assert.ok(correctionReply.includes("koreksi"));
  assert.ok(correctionReply.includes("beli kupat tahu"));
  assert.ok(correctionReply.includes("Rp12.000"));
  assert.ok(correctionReply.includes("Rp15.000"));

  // 2. User checks daily allowance: "aku hari ini bisa make berapa duit?"
  const checkReply = formatNaturalBudgetCheck(statusAfterExpense);
  assert.ok(checkReply.toLowerCase().includes("sayang"));
  assert.ok(checkReply.includes("Rp202.000"));
  assert.ok(!checkReply.includes("• Jatah ideal hari ini:"), "No robotic bullet list");
  assert.ok(!checkReply.includes("💡 Saran Aiko:"), "No robotic tip header");

  // 3. User checks with hypothetical amount: "kalo aku jajan 50rb gimana?"
  const simulatedReply = formatNaturalBudgetCheck(statusAfterExpense, 50000);
  assert.ok(simulatedReply.toLowerCase().includes("sayang"));
  assert.ok(simulatedReply.includes("Rp50.000"));
  assert.ok(simulatedReply.includes("Rp152.000"));

  // 4. Balance update
  const balanceReply = formatNaturalBalanceUpdate(statusBefore, 214000);
  assert.ok(balanceReply.toLowerCase().includes("sayang"));
  assert.ok(balanceReply.includes("Rp214.000"));
  assert.ok(!balanceReply.includes("💡 Saran & Solusi Aiko"));

  // 5. Income parsing & conversion verification
  const incomeIntent1 = detectExpenseIntent("uang masuk 100rb");
  assert.equal(incomeIntent1?.type, "log_income");
  assert.equal(incomeIntent1?.amount, 100000);

  const incomeIntent2 = detectExpenseIntent("ada uang masuk 50rb");
  assert.equal(incomeIntent2?.type, "log_income");
  assert.equal(incomeIntent2?.amount, 50000);

  const incomeIntent3 = detectExpenseIntent("dikasih uang 200rb");
  assert.equal(incomeIntent3?.type, "log_income");
  assert.equal(incomeIntent3?.amount, 200000);

  const convertIntent = detectExpenseIntent("loh, uang masuk itu");
  assert.equal(convertIntent?.type, "convert_expense_to_income");

  const convertIntent2 = detectExpenseIntent("itu uang masuk bukan pengeluaran");
  assert.equal(convertIntent2?.type, "convert_expense_to_income");
});

test("Router reads and processes offline unread messages (type 'append'), edits, revokes, and shorthand expenses on startup", async () => {
  const db = new Database(":memory:");
  const userId = "mobile-owner";
  const chatId = "628111222333@s.whatsapp.net";
  db.setUserWeeklyBudget(userId, 650000);

  let upsertHandler: ((arg: any) => Promise<void>) | null = null;
  const sentMessages: Array<{ jid: string; content: any }> = [];
  const readKeys: any[] = [];

  const mockSock = {
    user: { id: "628999888777:1@s.whatsapp.net" },
    ev: {
      on: (event: string, cb: any) => {
        if (event === "messages.upsert") upsertHandler = cb;
      },
    },
    readMessages: async (keys: any[]) => {
      readKeys.push(...keys);
    },
    sendMessage: async (jid: string, content: any) => {
      sentMessages.push({ jid, content });
    },
    sendPresenceUpdate: async () => {},
  } as unknown as WASocket;

  setupRouter(mockSock, db);
  assert.ok(upsertHandler !== null);

  const nowSec = Math.floor(Date.now() / 1000);

  // Simulate the offline messages from the user's screenshot arriving on startup (type: "append")
  await upsertHandler!({
    type: "append",
    messages: [
      {
        key: { remoteJid: chatId, fromMe: false, id: "off-1" },
        messageTimestamp: nowSec - 3600,
        message: { conversation: "ayam paha atas 9rb" },
      },
      {
        key: { remoteJid: chatId, fromMe: false, id: "off-2" },
        messageTimestamp: nowSec - 3500,
        message: { conversation: "warteg 15rb" },
      },
      {
        key: { remoteJid: chatId, fromMe: false, id: "off-3" },
        messageTimestamp: nowSec - 3400,
        message: { conversation: "bayar tagihan 60rb" },
      },
      {
        key: { remoteJid: chatId, fromMe: false, id: "off-4" },
        messageTimestamp: nowSec - 3300,
        message: { conversation: "langganan 300rb" },
      },
      // Edit of off-4 -> 337rb
      {
        key: { remoteJid: chatId, fromMe: false, id: "off-4-edit" },
        messageTimestamp: nowSec - 3290,
        message: {
          protocolMessage: {
            type: 14,
            key: { remoteJid: chatId, fromMe: false, id: "off-4" },
            editedMessage: { conversation: "langganan 337rb" },
          },
        },
      },
      // Message that gets deleted (revoked) while offline
      {
        key: { remoteJid: chatId, fromMe: false, id: "off-deleted" },
        messageTimestamp: nowSec - 2000,
        message: { conversation: "salah beli 99rb" },
      },
      {
        key: { remoteJid: chatId, fromMe: false, id: "off-revoke" },
        messageTimestamp: nowSec - 1990,
        message: {
          protocolMessage: {
            type: 0,
            key: { remoteJid: chatId, fromMe: false, id: "off-deleted" },
          },
        },
      },
      {
        key: { remoteJid: chatId, fromMe: false, id: "off-5" },
        messageTimestamp: nowSec - 1500,
        message: { conversation: "25rb token" },
      },
      {
        key: { remoteJid: chatId, fromMe: false, id: "off-6" },
        messageTimestamp: nowSec - 1400,
        message: { conversation: "55rb kuota" },
      },
      {
        key: { remoteJid: chatId, fromMe: false, id: "off-7" },
        messageTimestamp: nowSec - 1300,
        message: { conversation: "ketoprak 13rb" },
      },
      {
        key: { remoteJid: chatId, fromMe: false, id: "off-8" },
        messageTimestamp: nowSec - 1200,
        message: { conversation: "5rb minum" },
      },
      {
        key: { remoteJid: chatId, fromMe: false, id: "off-9" },
        messageTimestamp: nowSec - 1100,
        message: { conversation: "naspad 35rb" },
      },
      {
        key: { remoteJid: chatId, fromMe: false, id: "off-10" },
        messageTimestamp: nowSec - 1000,
        message: { conversation: "sate kambing 10, nasi 2, totalnya 38rb" },
      },
    ],
  });

  // 1. All unread keys were marked as read via sock.readMessages
  assert.ok(readKeys.length >= 10, "Unread messages must be marked as read via sock.readMessages");

  // 2. All 10 valid expenses were recorded (and deleted one was ignored, edited one used 337rb)
  const recorded = db.getRecentExpenses(userId, 20);
  assert.equal(recorded.length, 10);
  const totalRecorded = recorded.reduce((s, e) => s + e.amount, 0);
  // 9k + 15k + 60k + 337k + 25k + 55k + 13k + 5k + 35k + 38k = 592.000
  assert.equal(totalRecorded, 592000);

  // 3. Sent a consolidated summary reply for the batch instead of 10 separate spam messages
  assert.equal(sentMessages.length, 1);
  assert.ok(sentMessages[0].content.text.includes("Rp592.000"));
  assert.ok(sentMessages[0].content.text.includes("ayam paha atas: *Rp9.000*"));
  assert.ok(sentMessages[0].content.text.includes("langganan: *Rp337.000*"));
  assert.ok(sentMessages[0].content.text.includes("sate kambing 10, nasi 2: *Rp38.000*"));
});

test("Router converts mistaken expense to income when user sends correction ('loh, uang masuk itu')", async () => {
  const prevOwner = process.env.OWNER_NUMBER;
  const prevMode = process.env.OWNER_ONLY_MODE;
  process.env.OWNER_NUMBER = "628111222333";
  process.env.OWNER_ONLY_MODE = "false";

  try {
    const db = new Database(":memory:");
    const userId = "mobile-owner";
    const chatId = "628111222333@s.whatsapp.net";
    db.setUserWeeklyBudget(userId, 500000);

    let upsertHandler: ((arg: any) => Promise<void>) | null = null;
    const sentMessages: Array<{ jid: string; content: any }> = [];

    const mockSock = {
      user: { id: "628999888777:1@s.whatsapp.net" },
      ev: {
        on: (event: string, cb: any) => {
          if (event === "messages.upsert") upsertHandler = cb;
        },
      },
      readMessages: async () => {},
      sendMessage: async (jid: string, content: any) => {
        sentMessages.push({ jid, content });
      },
      sendPresenceUpdate: async () => {},
    } as unknown as WASocket;

    setupRouter(mockSock, db);

    // 1. Suppose an erroneous expense "uang masuk" was recorded earlier
    db.addExpense(userId, 100000, "uang masuk", "jajan", "2026-10-27");
    assert.equal(db.getRecentExpenses(userId, 5).length, 1);
    assert.equal(db.getRecentIncomes(userId, 5).length, 0);

    // 2. User says: "loh, uang masuk itu"
    await upsertHandler!({
      type: "notify",
      messages: [
        {
          key: { remoteJid: chatId, fromMe: false, id: "msg-correct-1" },
          messageTimestamp: Math.floor(Date.now() / 1000),
          message: { conversation: "loh, uang masuk itu" },
        },
      ],
    });

    // Expense should be deleted and income recorded
    assert.equal(db.getRecentExpenses(userId, 5).length, 0);
    const incomes = db.getRecentIncomes(userId, 5);
    assert.equal(incomes.length, 1);
    assert.equal(incomes[0].amount, 100000);
    assert.ok(sentMessages.length > 0);
    assert.ok(sentMessages[sentMessages.length - 1].content.text.includes("Uang Masuk"));
  } finally {
    if (prevOwner === undefined) delete process.env.OWNER_NUMBER;
    else process.env.OWNER_NUMBER = prevOwner;
    if (prevMode === undefined) delete process.env.OWNER_ONLY_MODE;
    else process.env.OWNER_ONLY_MODE = prevMode;
  }
});
