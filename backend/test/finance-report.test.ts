import { test } from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { Database } from "../src/db/database";
import { detectExpenseReportIntent } from "../src/bot/finance";
import {
  buildExpenseReport,
  renderExpenseReportImages,
} from "../src/bot/finance-report";

// Wednesday 2026-10-28, 12:00 WIB; allowance every Saturday -> cycle 2026-10-24..2026-10-30
const NOW = new Date("2026-10-28T05:00:00.000Z");

function seed(db: Database, extra = 0): void {
  db.setUserWeeklyBudget("u", 700_000, "2026-10-24", 6);
  db.addExpense("u", 337_000, "bayar tagihan", "keperluan_mendadak", "2026-10-24");
  db.addExpense("u", 15_000, "warteg", "makan", "2026-10-25");
  db.addExpense("u", 9_000, "warteg", "makan", "2026-10-26");
  db.addExpense("u", 12_000, "warteg", "makan", "2026-10-27");
  db.addExpense("u", 5_000, "permen", "jajan", "2026-10-27");
  db.addExpense("u", 4_000, "minum", "jajan", "2026-10-28");
  db.addExpense("u", 9_999, "bulan lalu", "jajan", "2026-09-30");
  for (let i = 0; i < extra; i++) {
    db.addExpense("u", 10_000 + i, `item ${i}`, "jajan", "2026-10-26");
  }
}

test("expense report intent understands week/month table requests in chat", () => {
  assert.deepEqual(detectExpenseReportIntent("bikinin tabel pengeluaran minggu ini"), {
    periods: ["week"],
  });
  assert.deepEqual(detectExpenseReportIntent("kirim rekap keuangan bulan ini dong"), {
    periods: ["month"],
  });
  assert.deepEqual(detectExpenseReportIntent("tabel pengeluaran minggu ini dan bulan ini"), {
    periods: ["week", "month"],
  });
  assert.deepEqual(detectExpenseReportIntent("uangku bocor dimana ya"), { periods: ["week"] });
  assert.equal(detectExpenseReportIntent("aku beli tabel 30rb"), null);
  assert.equal(detectExpenseReportIntent("tabel perkalian"), null);
  assert.equal(detectExpenseReportIntent(".uang"), null);
});

test("weekly and monthly reports aggregate the right ranges and flag leaks", () => {
  const db = new Database(":memory:");
  seed(db);

  const week = buildExpenseReport(db, "u", "week", NOW);
  assert.equal(week.startDate, "2026-10-24");
  assert.equal(week.endDate, "2026-10-30");
  assert.equal(week.count, 6);
  assert.equal(week.total, 382_000);
  assert.equal(week.categories[0].category, "keperluan_mendadak");
  assert.ok(week.insights.some((i) => i.includes("bayar tagihan")));
  assert.ok(week.insights.some((i) => i.includes("warteg") && i.includes("3x")));

  const month = buildExpenseReport(db, "u", "month", NOW);
  assert.equal(month.startDate, "2026-10-01");
  assert.equal(month.endDate, "2026-10-31");
  assert.equal(month.count, 6);
  assert.equal(month.total, 382_000);
});

test("report renders one PNG when it fits and several PNGs when it does not", async () => {
  const small = new Database(":memory:");
  small.setUserWeeklyBudget("u", 700_000, "2026-10-24", 6);
  small.addExpense("u", 10_000, "satu", "makan", "2026-10-26");
  small.addExpense("u", 12_000, "dua", "makan", "2026-10-27");
  const one = await renderExpenseReportImages(buildExpenseReport(small, "u", "week", NOW));
  assert.equal(one.length, 1);

  const big = new Database(":memory:");
  seed(big, 20);
  const report = buildExpenseReport(big, "u", "week", NOW);
  assert.ok(report.count > 11);
  const images = await renderExpenseReportImages(report);
  assert.ok(images.length >= 2 && images.length <= 4);
  for (const img of images) {
    const meta = await sharp(img).metadata();
    assert.equal(meta.format, "png");
    assert.ok((meta.width ?? 0) > 800);
  }
});

