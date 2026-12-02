import assert from "node:assert/strict";
import { test } from "node:test";
import { Database } from "../src/db/database";
import { privateRoleplay } from "../src/bot/roleplay";

test("private roleplay resumes per user, preserves command routing and stops on request", async () => {
  const db = new Database(":memory:");
  try {
    const createHandler = () => privateRoleplay(db, async (_db, _user, story, input) =>
      [story.premise, story.turns.length, input].join(" | "));
    const replies: string[] = [];
    const send = async (text: string) => { replies.push(text); };
    await createHandler()("a", ".rp Kafe di Bandung", true, send);
    const handle = createHandler();
    assert.equal(await handle("b", "Halo", true, send), false);
    assert.equal(await handle("a", ".upd", true, send), false);
    await handle("a", "Aku pesan kopi", true, send);
    assert.equal(replies.at(-1), "Kafe di Bandung | 2 | Aku pesan kopi");
    await handle("a", ".rp Stasiun", true, send);
    assert.equal(replies.at(-1), "Stasiun | 0 | Mulai adegan pembuka.");
    await handle("a", ".rp off", false, send);
    assert.equal(await handle("a", "Hai", true, send), false);
  } finally {
    db.close();
  }
});
