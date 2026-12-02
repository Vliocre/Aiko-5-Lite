import test from "node:test";
import assert from "node:assert/strict";
import { Database } from "../src/db/database";
import {
  detectLotusMemoryIntent,
  retrieveRelevantMemories,
  formatLotusMemoriesForPrompt,
  updateWorkingMemory,
  getWorkingMemory,
} from "../src/ai/lotus-memory";
import {
  determineStage,
  processRelationshipUpdate,
  formatRelationshipForPrompt,
  STAGES,
} from "../src/ai/relationship-engine";
import {
  searchMemories,
  detectAndResolveContradictions,
  generateWeeklyRecap,
} from "../src/ai/reflection-engine";
import {
  evaluateProactiveFollowup,
  markProactivePingSent,
} from "../src/ai/emergent-behavior";
import { buildSystemPrompt } from "../src/ai/deepseek";

test("Phase 1: Lotus Memory Engine categorizes 4 types of memories and supports dynamic retrieval", () => {
  const db = new Database(":memory:");
  const user = "628999@s.whatsapp.net";

  // 1. Semantic memory
  const id1 = db.addLotusMemory({
    userId: user,
    fact: "Pengguna suka kopi latte tanpa gula",
    category: "preference",
    memoryType: "semantic",
    importance: 3,
  });

  // 2. Episodic memory
  const id2 = db.addLotusMemory({
    userId: user,
    fact: "Pengguna bercerita proyek game RPG indie-nya kena bug crash kemarin",
    category: "work_project",
    memoryType: "episodic",
    importance: 4,
    emotionalTone: "negative",
    eventTime: "2026-10-25",
  });

  // 3. Relationship memory
  const id3 = db.addLotusMemory({
    userId: user,
    fact: "Pengguna berjanji bakal tidur sebelum jam 11 malam",
    category: "promise",
    memoryType: "relationship",
    importance: 4,
    emotionalTone: "positive",
  });

  // 4. Working memory
  updateWorkingMemory(user, "Sedang diskusi tentang game RPG dan bug", "game_bug_chat");
  const working = getWorkingMemory(user);
  assert.ok(working);
  assert.equal(working.activeTopic, "Sedang diskusi tentang game RPG dan bug");

  // Verify memory retrieval and scoring
  const retrieval = retrieveRelevantMemories(db, user, "gimana kabar game rpg kemarin?", {
    maxTotal: 5,
  });

  assert.ok(retrieval.allRetrieved.length >= 1);
  // Episodic memory about game should be prioritized due to keyword match 'game'
  assert.equal(retrieval.episodic[0].id, id2);
  assert.equal(retrieval.semantic[0].id, id1);
  assert.equal(retrieval.relationship[0].id, id3);

  // Verify prompt formatting
  const formatted = formatLotusMemoriesForPrompt(retrieval);
  assert.ok(formatted.includes("LOTUS MEMORY ENGINE"));
  assert.ok(formatted.includes("Ingatan Semantik"));
  assert.ok(formatted.includes("Ingatan Episodik"));
  assert.ok(formatted.includes("Ingatan Relasi"));
  assert.ok(formatted.includes("Working Memory"));
  assert.ok(formatted.includes("kopi latte tanpa gula"));
  assert.ok(formatted.includes("game RPG"));
});

