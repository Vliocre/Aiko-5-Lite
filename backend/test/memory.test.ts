import test from "node:test";
import assert from "node:assert/strict";
import { Database } from "../src/db/database";
import {
  detectMemoryIntent,
  formatMemoriesForPrompt,
  formatUserMemoryList,
  saveUserMemory,
} from "../src/ai/memory";
import { buildSystemPrompt } from "../src/ai/deepseek";

test("Database memory operations: add, get, delete, clear", () => {
  const db = new Database(":memory:");
  const user = "62812345678@s.whatsapp.net";

  const id1 = db.addMemory(user, "Makanan favorit: nasi goreng seafood", "preference");
  const id2 = db.addMemory(user, "Ulang tahun: 15 Mei", "birthday");
  const id3 = db.addMemory(user, "Hobi: main game dan ngoding", "hobby");

  assert.ok(id1 > 0);
  assert.ok(id2 > id1);
  assert.ok(id3 > id2);

  const memories = db.getMemories(user);
  assert.equal(memories.length, 3);
  assert.equal(memories[0].fact, "Hobi: main game dan ngoding");
  assert.equal(memories[1].fact, "Ulang tahun: 15 Mei");
  assert.equal(memories[2].fact, "Makanan favorit: nasi goreng seafood");

  const deleted = db.deleteMemory(user, id2);
  assert.equal(deleted, true);

  const remaining = db.getMemories(user);
  assert.equal(remaining.length, 2);
  assert.equal(remaining.some((m) => m.id === id2), false);

  const cleared = db.clearMemories(user);
  assert.equal(cleared, 2);
  assert.equal(db.getMemories(user).length, 0);
});

test("detectMemoryIntent recognizes Indonesian natural memory requests", () => {
  const r1 = detectMemoryIntent("Aiko, ingat ya aku suka makan ramen pedas");
  assert.equal(r1.isSave, true);
  assert.ok(r1.fact?.includes("ramen pedas"));

  const r2 = detectMemoryIntent("catat ya: hobi aku fotografi");
  assert.equal(r2.isSave, true);
  assert.ok(r2.fact?.includes("fotografi"));

  const r3 = detectMemoryIntent("ulang tahunku 15 Mei");
  assert.equal(r3.isSave, true);
  assert.ok(r3.fact?.includes("15 Mei"));

  const r4 = detectMemoryIntent("jangan lupa kalau aku alergi udang");
  assert.equal(r4.isSave, true);
  assert.ok(r4.fact?.includes("alergi udang"));

  const r5 = detectMemoryIntent("halo aiko apa kabar?");
  assert.equal(r5.isSave, false);

  const r6 = detectMemoryIntent(
    "kan aku dikirimin duit nya kemarin 650rb nah aku pake buat pecel sama admin ngambil duit",
  );
  assert.equal(r6.isSave, false);
});

test("formatMemoriesForPrompt injects memories into buildSystemPrompt", () => {
  const db = new Database(":memory:");
  const user = "628111@s.whatsapp.net";
  db.addMemory(user, "Suka kopi hitam tanpa gula");
  db.addMemory(user, "Ulang tahun tanggal 20 Desember");

  const memories = db.getMemories(user);
  const formatted = formatMemoriesForPrompt(memories);
  assert.ok(formatted.includes("CATATAN MEMORI JANGKA PANJANG"));
  assert.ok(formatted.includes("Suka kopi hitam tanpa gula"));
  assert.ok(formatted.includes("Ulang tahun tanggal 20 Desember"));

  const prompt = buildSystemPrompt(
    db.getPersonaConfig(),
    db.getMoodState(),
    true,
    new Date(),
    memories,
  );
  assert.ok(prompt.includes("CATATAN MEMORI JANGKA PANJANG TENTANG PENGIRIM"));
  assert.ok(prompt.includes("Suka kopi hitam tanpa gula"));
});

test("formatUserMemoryList displays list and empty state", () => {
  const empty = formatUserMemoryList([]);
  assert.ok(empty.includes("belum punya catatan memori"));

  const filled = formatUserMemoryList([
    {
      id: 1,
      userId: "user",
      category: "general",
      fact: "Suka es teh manis",
      createdAt: "",
    },
  ]);
  assert.ok(filled.includes("Catatan Memori Aiko tentang Kamu"));
  assert.ok(filled.includes("[ID: 1] Suka es teh manis"));
});

test("detectExpenseIntent detects moving logged expenses to yesterday", async () => {
  const { detectExpenseIntent } = await import("../src/bot/finance");
  const m1 = detectExpenseIntent(
    "oh iya yang pecel bebek sama admin ngambil duit itu yang kemarin",
  );
  assert.equal(m1?.type, "move_expense_date");
  assert.deepEqual(m1?.targetQueries, ["pecel bebek", "admin ngambil duit"]);

  const m2 = detectExpenseIntent(
    "kan aku dikirimin duit nya kemarin 650rb nah aku pake buat pecel sama admin ngambil duit",
  );
  assert.equal(m2?.type, "move_expense_date");
  assert.deepEqual(m2?.targetQueries, ["pecel", "admin ngambil duit"]);
});

