import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { Database } from "../src/db/database";
import {
  triggerCharacterActivity,
  completeCharacterActivity,
  getCurrentActivity,
  formatActivityPromptContext,
  getActivityTypingDelay,
  activityTick,
  ACTIVITY_PRESETS,
} from "../src/bot/activity-engine";

function createTempDb(): { db: Database; cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aiko-test-act-"));
  const dbPath = path.join(dir, "test.db");
  const db = new Database(dbPath);
  return {
    db,
    cleanup: () => {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("ActivityEngine: default activity is standby at home", () => {
  const { db, cleanup } = createTempDb();
  try {
    const act = getCurrentActivity(db);
    assert.equal(act.title, "Santai di rumah / Standby");
    assert.equal(act.isOuting, false);
    assert.equal(act.slowResponse, false);
  } finally {
    cleanup();
  }
});

test("ActivityEngine: trigger preset main_sama_teman sets active outing and slow response", async () => {
  const { db, cleanup } = createTempDb();
  try {
    const sentMessages: string[] = [];
    const mockSock: any = {
      sendMessage: async (_jid: string, content: { text: string }) => {
        sentMessages.push(content.text);
        return { key: { id: "mock_1" } };
      },
    };

    const act = await triggerCharacterActivity(db, {
      presetKey: "main_sama_teman",
      targetReturnTimeStr: "12:00 WIB",
      sock: mockSock,
    });

    assert.equal(act.status, "active");
    assert.equal(act.isOuting, true);
    assert.equal(act.slowResponse, true);
    assert.equal(act.expectedReturnTimeStr, "12:00 WIB");
    assert.match(act.departureMessage, /12:00 WIB/);

    // DeepSeek prompt context formatting includes outing context
    const promptCtx = formatActivityPromptContext(db);
    assert.match(promptCtx, /STATUS KEGIATAN NYATA SAAT INI/);
    assert.match(promptCtx, /Main bersama temannya/);
    assert.match(promptCtx, /12:00 WIB/);

    // Typing delay is positive when slow response
    const delay = getActivityTypingDelay(db);
    assert.ok(delay >= 4000 && delay <= 8000);
  } finally {
    cleanup();
  }
});

test("ActivityEngine: complete activity sets completed status and sends return message", async () => {
  const { db, cleanup } = createTempDb();
  try {
    await triggerCharacterActivity(db, {
      presetKey: "belanja_minimarket",
      targetReturnTimeStr: "10:30 WIB",
    });

    const sentReturnMessages: string[] = [];
    const mockSock: any = {
      sendMessage: async (_jid: string, content: { text: string }) => {
        sentReturnMessages.push(content.text);
        return { key: { id: "mock_ret_1" } };
      },
    };

    const completed = await completeCharacterActivity(db, mockSock);
    assert.equal(completed.status, "completed");
    assert.equal(completed.returnNotified, true);
  } finally {
    cleanup();
  }
});

test("ActivityEngine: activityTick triggers completion when endTime is reached", async () => {
  const { db, cleanup } = createTempDb();
  try {
    const now = Date.now();
    await triggerCharacterActivity(db, {
      customTitle: "Beli boba di mall",
      durationMinutes: 10,
    });

    let broadcastFired = false;
    const mockBroadcast = (event: string) => {
      if (event === "activity_update") broadcastFired = true;
    };

    // Before endTime -> no completion
    await activityTick(db, () => null, mockBroadcast, now + 5 * 60 * 1000);
    assert.equal(broadcastFired, false);

    // After endTime -> completes activity
    await activityTick(db, () => null, mockBroadcast, now + 15 * 60 * 1000);
    assert.equal(broadcastFired, true);

    const cur = getCurrentActivity(db);
    assert.equal(cur.status, "completed");
  } finally {
    cleanup();
  }
});