test("Phase 2: Relationship State Engine manages stages, separates mood from bond, and tracks conflict lifecycle", () => {
  const db = new Database(":memory:");
  const user = "628999@s.whatsapp.net";

  // Initial relationship state
  const initialRel = db.getRelationshipState(user);
  assert.equal(initialRel.stage, "friend");
  assert.equal(initialRel.activeConflictStatus, "none");

  // Determine stage progression
  assert.equal(determineStage(10, 10, 20).stage, "stranger");
  assert.equal(determineStage(30, 30, 30).stage, "acquaintance");
  assert.equal(determineStage(55, 55, 50).stage, "friend");
  assert.equal(determineStage(75, 75, 70).stage, "close");
  assert.equal(determineStage(95, 95, 90).stage, "soulmate");

  // Provocation triggers active conflict
  const mood = db.getMoodState();
  const conflictResult = processRelationshipUpdate(db, user, "Aiko kamu nyebelin banget sih, benci deh", mood);
  assert.equal(conflictResult.conflictChanged, true);
  assert.equal(conflictResult.state.activeConflictStatus, "active");

  // Prompt formatting reflects active conflict without destroying long-term bond
  const promptConflict = formatRelationshipForPrompt(conflictResult.state, mood);
  assert.ok(promptConflict.includes("RELATIONSHIP STATE ENGINE"));
  assert.ok(promptConflict.includes("[KONFLIK AKTIF]"));
  assert.ok(promptConflict.includes("IKATAN JANGKA PANJANG"));

  // Apology resolves conflict and records resolution memory
  const apologyResult = processRelationshipUpdate(db, user, "Maafin aku ya sayang, tadi aku khilaf dan capek", mood);
  assert.equal(apologyResult.conflictChanged, true);
  assert.equal(apologyResult.state.activeConflictStatus, "resolved");

  const promptResolved = formatRelationshipForPrompt(apologyResult.state, mood);
  assert.ok(promptResolved.includes("[KONFLIK SELESAI]"));
  assert.ok(promptResolved.includes("JANGAN mengungkit-ungkit masalah itu lagi"));
});

test("Phase 3: Reflection Engine handles keyword search, contradiction detection, and weekly recap", () => {
  const db = new Database(":memory:");
  const user = "628999@s.whatsapp.net";

  db.addLotusMemory({
    userId: user,
    fact: "makanan favoritku adalah nasi goreng",
    category: "preference",
  });

  // Search memories
  const found = searchMemories(db, user, "nasi goreng");
  assert.equal(found.totalFound, 1);
  assert.ok(found.memories[0].fact.includes("nasi goreng"));

  // Contradiction detection: user changes favorite food
  const contradiction = detectAndResolveContradictions(
    db,
    user,
    "makanan favoritku sekarang ramen pedas",
    "preference",
  );
  assert.equal(contradiction.supersededIds.length, 1);

  // Older memory should now be superseded
  const oldMem = db.getMemories(user).find((m) => m.id === contradiction.supersededIds[0]);
  assert.equal(oldMem?.status, "superseded");

  // Weekly recap generation
  const recap = generateWeeklyRecap(db, user);
  assert.ok(recap.recapText.includes("Rekap Mingguan Hubungan Bersama Aiko"));
  assert.ok(recap.recapText.includes("Refleksi Aiko"));
});

test("Phase 5: Emergent Behavior evaluates proactive follow-ups with cooldown", () => {
  const db = new Database(":memory:");
  const user = "628999@s.whatsapp.net";

  // Create an episodic memory dated 2 days ago
  const twoDaysAgo = new Date(Date.now() - 2 * 24 * 3600 * 1000).toISOString().split("T")[0];
  db.addLotusMemory({
    userId: user,
    fact: "ujian skripsi bab 1",
    category: "work_project",
    memoryType: "episodic",
    importance: 4,
    eventTime: twoDaysAgo,
  });

  const evaluation = evaluateProactiveFollowup(db, user);
  assert.equal(evaluation.shouldInitiate, true);
  assert.equal(evaluation.reason, "episodic_followup");
  assert.ok(evaluation.suggestedPrompt?.includes("ujian skripsi bab 1"));

  // Mark proactive message sent
  markProactivePingSent(db, user);

  // Subsequent check immediately should be blocked by cooldown
  const immediateCheck = evaluateProactiveFollowup(db, user);
  assert.equal(immediateCheck.shouldInitiate, false);
});

test("Prompt Integration: buildSystemPrompt includes Honest Uncertainty and Version 3.9.9", () => {
  const db = new Database(":memory:");
  const user = "628999@s.whatsapp.net";
  const prompt = buildSystemPrompt(
    db.getPersonaConfig(),
    db.getMoodState(),
    true,
    new Date(),
    db.getMemories(user),
  );

  assert.ok(prompt.includes("AIKO 3.9.9 LOTUS"));
  assert.ok(prompt.includes("HONEST UNCERTAINTY PRINCIPLE"));
  assert.ok(prompt.includes("AKUI SECARA JUJUR bahwa kamu agak lupa atau kurang ingat detailnya"));
});

