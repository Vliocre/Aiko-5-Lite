import test from "node:test";
import assert from "node:assert/strict";
import { Database } from "../src/db/database";
import { parseNaturalReminder, formatWibDateTime } from "../src/bot/reminder-parser";
import { ReminderScheduler } from "../src/bot/reminder-scheduler";
import { WASocket } from "@whiskeysockets/baileys";

test("parseNaturalReminder handles relative and specific time formats", () => {
  const baseNow = new Date("2026-10-19T03:00:00.000Z"); // 10:00 WIB

  // Relative: 10 menit lagi
  const r1 = parseNaturalReminder("Aiko, ingatkan 10 menit lagi angkat jemuran", baseNow);
  assert.ok(r1);
  assert.equal(r1.message, "angkat jemuran");
  assert.equal(r1.dueTime, baseNow.getTime() + 10 * 60 * 1000);
  assert.ok(r1.dueDateStr.includes("WIB"));

  // Relative: 2 jam lagi
  const r2 = parseNaturalReminder("ingatkan aku 2 jam lagi minum vitamin", baseNow);
  assert.ok(r2);
  assert.equal(r2.message, "minum vitamin");
  assert.equal(r2.dueTime, baseNow.getTime() + 2 * 60 * 60 * 1000);

  // Pipe format
  const r3 = parseNaturalReminder("ingatkan 15 menit | cek oven", baseNow);
  assert.ok(r3);
  assert.equal(r3.message, "cek oven");

  // Specific: besok jam 7 pagi
  const r4 = parseNaturalReminder("Aiko, ingatkan besok jam 7 pagi ada meeting penting", baseNow);
  assert.ok(r4);
  assert.equal(r4.message, "meeting penting");
  assert.ok(r4.dueDateStr.includes("07:00 WIB"));

  // Specific: "Aiko, nanti jam 00.25 ingetin aku tugas agama"
  const r5 = parseNaturalReminder("Aiko, nanti jam 00.25 ingetin aku tugas agama", baseNow);
  assert.ok(r5);
  assert.equal(r5.message, "tugas agama");
  assert.ok(r5.dueDateStr.includes("00:25 WIB"));

  // Specific: "ingetin nanti jam 00.25 tugas agama"
  const r6 = parseNaturalReminder("ingetin nanti jam 00.25 tugas agama", baseNow);
  assert.ok(r6);
  assert.equal(r6.message, "tugas agama");
  assert.ok(r6.dueDateStr.includes("00:25 WIB"));

  // Unrelated text
  const r7 = parseNaturalReminder("halo aiko, lagi apa kamu?", baseNow);
  assert.equal(r7, null);
});

test("Database reminder operations: create, getDue, cancel, markCompleted", () => {
  const db = new Database(":memory:");
  const user = "628999@s.whatsapp.net";
  const now = 1700000000000;

  const id1 = db.createReminder(user, user, "Beli susu", now + 1000, "10:00 WIB");
  const id2 = db.createReminder(user, "group@g.us", "Meeting tim", now + 5000, "11:00 WIB");
  assert.ok(id1 > 0);
  assert.ok(id2 > id1);

  // Before due time
  let due = db.getDueReminders(now);
  assert.equal(due.length, 0);

  // When id1 is due
  due = db.getDueReminders(now + 2000);
  assert.equal(due.length, 1);
  assert.equal(due[0].id, id1);
  assert.equal(due[0].message, "Beli susu");

  // Mark completed
  db.markReminderCompleted(id1);
  due = db.getDueReminders(now + 2000);
  assert.equal(due.length, 0);

  // Cancel id2
  const cancelled = db.cancelReminder(user, id2);
  assert.equal(cancelled, true);

  const activeReminders = db.getUserReminders(user, true);
  assert.equal(activeReminders.length, 0);
});

test("ReminderScheduler sends due reminders and marks them completed", async () => {
  const db = new Database(":memory:");
  const user = "628999@s.whatsapp.net";
  const now = Date.now();

  const id = db.createReminder(user, user, "Kerjakan tugas coding", now - 1000, "08:00 WIB");

  const sent: { target: string; text: string }[] = [];
  const fakeSock = {
    sendMessage: async (target: string, content: { text: string }) => {
      sent.push({ target, text: content.text });
    },
  } as unknown as WASocket;

  const scheduler = new ReminderScheduler(db, () => fakeSock);
  const processed = await scheduler.tick(now);

  assert.equal(processed, 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].target, user);
  assert.ok(sent[0].text.includes("Kerjakan tugas coding"));

  // Verify it was marked completed
  const remainingDue = db.getDueReminders(now);
  assert.equal(remainingDue.length, 0);
});
