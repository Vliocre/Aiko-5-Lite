import { test } from "node:test";
import assert from "node:assert/strict";
import { WASocket } from "@whiskeysockets/baileys";
import { Database } from "../src/db/database";
import {
  DEFAULT_SCHEDULE,
  GroupScheduler,
  scheduleStatus,
  validateSchedule,
  openingStatus,
  scheduledAction,
} from "../src/bot/group-schedule";

function fixture() {
  const db = new Database(":memory:");
  db.updateGroupSettings("test@g.us", { name: "Test group" });
  db.setSetting("schedule:test@g.us", { ...DEFAULT_SCHEDULE, enabled: true });
  const state = {
    admin: true,
    closed: false,
    closeCalls: 0,
    openCalls: 0,
    messages: [] as string[],
    failClose: false,
    failOpen: false,
    failSend: false,
  };
  const sock = {
    user: { id: "628111:4@s.whatsapp.net", lid: "999@lid" },
    groupMetadata: async () => ({
      announce: state.closed,
      participants: [{ id: "999@lid", admin: state.admin ? "admin" : null }],
    }),
    groupSettingUpdate: async (_id: string, setting: string) => {
      if (setting === 'not_announcement') {
        state.openCalls++;
        if (state.failOpen) throw new Error('Open failed');
        state.closed = false;
        return;
      }
      state.closeCalls++;
      if (state.failClose) throw new Error("Network failed");
      assert.equal(setting, "announcement");
      state.closed = true;
    },
    sendMessage: async (_id: string, payload: { text: string }) => {
      if (state.failSend) throw new Error("Send failed");
      state.messages.push(payload.text);
    },
  } as unknown as WASocket;
  return { db, state, sock, scheduler: new GroupScheduler(db, () => sock) };
}
const at = (hour: number, minute = 0) =>
  Date.UTC(2026, 9, 17, hour - 7, minute);

test("scheduled close waits until 22 WIB and sends one nightly message, including after scheduler restart", async () => {
  const { db, state, scheduler, sock } = fixture();
  try {
    await scheduler.tick(at(21, 59));
    assert.equal(state.closeCalls, 0);
    await Promise.all([scheduler.tick(at(22)), scheduler.tick(at(22))]);
    assert.equal(state.closeCalls, 1);
    assert.equal(state.messages.length, 1);
    assert.match(state.messages[0], /cuma admin/);
    assert.ok(!state.messages[0].includes("{quote}"));
    await new GroupScheduler(db, () => sock).tick(at(23));
    assert.equal(state.messages.length, 1);
    assert.equal(scheduleStatus(db, "test@g.us")?.notified, true);
    // A manual reopening is respected for the rest of the day.
    state.closed = false;
    await scheduler.tick(at(23, 30));
    assert.equal(state.closeCalls, 1);
    await scheduler.tick(at(22) + 86400000);
    assert.equal(state.closeCalls, 2);
  } finally {
    db.close();
  }
});

test("timezone, custom quote toggle and offline catch-up are applied", async () => {
  const { db, state, sock } = fixture();
  let connected = false;
  const scheduler = new GroupScheduler(db, () => (connected ? sock : null));
  try {
    db.setSetting("schedule:test@g.us", {
      ...DEFAULT_SCHEDULE,
      enabled: true,
      timezone: "Asia/Makassar",
      includeQuote: false,
      nightMessage: "selamat malam {quote}",
    });
    await scheduler.tick(at(22));
    assert.equal(state.closeCalls, 0);
    connected = true;
    await scheduler.tick(at(21)); // 22:00 WITA
    assert.equal(state.closeCalls, 1);
    assert.deepEqual(state.messages, ["selamat malam"]);
  } finally {
    db.close();
  }
});

test("missing admin permission and disabled moderation cannot close groups", async () => {
  const { db, state, scheduler } = fixture();
  try {
    state.admin = false;
    await scheduler.tick(at(22));
    assert.equal(state.closeCalls, 0);
    assert.match(scheduleStatus(db, "test@g.us")!.lastError!, /admin/);
    state.admin = true;
    await scheduler.tick(at(22, 1));
    assert.equal(state.closeCalls, 0);
    db.setSetting("features", { moderation: false });
    await scheduler.tick(at(22, 5));
    assert.equal(state.closeCalls, 0);
    db.setSetting("features", { moderation: true });
    await scheduler.tick(at(22, 10));
    assert.equal(state.closeCalls, 1);
  } finally {
    db.close();
  }
});

test("close failure never announces success and message failure resumes without closing twice", async () => {
  const { db, state, scheduler } = fixture();
  try {
    state.failClose = true;
    await scheduler.tick(at(22));
    assert.equal(state.messages.length, 0);
    assert.equal(scheduleStatus(db, "test@g.us")?.closed, false);
    state.failClose = false;
    state.failSend = true;
    await scheduler.tick(at(22, 5));
    assert.equal(state.closeCalls, 2);
    assert.equal(scheduleStatus(db, "test@g.us")?.closed, true);
    state.failSend = false;
    await scheduler.tick(at(22, 10));
    assert.equal(state.closeCalls, 2);
    assert.equal(state.messages.length, 1);
  } finally {
    db.close();
  }
});

