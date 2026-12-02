import { test } from "node:test";
import assert from "node:assert/strict";
import { Database } from "../src/db/database";
import { buildSystemPrompt } from "../src/ai/deepseek";

test("chat time uses WIB and advances the date at Jakarta midnight", () => {
  const db = new Database(":memory:");
  try {
    const promptAt = (iso: string) => buildSystemPrompt(
      db.getPersonaConfig(), db.getMoodState(), false, new Date(iso),
    );
    const before = promptAt("2026-12-31T16:59:59Z");
    assert.match(before, /Kamis, 31 Desember 2026/);
    assert.match(before, /23:59:59 WIB/);
    const after = promptAt("2026-12-31T17:00:00Z");
    assert.match(after, /Jumat, 1 Januari 2027/);
    assert.match(after, /00:00:00 WIB/);
  } finally {
    db.close();
  }
});