test("disabled schedule never changes group permissions", async () => {
  const { db, state, scheduler } = fixture();
  try {
    db.setSetting("schedule:test@g.us", DEFAULT_SCHEDULE);
    await scheduler.tick(at(23));
    assert.equal(state.closeCalls, 0);
    assert.throws(() =>
      validateSchedule({ ...DEFAULT_SCHEDULE, closeTime: "25:00" }),
    );
    assert.throws(() => validateSchedule({ ...DEFAULT_SCHEDULE, openTime: '24:00' }));
    assert.throws(() => validateSchedule({ ...DEFAULT_SCHEDULE, enabled: true, openEnabled: true, openTime: '22:00' }));
    assert.throws(() =>
      validateSchedule({ ...DEFAULT_SCHEDULE, timezone: "Invalid/Zone" }),
    );
    assert.throws(() =>
      validateSchedule({ ...DEFAULT_SCHEDULE, nightMessage: "x".repeat(1001) }),
    );
  } finally {
    db.close();
  }
});

test('nightly close opens at 07:00 next morning once, including after restart', async () => {
  const { db, state, scheduler, sock } = fixture();
  db.setSetting('schedule:test@g.us', { ...DEFAULT_SCHEDULE, enabled: true, openEnabled: true });
  try {
    await scheduler.tick(at(22));
    await scheduler.tick(at(6, 59) + 86400000);
    assert.equal(state.closed, true); assert.equal(state.openCalls, 0);
    await scheduler.tick(at(7) + 86400000);
    assert.equal(state.closed, false); assert.equal(state.openCalls, 1);
    assert.equal(state.messages.length, 1);
    assert.equal(openingStatus(db, 'test@g.us')?.opened, true);
    await new GroupScheduler(db, () => sock).tick(at(8) + 86400000);
    assert.equal(state.openCalls, 1);
    state.closed = true; // Respect a subsequent manual closure.
    await scheduler.tick(at(9) + 86400000);
    assert.equal(state.closed, true); assert.equal(state.openCalls, 1);
  } finally { db.close(); }
});

test('restart after morning opening never replays a missed nightly closure or quote', async () => {
  const { db, state, scheduler } = fixture();
  db.setSetting('schedule:test@g.us', { ...DEFAULT_SCHEDULE, enabled: true, openEnabled: true, timezone: 'Asia/Makassar' });
  state.closed = true;
  try {
    await scheduler.tick(at(6)); // 07 WITA
    assert.equal(state.openCalls, 1); assert.equal(state.closeCalls, 0);
    assert.equal(state.messages.length, 0);
  } finally { db.close(); }
});

test('overnight and daytime quiet periods choose the latest scheduled action', () => {
  const overnight = { ...DEFAULT_SCHEDULE, enabled: true, openEnabled: true };
  assert.deepEqual(scheduledAction(overnight, at(3)), { action: 'close', date: '2026-10-16' });
  assert.deepEqual(scheduledAction(overnight, at(7)), { action: 'open', date: '2026-10-17' });
  const daytime = { ...overnight, closeTime: '12:00', openTime: '18:00' };
  assert.deepEqual(scheduledAction(daytime, at(10)), { action: 'open', date: '2026-10-16' });
  assert.equal(scheduledAction(daytime, at(13))?.action, 'close');
  assert.equal(scheduledAction(daytime, at(18))?.action, 'open');
});

test('opening has independent retries, admin checks, and can be enabled without nightly closure', async () => {
  const { db, state, scheduler } = fixture();
  db.setSetting('schedule:test@g.us', { ...DEFAULT_SCHEDULE, openEnabled: true });
  state.closed = true; state.admin = false;
  try {
    await scheduler.tick(at(6, 59)); assert.equal(openingStatus(db, 'test@g.us'), null);
    await scheduler.tick(at(7)); assert.match(openingStatus(db, 'test@g.us')!.lastError!, /admin/);
    state.admin = true; state.failOpen = true;
    await scheduler.tick(at(7, 5)); assert.equal(state.openCalls, 1);
    await scheduler.tick(at(7, 6)); assert.equal(state.openCalls, 1);
    state.failOpen = false;
    await scheduler.tick(at(7, 10)); assert.equal(state.openCalls, 2);
    assert.equal(state.closed, false); assert.equal(state.closeCalls, 0);
  } finally { db.close(); }
});

test("disabling a schedule during metadata loading cancels the pending close", async () => {
  const { db, state, scheduler, sock } = fixture();
  const metadata = sock.groupMetadata;
  sock.groupMetadata = async (id) => {
    db.setSetting("schedule:test@g.us", {
      ...DEFAULT_SCHEDULE,
      enabled: false,
    });
    return metadata(id);
  };
  try {
    await scheduler.tick(at(22));
    assert.equal(state.closeCalls, 0);
  } finally {
    db.close();
  }
});

test("an admin reopening after a failed nightly message cancels that message retry", async () => {
  const { db, state, scheduler } = fixture();
  try {
    state.failSend = true;
    await scheduler.tick(at(22));
    state.closed = false;
    state.failSend = false;
    await scheduler.tick(at(22, 5));
    assert.equal(state.closeCalls, 1);
    assert.equal(state.messages.length, 0);
    assert.match(scheduleStatus(db, "test@g.us")!.lastError!, /dibuka kembali/);
  } finally {
    db.close();
  }
});
