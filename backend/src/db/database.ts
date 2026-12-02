import DatabaseConstructor, {
  Database as SqliteDatabase,
} from "better-sqlite3";
import path from "path";
import fs from "fs";
import { naturalTones } from '../ai/style';
import {
  BotMoodState,
  ExpressionType,
  GroupSettings,
  GroupTokenUsage,
  PersonaConfig,
  PersonalityType,
  ReminderRecord,
  TokenUsageLog,
  UserMemory,
  UserProfile,
  UserProfileRole,
  UserMoodEntry,
  WarnRecord,
  HomeworkRecord,
  UserBudgetRecord,
  ExpenseRecord,
  IncomeRecord,
  WishlistRecord,
  MemoryType,
  MemoryStatus,
  EmotionalTone,
  RelationshipStage,
  ConflictStatus,
  RelationshipMilestone,
  RelationshipState,
  GroupMemberActivityRecord,
  GroupAwardRecord,
  DagetCampaignRecord,
  DagetClaimRecord,
  DagetClaimAttempt,
  GroupDailyQuotaUsage,
  GroupMotwBonusSummary,
  GroupQuotaKind,
  GroupQuotaConsumeResult,
} from "./types";

const VALID_EXPRESSIONS: ExpressionType[] = [
  "happy",
  "pout",
  "blush",
  "angry",
  "neutral",
];
const VALID_PERSONALITIES: PersonalityType[] = [
  "tsundere",
  "kuudere",
  "genki",
  "deredere",
  "yandere",
];

const DEFAULT_MOOD_STATE: BotMoodState = {
  affection: 60,
  mood: 10,
  energy: 85,
  expression: "neutral",
  personality: "tsundere",
};

const DEFAULT_PERSONA_CONFIG: PersonaConfig = {
  tsundereWeight: 45,
  deredereWeight: 35,
  kuudereWeight: 15,
  yandereWeight: 5,
  toneOfVoice: ['casual', 'warm', 'playful'],
  memoryLength: 10,
};

export class Database {
  private db: SqliteDatabase;

  constructor(dbPath?: string) {
    const resolvedPath = dbPath || path.resolve(process.cwd(), "aiko.db");
    if (resolvedPath !== ":memory:") {
      const dbDir = path.dirname(resolvedPath);
      if (!fs.existsSync(dbDir)) {
        fs.mkdirSync(dbDir, { recursive: true });
      }
    }

    this.db = new DatabaseConstructor(resolvedPath);
    if (resolvedPath !== ":memory:") {
      this.db.pragma("journal_mode = WAL");
    }
    this.createTables();
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS conversation_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT, chat_key TEXT NOT NULL,
        role TEXT NOT NULL, content TEXT NOT NULL, timestamp TEXT DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS history_chat_idx ON conversation_history(chat_key, id);
      CREATE TABLE IF NOT EXISTS mood_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT, reason TEXT NOT NULL,
        mood INTEGER NOT NULL, affection INTEGER NOT NULL, energy INTEGER NOT NULL,
        timestamp TEXT DEFAULT CURRENT_TIMESTAMP
      );
    `);
  }

  private createTables(): void {
    const schemas = [
      `CREATE TABLE IF NOT EXISTS mood_state (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        affection INTEGER NOT NULL DEFAULT 60,
        mood INTEGER NOT NULL DEFAULT 10,
        energy INTEGER NOT NULL DEFAULT 85,
        expression TEXT NOT NULL DEFAULT 'neutral',
        personality TEXT NOT NULL DEFAULT 'tsundere',
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );`,
      `CREATE TABLE IF NOT EXISTS warn_records (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL,
        group_id TEXT NOT NULL,
        warn_count INTEGER NOT NULL DEFAULT 0,
        last_warn_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(user_id, group_id)
      );`,
      `CREATE TABLE IF NOT EXISTS group_settings (
        group_id TEXT PRIMARY KEY,
        name TEXT NOT NULL DEFAULT '',
        ai_chat_enabled INTEGER NOT NULL DEFAULT 1,
        sticker_enabled INTEGER NOT NULL DEFAULT 1,
        moderation_enabled INTEGER NOT NULL DEFAULT 1,
        personality_mode TEXT NOT NULL DEFAULT 'tsundere',
        member_count INTEGER NOT NULL DEFAULT 0,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );`,
      `CREATE TABLE IF NOT EXISTS token_usage (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        group_id TEXT,
        user_id TEXT NOT NULL,
        tokens_used INTEGER NOT NULL,
        timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
      );`,
      `CREATE TABLE IF NOT EXISTS persona_config (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        tsundere_weight REAL NOT NULL DEFAULT 45,
        deredere_weight REAL NOT NULL DEFAULT 35,
        kuudere_weight REAL NOT NULL DEFAULT 15,
        yandere_weight REAL NOT NULL DEFAULT 5,
        tone_of_voice TEXT NOT NULL DEFAULT '["casual","warm","playful"]',
        memory_length INTEGER NOT NULL DEFAULT 10,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );`,
      `CREATE TABLE IF NOT EXISTS message_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        group_id TEXT,
        user_id TEXT NOT NULL,
        timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
      );`,
      `CREATE TABLE IF NOT EXISTS user_memories (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT 'general',
        fact TEXT NOT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );`,
      `CREATE INDEX IF NOT EXISTS idx_user_memories_user ON user_memories(user_id);`,
      `CREATE TABLE IF NOT EXISTS reminders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL,
        target_chat_id TEXT NOT NULL,
        message TEXT NOT NULL,
        due_time INTEGER NOT NULL,
        due_date_str TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );`,
      `CREATE INDEX IF NOT EXISTS idx_reminders_status_due ON reminders(status, due_time);`,
      `CREATE TABLE IF NOT EXISTS user_mood_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL,
        mood_label TEXT NOT NULL,
        mood_score INTEGER NOT NULL DEFAULT 3,
        note TEXT NOT NULL DEFAULT '',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );`,
      `CREATE INDEX IF NOT EXISTS idx_user_mood_logs_user ON user_mood_logs(user_id, created_at);`,
      `CREATE TABLE IF NOT EXISTS homework_tasks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL,
        title TEXT NOT NULL,
        subject TEXT NOT NULL DEFAULT 'Umum',
        deadline_time INTEGER,
        deadline_str TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'pending',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        completed_at DATETIME
      );`,
      `CREATE INDEX IF NOT EXISTS idx_homework_user_status ON homework_tasks(user_id, status);`,
      `CREATE TABLE IF NOT EXISTS user_budgets (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL UNIQUE,
        weekly_budget INTEGER NOT NULL,
        week_start_date TEXT NOT NULL,
        allowance_day INTEGER NOT NULL DEFAULT 0,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );`,
      `CREATE TABLE IF NOT EXISTS income_records (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL,
        amount INTEGER NOT NULL,
        description TEXT NOT NULL DEFAULT 'Uang Saku / Pemasukan',
        date TEXT NOT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );`,
      `CREATE INDEX IF NOT EXISTS idx_incomes_user_date ON income_records(user_id, date);`,
      `CREATE TABLE IF NOT EXISTS expense_records (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL,
        amount INTEGER NOT NULL,
        description TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT 'jajan',
        date TEXT NOT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );`,
      `CREATE INDEX IF NOT EXISTS idx_expenses_user_date ON expense_records(user_id, date);`,
      `CREATE TABLE IF NOT EXISTS wishlist_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL,
        title TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT 'aktivitas',
        status TEXT NOT NULL DEFAULT 'pending',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        completed_at DATETIME
      );`,
      `CREATE INDEX IF NOT EXISTS idx_wishlist_user_status ON wishlist_items(user_id, status);`,
      `CREATE TABLE IF NOT EXISTS relationship_state (
        user_id TEXT PRIMARY KEY,
        stage TEXT NOT NULL DEFAULT 'friend',
        stage_level INTEGER NOT NULL DEFAULT 3,
        trust_score INTEGER NOT NULL DEFAULT 50,
        long_term_bond INTEGER NOT NULL DEFAULT 50,
        active_conflict_status TEXT NOT NULL DEFAULT 'none',
        active_conflict_topic TEXT,
        last_apology_at TEXT,
        milestones TEXT NOT NULL DEFAULT '[]',
        weekly_recap TEXT,
        last_proactive_ping_at TEXT,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );`,
      `CREATE TABLE IF NOT EXISTS model_benchmark_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        started_at TEXT NOT NULL,
        completed_at TEXT NOT NULL,
        trigger_reason TEXT NOT NULL,
        fingerprint TEXT NOT NULL,
        provider_model TEXT NOT NULL,
        tier TEXT NOT NULL DEFAULT 'normal',
        duration_ms INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'completed',
        summary_json TEXT NOT NULL
      );`,
      `CREATE INDEX IF NOT EXISTS idx_model_benchmark_completed ON model_benchmark_runs(completed_at DESC);`,
      `CREATE TABLE IF NOT EXISTS user_profiles (
        user_key TEXT PRIMARY KEY,
        group_id TEXT,
        raw_user_id TEXT NOT NULL,
        remembered_name TEXT,
        push_name TEXT,
        role TEXT NOT NULL DEFAULT 'member',
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );`,
      `CREATE INDEX IF NOT EXISTS idx_user_profiles_group ON user_profiles(group_id, updated_at DESC);`,
      `CREATE TABLE IF NOT EXISTS group_member_activity (
        group_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        display_name TEXT NOT NULL DEFAULT 'Member',
        is_admin INTEGER NOT NULL DEFAULT 0,
        total_points INTEGER NOT NULL DEFAULT 0,
        weekly_points INTEGER NOT NULL DEFAULT 0,
        monthly_points INTEGER NOT NULL DEFAULT 0,
        total_messages INTEGER NOT NULL DEFAULT 0,
        weekly_messages INTEGER NOT NULL DEFAULT 0,
        monthly_messages INTEGER NOT NULL DEFAULT 0,
        current_streak INTEGER NOT NULL DEFAULT 0,
        best_streak INTEGER NOT NULL DEFAULT 0,
        last_active_date TEXT,
        last_point_at INTEGER NOT NULL DEFAULT 0,
        motw_wins INTEGER NOT NULL DEFAULT 0,
        motm_wins INTEGER NOT NULL DEFAULT 0,
        week_key TEXT NOT NULL DEFAULT '',
        month_key TEXT NOT NULL DEFAULT '',
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (group_id, user_id)
      );`,
      `CREATE INDEX IF NOT EXISTS idx_gma_week ON group_member_activity(group_id, is_admin, week_key, weekly_points DESC);`,
      `CREATE INDEX IF NOT EXISTS idx_gma_month ON group_member_activity(group_id, is_admin, month_key, monthly_points DESC);`,
      `CREATE INDEX IF NOT EXISTS idx_gma_total ON group_member_activity(group_id, is_admin, total_points DESC);`,
      `CREATE TABLE IF NOT EXISTS group_awards_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        group_id TEXT NOT NULL,
        award_type TEXT NOT NULL,
        period_key TEXT NOT NULL,
        winner_user_id TEXT NOT NULL,
        winner_name TEXT NOT NULL,
        points INTEGER NOT NULL DEFAULT 0,
        runner_ups TEXT,
        announced_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(group_id, award_type, period_key)
      );`,
      `CREATE INDEX IF NOT EXISTS idx_group_awards_lookup ON group_awards_history(group_id, award_type, announced_at DESC);`,
      `CREATE TABLE IF NOT EXISTS daget_campaigns (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        group_id TEXT,
        title TEXT NOT NULL DEFAULT 'Dana Kaget',
        links_json TEXT NOT NULL,
        max_slots INTEGER NOT NULL,
        claimed_count INTEGER NOT NULL DEFAULT 0,
        active INTEGER NOT NULL DEFAULT 1,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );`,
      `CREATE INDEX IF NOT EXISTS idx_daget_active ON daget_campaigns(active, group_id, id DESC);`,
      `CREATE TABLE IF NOT EXISTS daget_claims (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        campaign_id INTEGER NOT NULL,
        group_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        user_name TEXT NOT NULL,
        slot_number INTEGER NOT NULL,
        link_sent TEXT NOT NULL,
        claimed_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(campaign_id, user_id)
      );`,
      `CREATE INDEX IF NOT EXISTS idx_daget_claims_campaign ON daget_claims(campaign_id, slot_number ASC);`,
      `CREATE TABLE IF NOT EXISTS lid_phone_map (
        lid TEXT PRIMARY KEY,
        phone_jid TEXT NOT NULL,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );`,
      `CREATE INDEX IF NOT EXISTS idx_lid_phone_map_phone ON lid_phone_map(phone_jid);`,
      `CREATE TABLE IF NOT EXISTS whatsapp_contacts (
        jid TEXT PRIMARY KEY,
        display_name TEXT NOT NULL,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );`,
      `CREATE TABLE IF NOT EXISTS group_daily_quotas (
        group_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        date_key TEXT NOT NULL,
        ai_used INTEGER NOT NULL DEFAULT 0,
        media_used INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (group_id, user_id, date_key)
      );`,
      `CREATE TABLE IF NOT EXISTS group_motw_bonuses (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        group_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        remaining_uses INTEGER NOT NULL DEFAULT 5,
        granted_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        period_key TEXT NOT NULL,
        UNIQUE(group_id, user_id, period_key)
      );`,
      `CREATE INDEX IF NOT EXISTS idx_motw_bonuses_lookup ON group_motw_bonuses(group_id, user_id, expires_at);`,
    ];

    for (const sql of schemas) {
      this.db.exec(sql);
    }

    try {
      this.db.exec("ALTER TABLE user_budgets ADD COLUMN allowance_day INTEGER NOT NULL DEFAULT 0;");
    } catch {
      // Column already exists
    }

    const memoryCols = [
      "ALTER TABLE user_memories ADD COLUMN memory_type TEXT NOT NULL DEFAULT 'semantic';",
      "ALTER TABLE user_memories ADD COLUMN importance INTEGER NOT NULL DEFAULT 3;",
      "ALTER TABLE user_memories ADD COLUMN emotional_tone TEXT NOT NULL DEFAULT 'neutral';",
      "ALTER TABLE user_memories ADD COLUMN event_time TEXT;",
      "ALTER TABLE user_memories ADD COLUMN status TEXT NOT NULL DEFAULT 'active';",
      "ALTER TABLE user_memories ADD COLUMN metadata TEXT;",
      "ALTER TABLE user_memories ADD COLUMN last_recalled_at TEXT;",
      "ALTER TABLE user_memories ADD COLUMN recall_count INTEGER NOT NULL DEFAULT 0;",
    ];
    for (const colSql of memoryCols) {
      try {
        this.db.exec(colSql);
      } catch {
        // Column already exists
      }
    }

    // Seed mood_state row if missing
    const moodRow = this.db
      .prepare("SELECT id FROM mood_state WHERE id = 1")
      .get();
    if (!moodRow) {
      this.db
        .prepare(
          `INSERT INTO mood_state (id, affection, mood, energy, expression, personality)
         VALUES (1, @affection, @mood, @energy, @expression, @personality)`,
        )
        .run(DEFAULT_MOOD_STATE);
    }

    // Seed persona_config row if missing
    const personaRow = this.db
      .prepare("SELECT id FROM persona_config WHERE id = 1")
      .get();
    if (!personaRow) {
      this.db
        .prepare(
          `INSERT INTO persona_config (id, tsundere_weight, deredere_weight, kuudere_weight, yandere_weight, tone_of_voice, memory_length)
         VALUES (1, @tsundereWeight, @deredereWeight, @kuudereWeight, @yandereWeight, @toneOfVoice, @memoryLength)`,
        )
        .run({
          tsundereWeight: DEFAULT_PERSONA_CONFIG.tsundereWeight,
          deredereWeight: DEFAULT_PERSONA_CONFIG.deredereWeight,
          kuudereWeight: DEFAULT_PERSONA_CONFIG.kuudereWeight,
          yandereWeight: DEFAULT_PERSONA_CONFIG.yandereWeight,
          toneOfVoice: JSON.stringify(DEFAULT_PERSONA_CONFIG.toneOfVoice),
          memoryLength: DEFAULT_PERSONA_CONFIG.memoryLength,
        });
    }
  }

  // --- Mood State Methods ---

  public getMoodState(): BotMoodState {
    try {
      const row = this.db
        .prepare(
          "SELECT affection, mood, energy, expression, personality FROM mood_state WHERE id = 1",
        )
        .get() as
        | {
            affection: number;
            mood: number;
            energy: number;
            expression: string;
            personality: string;
          }
        | undefined;

      if (!row) {
        return { ...DEFAULT_MOOD_STATE };
      }

      return {
        affection: Math.max(0, Math.min(100, row.affection)),
        mood: Math.max(-50, Math.min(50, row.mood)),
        energy: Math.max(0, Math.min(100, row.energy)),
        expression: VALID_EXPRESSIONS.includes(row.expression as ExpressionType)
          ? (row.expression as ExpressionType)
          : "neutral",
        personality: VALID_PERSONALITIES.includes(
          row.personality as PersonalityType,
        )
          ? (row.personality as PersonalityType)
          : "tsundere",
      };
    } catch (error) {
      console.error("[DB] Failed to get mood state:", error);
      return { ...DEFAULT_MOOD_STATE };
    }
  }

  public updateMoodState(changes: Partial<BotMoodState>): BotMoodState {
    const current = this.getMoodState();

    const newAffection =
      changes.affection !== undefined
        ? Math.max(0, Math.min(100, Math.round(changes.affection)))
        : current.affection;

    const newMood =
      changes.mood !== undefined
        ? Math.max(-50, Math.min(50, Math.round(changes.mood)))
        : current.mood;

    const newEnergy =
      changes.energy !== undefined
        ? Math.max(0, Math.min(100, Math.round(changes.energy)))
        : current.energy;

    const newExpression =
      changes.expression && VALID_EXPRESSIONS.includes(changes.expression)
        ? changes.expression
        : current.expression;

    const newPersonality =
      changes.personality && VALID_PERSONALITIES.includes(changes.personality)
        ? changes.personality
        : current.personality;

    this.db
      .prepare(
        `UPDATE mood_state
       SET affection = @affection,
           mood = @mood,
           energy = @energy,
           expression = @expression,
           personality = @personality,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = 1`,
      )
      .run({
        affection: newAffection,
        mood: newMood,
        energy: newEnergy,
        expression: newExpression,
        personality: newPersonality,
      });

    return {
      affection: newAffection,
      mood: newMood,
      energy: newEnergy,
      expression: newExpression,
      personality: newPersonality,
    };
  }

  // --- Warn Records Methods ---

  public getWarnCount(userId: string, groupId: string): number {
    try {
      const row = this.db
        .prepare(
          "SELECT warn_count FROM warn_records WHERE user_id = ? AND group_id = ?",
        )
        .get(userId, groupId) as { warn_count: number } | undefined;

      return row ? row.warn_count : 0;
    } catch (error) {
      console.error("[DB] Failed to get warn count:", error);
      return 0;
    }
  }

  public incrementWarn(userId: string, groupId: string): number {
    try {
      const existing = this.getWarnCount(userId, groupId);
      const newCount = existing + 1;

      this.db
        .prepare(
          `INSERT INTO warn_records (user_id, group_id, warn_count, last_warn_at)
         VALUES (?, ?, ?, CURRENT_TIMESTAMP)
         ON CONFLICT(user_id, group_id) DO UPDATE SET
           warn_count = ?,
           last_warn_at = CURRENT_TIMESTAMP`,
        )
        .run(userId, groupId, newCount, newCount);

      return newCount;
    } catch (error) {
      console.error("[DB] Failed to increment warn count:", error);
      return 1;
    }
  }

  public resetWarn(userId: string, groupId: string): number {
    try {
      this.db
        .prepare(
          `UPDATE warn_records
         SET warn_count = 0,
             last_warn_at = CURRENT_TIMESTAMP
         WHERE user_id = ? AND group_id = ?`,
        )
        .run(userId, groupId);
      return 0;
    } catch (error) {
      console.error("[DB] Failed to reset warn count:", error);
      return 0;
    }
  }

  public decrementWarn(userId: string, groupId: string, amount = 1): number {
    try {
      const existing = this.getWarnCount(userId, groupId);
      const step = Number.isFinite(amount) && amount > 0 ? Math.floor(amount) : 1;
      const newCount = Math.max(0, existing - step);
      if (existing === 0) return 0;

      this.db
        .prepare(
          `UPDATE warn_records
         SET warn_count = ?,
             last_warn_at = CURRENT_TIMESTAMP
         WHERE user_id = ? AND group_id = ?`,
        )
        .run(newCount, userId, groupId);
      return newCount;
    } catch (error) {
      console.error("[DB] Failed to decrement warn count:", error);
      return this.getWarnCount(userId, groupId);
    }
  }

  // --- Per-User / Group Profile Methods ---

  public upsertUserProfile(input: {
    userKey: string;
    groupId?: string | null;
    rawUserId: string;
    rememberedName?: string | null;
    pushName?: string | null;
    role?: UserProfileRole;
  }): UserProfile {
    const existing = this.getUserProfile(input.userKey);
    const groupId = input.groupId !== undefined ? input.groupId : existing?.groupId ?? null;
    const rememberedName =
      input.rememberedName !== undefined && input.rememberedName !== null
        ? input.rememberedName.trim() || null
        : existing?.rememberedName ?? null;
    const pushName =
      input.pushName !== undefined && input.pushName !== null
        ? input.pushName.trim() || null
        : existing?.pushName ?? null;
    const role: UserProfileRole = input.role || existing?.role || "member";

    this.db
      .prepare(
        `INSERT INTO user_profiles (user_key, group_id, raw_user_id, remembered_name, push_name, role, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
         ON CONFLICT(user_key) DO UPDATE SET
           group_id = excluded.group_id,
           raw_user_id = excluded.raw_user_id,
           remembered_name = COALESCE(excluded.remembered_name, user_profiles.remembered_name),
           push_name = COALESCE(excluded.push_name, user_profiles.push_name),
           role = excluded.role,
           updated_at = CURRENT_TIMESTAMP`,
      )
      .run(input.userKey, groupId, input.rawUserId, rememberedName, pushName, role);

    return this.getUserProfile(input.userKey)!;
  }

  public getUserProfile(userKey: string): UserProfile | null {
    const row = this.db
      .prepare(
        `SELECT
          user_key as userKey,
          group_id as groupId,
          raw_user_id as rawUserId,
          remembered_name as rememberedName,
          push_name as pushName,
          role,
          updated_at as updatedAt
         FROM user_profiles
         WHERE user_key = ?`,
      )
      .get(userKey) as UserProfile | undefined;
    return row || null;
  }

  public getGroupProfiles(groupId: string, limit = 30): UserProfile[] {
    return this.db
      .prepare(
        `SELECT
          user_key as userKey,
          group_id as groupId,
          raw_user_id as rawUserId,
          remembered_name as rememberedName,
          push_name as pushName,
          role,
          updated_at as updatedAt
         FROM user_profiles
         WHERE group_id = ?
         ORDER BY updated_at DESC
         LIMIT ?`,
      )
      .all(groupId, limit) as UserProfile[];
  }

  // --- Group Settings Methods ---

  public getGroupSettings(groupId: string): GroupSettings {
    try {
      const row = this.db
        .prepare(
          `SELECT group_id, name, ai_chat_enabled, sticker_enabled, moderation_enabled, personality_mode, member_count
         FROM group_settings WHERE group_id = ?`,
        )
        .get(groupId) as
        | {
            group_id: string;
            name: string;
            ai_chat_enabled: number;
            sticker_enabled: number;
            moderation_enabled: number;
            personality_mode: string;
            member_count: number;
          }
        | undefined;

      if (!row) {
        const defaultSettings: GroupSettings = {
          groupId,
          name: `Group ${groupId.replace(/@.+/, "")}`,
          aiChatEnabled: true,
          stickerEnabled: true,
          moderationEnabled: true,
          personalityMode: "tsundere",
          memberCount: 0,
        };

        this.db
          .prepare(
            `INSERT INTO group_settings (group_id, name, ai_chat_enabled, sticker_enabled, moderation_enabled, personality_mode, member_count)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            defaultSettings.groupId,
            defaultSettings.name,
            defaultSettings.aiChatEnabled ? 1 : 0,
            defaultSettings.stickerEnabled ? 1 : 0,
            defaultSettings.moderationEnabled ? 1 : 0,
            defaultSettings.personalityMode,
            defaultSettings.memberCount,
          );

        return defaultSettings;
      }

      return {
        groupId: row.group_id,
        name: row.name,
        aiChatEnabled: Boolean(row.ai_chat_enabled),
        stickerEnabled: Boolean(row.sticker_enabled),
        moderationEnabled: Boolean(row.moderation_enabled),
        personalityMode: row.personality_mode,
        memberCount: row.member_count,
      };
    } catch (error) {
      console.error("[DB] Failed to get group settings:", error);
      return {
        groupId,
        name: `Group ${groupId.replace(/@.+/, "")}`,
        aiChatEnabled: true,
        stickerEnabled: true,
        moderationEnabled: true,
        personalityMode: "tsundere",
        memberCount: 0,
      };
    }
  }

  public getAllGroups(): GroupSettings[] {
    try {
      const rows = this.db
        .prepare(
          `SELECT group_id, name, ai_chat_enabled, sticker_enabled, moderation_enabled, personality_mode, member_count
         FROM group_settings ORDER BY name ASC`,
        )
        .all() as Array<{
        group_id: string;
        name: string;
        ai_chat_enabled: number;
        sticker_enabled: number;
        moderation_enabled: number;
        personality_mode: string;
        member_count: number;
      }>;

      return rows.map((row) => ({
        groupId: row.group_id,
        name: row.name,
        aiChatEnabled: Boolean(row.ai_chat_enabled),
        stickerEnabled: Boolean(row.sticker_enabled),
        moderationEnabled: Boolean(row.moderation_enabled),
        personalityMode: row.personality_mode,
        memberCount: row.member_count,
      }));
    } catch (error) {
      console.error("[DB] Failed to get all groups:", error);
      return [];
    }
  }

  public reconcileGroups(
    groups: Pick<GroupSettings, "groupId" | "name" | "memberCount">[],
  ): void {
    this.db.transaction(() => {
      for (const group of groups)
        this.updateGroupSettings(group.groupId, group);
      const ids = new Set(groups.map((group) => group.groupId));
      for (const previous of this.getAllGroups()) {
        if (!ids.has(previous.groupId))
          this.db
            .prepare("DELETE FROM group_settings WHERE group_id = ?")
            .run(previous.groupId);
      }
    })();
  }

  public updateGroupSettings(
    groupId: string,
    settings: Partial<GroupSettings>,
  ): GroupSettings {
    const current = this.getGroupSettings(groupId);
    const updated: GroupSettings = {
      ...current,
      ...settings,
      groupId,
    };

    this.db
      .prepare(
        `INSERT INTO group_settings (group_id, name, ai_chat_enabled, sticker_enabled, moderation_enabled, personality_mode, member_count, updated_at)
       VALUES (@groupId, @name, @aiChatEnabled, @stickerEnabled, @moderationEnabled, @personalityMode, @memberCount, CURRENT_TIMESTAMP)
       ON CONFLICT(group_id) DO UPDATE SET
         name = @name,
         ai_chat_enabled = @aiChatEnabled,
         sticker_enabled = @stickerEnabled,
         moderation_enabled = @moderationEnabled,
         personality_mode = @personalityMode,
         member_count = @memberCount,
         updated_at = CURRENT_TIMESTAMP`,
      )
      .run({
        groupId: updated.groupId,
        name: updated.name,
        aiChatEnabled: updated.aiChatEnabled ? 1 : 0,
        stickerEnabled: updated.stickerEnabled ? 1 : 0,
        moderationEnabled: updated.moderationEnabled ? 1 : 0,
        personalityMode: updated.personalityMode,
        memberCount: updated.memberCount,
      });

    return updated;
  }

  // --- Token Usage Methods ---

  public logTokenUsage(
    groupId: string | null,
    userId: string,
    tokens: number,
  ): void {
    try {
      this.db
        .prepare(
          `INSERT INTO token_usage (group_id, user_id, tokens_used)
         VALUES (?, ?, ?)`,
        )
        .run(groupId, userId, tokens);
    } catch (error) {
      console.error("[DB] Failed to log token usage:", error);
    }
  }

  public getTotalTokensUsed(): number {
    try {
      const row = this.db
        .prepare("SELECT SUM(tokens_used) AS total FROM token_usage")
        .get() as { total: number | null } | undefined;

      return row?.total ?? 0;
    } catch (error) {
      console.error("[DB] Failed to get total tokens used:", error);
      return 0;
    }
  }

  public getTokenUsageByGroup(): GroupTokenUsage[] {
    try {
      const rows = this.db
        .prepare(
          `SELECT group_id AS groupId, SUM(tokens_used) AS totalTokens
         FROM token_usage
         GROUP BY group_id
         ORDER BY totalTokens DESC`,
        )
        .all() as Array<{ groupId: string | null; totalTokens: number }>;

      return rows.map((r) => ({
        groupId: r.groupId,
        totalTokens: r.totalTokens || 0,
      }));
    } catch (error) {
      console.error("[DB] Failed to get token usage by group:", error);
      return [];
    }
  }

  // --- Message Logs / Messages Today ---

  public logMessage(groupId: string | null, userId: string): void {
    try {
      this.db
        .prepare("INSERT INTO message_logs (group_id, user_id) VALUES (?, ?)")
        .run(groupId, userId);
    } catch (error) {
      console.error("[DB] Failed to log message:", error);
    }
  }

  public getMessagesToday(): number {
    try {
      const row = this.db
        .prepare(
          `SELECT COUNT(*) AS count
         FROM message_logs
         WHERE date(timestamp, '+7 hours') = date('now', '+7 hours')`,
        )
        .get() as { count: number } | undefined;

      return row?.count ?? 0;
    } catch (error) {
      console.error("[DB] Failed to count messages today:", error);
      return 0;
    }
  }

  // --- Persona Config Methods ---

  public getPersonaConfig(): PersonaConfig {
    try {
      const row = this.db
        .prepare(
          `SELECT tsundere_weight, deredere_weight, kuudere_weight, yandere_weight, tone_of_voice, memory_length
         FROM persona_config WHERE id = 1`,
        )
        .get() as
        | {
            tsundere_weight: number;
            deredere_weight: number;
            kuudere_weight: number;
            yandere_weight: number;
            tone_of_voice: string;
            memory_length: number;
          }
        | undefined;

      if (!row) {
        return { ...DEFAULT_PERSONA_CONFIG };
      }

      let parsedTone: string[] = DEFAULT_PERSONA_CONFIG.toneOfVoice;
      try {
        parsedTone = JSON.parse(row.tone_of_voice);
      } catch {
        parsedTone = DEFAULT_PERSONA_CONFIG.toneOfVoice;
      }

      return {
        tsundereWeight: row.tsundere_weight,
        deredereWeight: row.deredere_weight,
        kuudereWeight: row.kuudere_weight,
        yandereWeight: row.yandere_weight,
        toneOfVoice: naturalTones(Array.isArray(parsedTone) ? parsedTone : DEFAULT_PERSONA_CONFIG.toneOfVoice),
        memoryLength: row.memory_length || 10,
      };
    } catch (error) {
      console.error("[DB] Failed to get persona config:", error);
      return { ...DEFAULT_PERSONA_CONFIG };
    }
  }

  public updatePersonaConfig(config: Partial<PersonaConfig>): PersonaConfig {
    const current = this.getPersonaConfig();
    const updated: PersonaConfig = {
      tsundereWeight:
        config.tsundereWeight !== undefined
          ? config.tsundereWeight
          : current.tsundereWeight,
      deredereWeight:
        config.deredereWeight !== undefined
          ? config.deredereWeight
          : current.deredereWeight,
      kuudereWeight:
        config.kuudereWeight !== undefined
          ? config.kuudereWeight
          : current.kuudereWeight,
      yandereWeight:
        config.yandereWeight !== undefined
          ? config.yandereWeight
          : current.yandereWeight,
      toneOfVoice: naturalTones(config.toneOfVoice !== undefined ? config.toneOfVoice : current.toneOfVoice),
      memoryLength:
        config.memoryLength !== undefined
          ? config.memoryLength
          : current.memoryLength,
    };

    this.db
      .prepare(
        `UPDATE persona_config
       SET tsundere_weight = @tsundereWeight,
           deredere_weight = @deredereWeight,
           kuudere_weight = @kuudereWeight,
           yandere_weight = @yandereWeight,
           tone_of_voice = @toneOfVoice,
           memory_length = @memoryLength,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = 1`,
      )
      .run({
        tsundereWeight: updated.tsundereWeight,
        deredereWeight: updated.deredereWeight,
        kuudereWeight: updated.kuudereWeight,
        yandereWeight: updated.yandereWeight,
        toneOfVoice: JSON.stringify(updated.toneOfVoice),
        memoryLength: updated.memoryLength,
      });

    return updated;
  }

  public getSetting<T>(key: string, fallback: T): T {
    const row = this.db
      .prepare("SELECT value FROM app_settings WHERE key = ?")
      .get(key) as { value: string } | undefined;
    return row ? (JSON.parse(row.value) as T) : fallback;
  }

  public setSetting(key: string, value: unknown): void {
    this.db
      .prepare(
        "INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(key, JSON.stringify(value));
  }

  public deleteSetting(key: string): void {
    this.db.prepare("DELETE FROM app_settings WHERE key = ?").run(key);
  }

  public getHistory(
    chatKey: string,
    limit = 20,
  ): { role: "user" | "assistant"; content: string }[] {
    const rows = this.db
      .prepare(
        "SELECT role, content FROM conversation_history WHERE chat_key = ? ORDER BY id DESC LIMIT ?",
      )
      .all(chatKey, limit) as { role: "user" | "assistant"; content: string }[];
    return rows.reverse();
  }

  public clearHistory(chatKey: string): void {
    this.db.prepare("DELETE FROM conversation_history WHERE chat_key = ?").run(chatKey);
  }

  public getRecentLogs() {
    return this.db.prepare("SELECT timestamp, user_id AS sender, group_id AS groupId FROM message_logs ORDER BY id DESC LIMIT 25").all();
  }

  public saveConversation(chatKey: string, user: string | null, reply: string): void {
    this.db.transaction(() => {
      const insert = this.db.prepare(
        "INSERT INTO conversation_history (chat_key, role, content) VALUES (?, ?, ?)",
      );
      if (user !== null) insert.run(chatKey, "user", user);
      insert.run(chatKey, "assistant", reply);
      this.db
        .prepare(
          "DELETE FROM conversation_history WHERE chat_key = ? AND id NOT IN (SELECT id FROM conversation_history WHERE chat_key = ? ORDER BY id DESC LIMIT 100)",
        )
        .run(chatKey, chatKey);
    })();
  }

  public recordMood(reason: string): void {
    const mood = this.getMoodState();
    this.db
      .prepare(
        "INSERT INTO mood_events (reason, mood, affection, energy) VALUES (?, ?, ?, ?)",
      )
      .run(reason, mood.mood, mood.affection, mood.energy);
    this.db
      .prepare(
        "DELETE FROM mood_events WHERE id NOT IN (SELECT id FROM mood_events ORDER BY id DESC LIMIT 100)",
      )
      .run();
  }

  public getMoodEvents() {
    return this.db
      .prepare("SELECT * FROM mood_events ORDER BY id DESC LIMIT 20")
      .all();
  }

  // --- Long-Term Memory (Lotus Memory Engine) Methods ---

  public addLotusMemory(options: {
    userId: string;
    fact: string;
    category?: string;
    memoryType?: MemoryType;
    importance?: number;
    emotionalTone?: EmotionalTone;
    eventTime?: string | null;
    status?: MemoryStatus;
    metadata?: string | null;
  }): number {
    const cleanFact = options.fact.trim();
    if (!cleanFact) throw new Error("Fakta memori tidak boleh kosong.");
    const stmt = this.db.prepare(
      `INSERT INTO user_memories (
        user_id, category, fact, memory_type, importance, emotional_tone, event_time, status, metadata
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const info = stmt.run(
      options.userId,
      options.category || "general",
      cleanFact,
      options.memoryType || "semantic",
      options.importance ?? 3,
      options.emotionalTone || "neutral",
      options.eventTime || null,
      options.status || "active",
      options.metadata || null,
    );
    return Number(info.lastInsertRowid);
  }

  public addMemory(
    userId: string,
    fact: string,
    category = "general",
    memoryType: MemoryType = "semantic",
    importance = 3,
    emotionalTone: EmotionalTone = "neutral",
    eventTime?: string | null,
  ): number {
    return this.addLotusMemory({
      userId,
      fact,
      category,
      memoryType,
      importance,
      emotionalTone,
      eventTime,
    });
  }

  public getMemories(userId: string, limit = 20): UserMemory[] {
    const rows = this.db
      .prepare(
        `SELECT 
          id, 
          user_id as userId, 
          category, 
          fact, 
          memory_type as memoryType,
          importance,
          emotional_tone as emotionalTone,
          event_time as eventTime,
          status,
          metadata,
          last_recalled_at as lastRecalledAt,
          recall_count as recallCount,
          created_at as createdAt 
        FROM user_memories 
        WHERE user_id = ? 
        ORDER BY id DESC LIMIT ?`,
      )
      .all(userId, limit) as UserMemory[];
    return rows;
  }

  public getLotusMemories(
    userId: string,
    filters?: {
      memoryType?: MemoryType;
      status?: MemoryStatus;
      category?: string;
      search?: string;
      limit?: number;
    },
  ): UserMemory[] {
    let sql = `SELECT 
      id, 
      user_id as userId, 
      category, 
      fact, 
      memory_type as memoryType,
      importance,
      emotional_tone as emotionalTone,
      event_time as eventTime,
      status,
      metadata,
      last_recalled_at as lastRecalledAt,
      recall_count as recallCount,
      created_at as createdAt 
    FROM user_memories 
    WHERE user_id = ?`;
    const params: any[] = [userId];

    if (filters?.memoryType) {
      sql += " AND memory_type = ?";
      params.push(filters.memoryType);
    }
    if (filters?.status) {
      sql += " AND status = ?";
      params.push(filters.status);
    }
    if (filters?.category) {
      sql += " AND category = ?";
      params.push(filters.category);
    }
    if (filters?.search) {
      sql += " AND fact LIKE ?";
      params.push(`%${filters.search}%`);
    }

    sql += " ORDER BY importance DESC, id DESC LIMIT ?";
    params.push(filters?.limit ?? 50);

    return this.db.prepare(sql).all(...params) as UserMemory[];
  }

  public updateMemory(
    userId: string,
    id: number,
    updates: {
      fact?: string;
      category?: string;
      memoryType?: MemoryType;
      importance?: number;
      emotionalTone?: EmotionalTone;
      status?: MemoryStatus;
      metadata?: string | null;
      eventTime?: string | null;
    },
  ): boolean {
    const fields: string[] = [];
    const values: any[] = [];

    if (updates.fact !== undefined) {
      fields.push("fact = ?");
      values.push(updates.fact.trim());
    }
    if (updates.category !== undefined) {
      fields.push("category = ?");
      values.push(updates.category);
    }
    if (updates.memoryType !== undefined) {
      fields.push("memory_type = ?");
      values.push(updates.memoryType);
    }
    if (updates.importance !== undefined) {
      fields.push("importance = ?");
      values.push(updates.importance);
    }
    if (updates.emotionalTone !== undefined) {
      fields.push("emotional_tone = ?");
      values.push(updates.emotionalTone);
    }
    if (updates.status !== undefined) {
      fields.push("status = ?");
      values.push(updates.status);
    }
    if (updates.metadata !== undefined) {
      fields.push("metadata = ?");
      values.push(updates.metadata);
    }
    if (updates.eventTime !== undefined) {
      fields.push("event_time = ?");
      values.push(updates.eventTime);
    }

    if (fields.length === 0) return false;

    fields.push("updated_at = CURRENT_TIMESTAMP");
    const sql = `UPDATE user_memories SET ${fields.join(", ")} WHERE user_id = ? AND id = ?`;
    values.push(userId, id);

    const info = this.db.prepare(sql).run(...values);
    return info.changes > 0;
  }

  public recordMemoryRecall(id: number): void {
    this.db
      .prepare(
        "UPDATE user_memories SET recall_count = recall_count + 1, last_recalled_at = CURRENT_TIMESTAMP WHERE id = ?",
      )
      .run(id);
  }

  public deleteMemory(userId: string, id: number): boolean {
    const info = this.db
      .prepare("DELETE FROM user_memories WHERE user_id = ? AND id = ?")
      .run(userId, id);
    return info.changes > 0;
  }

  public clearMemories(userId: string): number {
    const info = this.db
      .prepare("DELETE FROM user_memories WHERE user_id = ?")
      .run(userId);
    return info.changes;
  }

  // --- Relationship State Engine Methods ---

  public getRelationshipState(userId: string): RelationshipState {
    const row = this.db
      .prepare(
        `SELECT 
          user_id as userId, 
          stage, 
          stage_level as stageLevel, 
          trust_score as trustScore, 
          long_term_bond as longTermBond, 
          active_conflict_status as activeConflictStatus, 
          active_conflict_topic as activeConflictTopic, 
          last_apology_at as lastApologyAt, 
          milestones, 
          weekly_recap as weeklyRecap, 
          last_proactive_ping_at as lastProactivePingAt, 
          updated_at as updatedAt 
        FROM relationship_state WHERE user_id = ?`,
      )
      .get(userId) as any;

    if (!row) {
      const defaultState: RelationshipState = {
        userId,
        stage: "friend",
        stageLevel: 3,
        trustScore: 50,
        longTermBond: 50,
        activeConflictStatus: "none",
        activeConflictTopic: null,
        lastApologyAt: null,
        milestones: [],
        weeklyRecap: null,
        lastProactivePingAt: null,
        updatedAt: new Date().toISOString(),
      };
      this.db
        .prepare(
          `INSERT INTO relationship_state (
            user_id, stage, stage_level, trust_score, long_term_bond, active_conflict_status, active_conflict_topic, milestones
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          userId,
          defaultState.stage,
          defaultState.stageLevel,
          defaultState.trustScore,
          defaultState.longTermBond,
          defaultState.activeConflictStatus,
          defaultState.activeConflictTopic,
          JSON.stringify(defaultState.milestones),
        );
      return defaultState;
    }

    return {
      userId: row.userId,
      stage: row.stage,
      stageLevel: row.stageLevel,
      trustScore: row.trustScore,
      longTermBond: row.longTermBond,
      activeConflictStatus: row.activeConflictStatus,
      activeConflictTopic: row.activeConflictTopic,
      lastApologyAt: row.lastApologyAt,
      milestones: row.milestones ? JSON.parse(row.milestones) : [],
      weeklyRecap: row.weeklyRecap,
      lastProactivePingAt: row.lastProactivePingAt,
      updatedAt: row.updatedAt,
    };
  }

  public saveRelationshipState(
    userId: string,
    state: Partial<RelationshipState>,
  ): RelationshipState {
    const current = this.getRelationshipState(userId);
    const updated: RelationshipState = {
      ...current,
      ...state,
      updatedAt: new Date().toISOString(),
    };

    this.db
      .prepare(
        `INSERT INTO relationship_state (
          user_id, stage, stage_level, trust_score, long_term_bond, 
          active_conflict_status, active_conflict_topic, last_apology_at, 
          milestones, weekly_recap, last_proactive_ping_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(user_id) DO UPDATE SET
          stage = excluded.stage,
          stage_level = excluded.stage_level,
          trust_score = excluded.trust_score,
          long_term_bond = excluded.long_term_bond,
          active_conflict_status = excluded.active_conflict_status,
          active_conflict_topic = excluded.active_conflict_topic,
          last_apology_at = excluded.last_apology_at,
          milestones = excluded.milestones,
          weekly_recap = excluded.weekly_recap,
          last_proactive_ping_at = excluded.last_proactive_ping_at,
          updated_at = CURRENT_TIMESTAMP`,
      )
      .run(
        userId,
        updated.stage,
        updated.stageLevel,
        updated.trustScore,
        updated.longTermBond,
        updated.activeConflictStatus,
        updated.activeConflictTopic,
        updated.lastApologyAt,
        JSON.stringify(updated.milestones || []),
        updated.weeklyRecap,
        updated.lastProactivePingAt,
      );

    return updated;
  }

  public addMilestone(
    userId: string,
    milestone: {
      title: string;
      description: string;
      importance?: number;
      date?: string;
    },
  ): RelationshipMilestone {
    const state = this.getRelationshipState(userId);
    const newMilestone: RelationshipMilestone = {
      id: "ms-" + Date.now() + "-" + Math.random().toString(36).slice(2, 6),
      title: milestone.title,
      description: milestone.description,
      importance: milestone.importance ?? 3,
      date: milestone.date || new Date().toISOString().split("T")[0],
    };
    const milestones = [newMilestone, ...state.milestones];
    this.saveRelationshipState(userId, { milestones });
    return newMilestone;
  }

  // --- Personal Reminder Methods ---

  public createReminder(
    userId: string,
    targetChatId: string,
    message: string,
    dueTime: number,
    dueDateStr: string,
  ): number {
    const cleanMsg = message.trim();
    if (!cleanMsg) throw new Error("Pesan pengingat tidak boleh kosong.");
    const stmt = this.db.prepare(
      "INSERT INTO reminders (user_id, target_chat_id, message, due_time, due_date_str, status) VALUES (?, ?, ?, ?, ?, 'pending')",
    );
    const info = stmt.run(userId, targetChatId, cleanMsg, dueTime, dueDateStr);
    return Number(info.lastInsertRowid);
  }

  public getDueReminders(nowMs = Date.now()): ReminderRecord[] {
    const rows = this.db
      .prepare(
        "SELECT id, user_id as userId, target_chat_id as targetChatId, message, due_time as dueTime, due_date_str as dueDateStr, status, created_at as createdAt FROM reminders WHERE status = 'pending' AND due_time <= ? ORDER BY due_time ASC",
      )
      .all(nowMs) as ReminderRecord[];
    return rows;
  }

  public markReminderCompleted(id: number): void {
    this.db
      .prepare("UPDATE reminders SET status = 'completed' WHERE id = ?")
      .run(id);
  }

  public getUserReminders(userId: string, pendingOnly = true): ReminderRecord[] {
    const query = pendingOnly
      ? "SELECT id, user_id as userId, target_chat_id as targetChatId, message, due_time as dueTime, due_date_str as dueDateStr, status, created_at as createdAt FROM reminders WHERE user_id = ? AND status = 'pending' ORDER BY due_time ASC"
      : "SELECT id, user_id as userId, target_chat_id as targetChatId, message, due_time as dueTime, due_date_str as dueDateStr, status, created_at as createdAt FROM reminders WHERE user_id = ? ORDER BY id DESC LIMIT 20";
    return this.db.prepare(query).all(userId) as ReminderRecord[];
  }

  public cancelReminder(userId: string, id: number): boolean {
    const info = this.db
      .prepare(
        "UPDATE reminders SET status = 'cancelled' WHERE id = ? AND user_id = ? AND status = 'pending'",
      )
      .run(id, userId);
    return info.changes > 0;
  }

  // --- User Mood & Diary Tracking Methods (Aiko 3.3 Lotus) ---

  public addUserMood(
    userId: string,
    moodLabel: string,
    moodScore: number,
    note = "",
  ): number {
    const clampedScore = Math.max(1, Math.min(5, Math.round(moodScore)));
    const stmt = this.db.prepare(
      "INSERT INTO user_mood_logs (user_id, mood_label, mood_score, note) VALUES (?, ?, ?, ?)",
    );
    const info = stmt.run(userId, moodLabel.trim(), clampedScore, note.trim());
    return Number(info.lastInsertRowid);
  }

  public getUserMoodHistory(
    userId: string,
    days = 7,
    limit = 30,
  ): UserMoodEntry[] {
    const cutoffModifier = `-${Math.max(1, Math.floor(days))} days`;
    const rows = this.db
      .prepare(
        `SELECT id, user_id as userId, mood_label as moodLabel, mood_score as moodScore, note, created_at as createdAt
         FROM user_mood_logs
         WHERE user_id = ? AND datetime(created_at) >= datetime('now', ?)
         ORDER BY id DESC LIMIT ?`,
      )
      .all(userId, cutoffModifier, limit) as UserMoodEntry[];
    return rows;
  }

  public deleteUserMood(userId: string, id: number): boolean {
    const info = this.db
      .prepare("DELETE FROM user_mood_logs WHERE user_id = ? AND id = ?")
      .run(userId, id);
    return info.changes > 0;
  }

  public clearUserMoods(userId: string): number {
    const info = this.db
      .prepare("DELETE FROM user_mood_logs WHERE user_id = ?")
      .run(userId);
    return info.changes;
  }

  // --- Homework & School Assignments (Aiko 3.5 Lotus) ---

  public addHomework(
    userId: string,
    title: string,
    subject = "Umum",
    deadlineTime: number | null = null,
    deadlineStr = "",
    notes = "",
  ): number {
    const stmt = this.db.prepare(
      `INSERT INTO homework_tasks (user_id, title, subject, deadline_time, deadline_str, notes, status)
       VALUES (?, ?, ?, ?, ?, ?, 'pending')`,
    );
    const info = stmt.run(
      userId,
      title.trim(),
      subject.trim() || "Umum",
      deadlineTime,
      deadlineStr.trim(),
      notes.trim(),
    );
    return Number(info.lastInsertRowid);
  }

  public getHomeworkList(
    userId: string,
    status: "pending" | "completed" | "all" = "all",
  ): HomeworkRecord[] {
    let query = `SELECT id, user_id as userId, title, subject, deadline_time as deadlineTime,
                        deadline_str as deadlineStr, notes, status, created_at as createdAt,
                        completed_at as completedAt
                 FROM homework_tasks WHERE user_id = ?`;
    const params: unknown[] = [userId];
    if (status !== "all") {
      query += " AND status = ?";
      params.push(status);
    }
    query += " ORDER BY CASE WHEN status = 'pending' THEN 0 ELSE 1 END, deadline_time ASC, id DESC";
    return this.db.prepare(query).all(...params) as HomeworkRecord[];
  }

  public getHomeworkById(userId: string, id: number): HomeworkRecord | null {
    const row = this.db
      .prepare(
        `SELECT id, user_id as userId, title, subject, deadline_time as deadlineTime,
                deadline_str as deadlineStr, notes, status, created_at as createdAt,
                completed_at as completedAt
         FROM homework_tasks WHERE user_id = ? AND id = ?`,
      )
      .get(userId, id);
    return (row as HomeworkRecord) || null;
  }

  public completeHomework(userId: string, id: number): boolean {
    const info = this.db
      .prepare(
        `UPDATE homework_tasks SET status = 'completed', completed_at = CURRENT_TIMESTAMP
         WHERE user_id = ? AND id = ?`,
      )
      .run(userId, id);
    return info.changes > 0;
  }

  public deleteHomework(userId: string, id: number): boolean {
    const info = this.db
      .prepare("DELETE FROM homework_tasks WHERE user_id = ? AND id = ?")
      .run(userId, id);
    return info.changes > 0;
  }

  // --- Financial Budgeting & Expenses (Aiko 3.5 Lotus) ---

  private getJakartaDateStr(now = new Date()): string {
    const d = new Date(
      now.toLocaleString("en-US", { timeZone: "Asia/Jakarta" }),
    );
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }

  public setUserWeeklyBudget(
    userId: string,
    weeklyBudget: number,
    weekStartDate?: string,
    allowanceDay?: number,
  ): void {
    const startDate = weekStartDate || this.getJakartaDateStr();
    const existing = this.getUserBudget(userId);
    const day =
      allowanceDay !== undefined && allowanceDay >= 0 && allowanceDay <= 6
        ? allowanceDay
        : existing?.allowanceDay ?? 0;

    if (existing) {
      this.db
        .prepare(
          `UPDATE user_budgets SET weekly_budget = ?, week_start_date = ?, allowance_day = ?, updated_at = CURRENT_TIMESTAMP
           WHERE user_id = ?`,
        )
        .run(Math.max(0, Math.round(weeklyBudget)), startDate, day, userId);
    } else {
      this.db
        .prepare(
          `INSERT INTO user_budgets (user_id, weekly_budget, week_start_date, allowance_day) VALUES (?, ?, ?, ?)`,
        )
        .run(userId, Math.max(0, Math.round(weeklyBudget)), startDate, day);
    }
  }

  public setUserAllowanceDay(userId: string, allowanceDay: number): void {
    const day = Math.max(0, Math.min(6, Math.round(allowanceDay)));
    const existing = this.getUserBudget(userId);
    if (existing) {
      this.db
        .prepare(
          `UPDATE user_budgets SET allowance_day = ?, updated_at = CURRENT_TIMESTAMP
           WHERE user_id = ?`,
        )
        .run(day, userId);
    } else {
      const today = this.getJakartaDateStr();
      this.db
        .prepare(
          `INSERT INTO user_budgets (user_id, weekly_budget, week_start_date, allowance_day) VALUES (?, 650000, ?, ?)`,
        )
        .run(userId, today, day);
    }
  }

  public getUserBudget(userId: string): UserBudgetRecord | null {
    const row = this.db
      .prepare(
        `SELECT id, user_id as userId, weekly_budget as weeklyBudget,
                week_start_date as weekStartDate, allowance_day as allowanceDay, updated_at as updatedAt
         FROM user_budgets WHERE user_id = ?`,
      )
      .get(userId);
    if (!row) return null;
    const r = row as any;
    return {
      id: r.id,
      userId: r.userId,
      weeklyBudget: r.weeklyBudget,
      weekStartDate: r.weekStartDate,
      allowanceDay: r.allowanceDay ?? 0,
      updatedAt: r.updatedAt,
    };
  }

  public addIncome(
    userId: string,
    amount: number,
    description = "Uang Saku / Pemasukan",
    date?: string,
  ): number {
    const today = date || this.getJakartaDateStr();
    const stmt = this.db.prepare(
      `INSERT INTO income_records (user_id, amount, description, date)
       VALUES (?, ?, ?, ?)`,
    );
    const info = stmt.run(
      userId,
      Math.max(0, Math.round(amount)),
      description.trim() || "Uang Saku / Pemasukan",
      today,
    );
    return Number(info.lastInsertRowid);
  }

  public getIncomesForRange(
    userId: string,
    startDate: string,
    endDate: string,
  ): IncomeRecord[] {
    return this.db
      .prepare(
        `SELECT id, user_id as userId, amount, description, date, created_at as createdAt
         FROM income_records
         WHERE user_id = ? AND date >= ? AND date <= ?
         ORDER BY id DESC`,
      )
      .all(userId, startDate, endDate) as IncomeRecord[];
  }

  public getRecentIncomes(userId: string, limit = 20): IncomeRecord[] {
    return this.db
      .prepare(
        `SELECT id, user_id as userId, amount, description, date, created_at as createdAt
         FROM income_records
         WHERE user_id = ?
         ORDER BY id DESC LIMIT ?`,
      )
      .all(userId, limit) as IncomeRecord[];
  }

  public addExpense(
    userId: string,
    amount: number,
    description: string,
    category = "jajan",
    date?: string,
  ): number {
    const today = date || this.getJakartaDateStr();
    const stmt = this.db.prepare(
      `INSERT INTO expense_records (user_id, amount, description, category, date)
       VALUES (?, ?, ?, ?, ?)`,
    );
    const info = stmt.run(
      userId,
      Math.max(0, Math.round(amount)),
      description.trim() || "Pengeluaran",
      category.trim() || "jajan",
      today,
    );
    return Number(info.lastInsertRowid);
  }

  public getExpensesForRange(
    userId: string,
    startDate: string,
    endDate: string,
  ): ExpenseRecord[] {
    return this.db
      .prepare(
        `SELECT id, user_id as userId, amount, description, category, date, created_at as createdAt
         FROM expense_records
         WHERE user_id = ? AND date >= ? AND date <= ?
         ORDER BY id DESC`,
      )
      .all(userId, startDate, endDate) as ExpenseRecord[];
  }

  public getRecentExpenses(userId: string, limit = 20): ExpenseRecord[] {
    return this.db
      .prepare(
        `SELECT id, user_id as userId, amount, description, category, date, created_at as createdAt
         FROM expense_records
         WHERE user_id = ?
         ORDER BY id DESC LIMIT ?`,
      )
      .all(userId, limit) as ExpenseRecord[];
  }

  public deleteExpense(userId: string, id: number): boolean {
    const info = this.db
      .prepare("DELETE FROM expense_records WHERE user_id = ? AND id = ?")
      .run(userId, id);
    return info.changes > 0;
  }

  public updateExpense(
    userId: string,
    id: number,
    updates: {
      amount?: number;
      description?: string;
      category?: string;
      date?: string;
    },
  ): boolean {
    const sets: string[] = [];
    const values: any[] = [];
    if (updates.amount !== undefined) {
      sets.push("amount = ?");
      values.push(Math.max(0, Math.round(updates.amount)));
    }
    if (updates.description !== undefined) {
      sets.push("description = ?");
      values.push(updates.description.trim());
    }
    if (updates.category !== undefined) {
      sets.push("category = ?");
      values.push(updates.category.trim());
    }
    if (updates.date !== undefined) {
      sets.push("date = ?");
      values.push(updates.date.trim());
    }
    if (sets.length === 0) return false;
    values.push(userId, id);
    const info = this.db
      .prepare(`UPDATE expense_records SET ${sets.join(", ")} WHERE user_id = ? AND id = ?`)
      .run(...values);
    return info.changes > 0;
  }

  // --- Wishlist & Things to Do (Aiko 3.5 Lotus) ---

  public addWishlist(
    userId: string,
    title: string,
    category: WishlistRecord["category"] = "aktivitas",
  ): number {
    const stmt = this.db.prepare(
      `INSERT INTO wishlist_items (user_id, title, category, status)
       VALUES (?, ?, ?, 'pending')`,
    );
    const info = stmt.run(userId, title.trim(), category);
    return Number(info.lastInsertRowid);
  }

  public getWishlist(
    userId: string,
    status: "pending" | "completed" | "all" = "all",
  ): WishlistRecord[] {
    let query = `SELECT id, user_id as userId, title, category, status,
                        created_at as createdAt, completed_at as completedAt
                 FROM wishlist_items WHERE user_id = ?`;
    const params: unknown[] = [userId];
    if (status !== "all") {
      query += " AND status = ?";
      params.push(status);
    }
    query += " ORDER BY CASE WHEN status = 'pending' THEN 0 ELSE 1 END, id DESC";
    return this.db.prepare(query).all(...params) as WishlistRecord[];
  }

  public getWishlistById(userId: string, id: number): WishlistRecord | null {
    const row = this.db
      .prepare(
        `SELECT id, user_id as userId, title, category, status,
                created_at as createdAt, completed_at as completedAt
         FROM wishlist_items WHERE user_id = ? AND id = ?`,
      )
      .get(userId, id);
    return (row as WishlistRecord) || null;
  }

  public completeWishlist(userId: string, id: number): boolean {
    const info = this.db
      .prepare(
        `UPDATE wishlist_items SET status = 'completed', completed_at = CURRENT_TIMESTAMP
         WHERE user_id = ? AND id = ?`,
      )
      .run(userId, id);
    return info.changes > 0;
  }

  public deleteWishlist(userId: string, id: number): boolean {
    const info = this.db
      .prepare("DELETE FROM wishlist_items WHERE user_id = ? AND id = ?")
      .run(userId, id);
    return info.changes > 0;
  }

  // --- Model Quality Benchmark Runs ---

  public saveModelBenchmarkRun(record: {
    startedAt: string;
    completedAt: string;
    triggerReason: string;
    fingerprint: string;
    providerModel: string;
    tier: string;
    durationMs: number;
    status: string;
    summary: Record<string, unknown>;
  }): number {
    const insertTx = this.db.transaction(() => {
      const res = this.db
        .prepare(
          `INSERT INTO model_benchmark_runs
           (started_at, completed_at, trigger_reason, fingerprint, provider_model, tier, duration_ms, status, summary_json)
           VALUES (@startedAt, @completedAt, @triggerReason, @fingerprint, @providerModel, @tier, @durationMs, @status, @summaryJson)`,
        )
        .run({
          startedAt: record.startedAt,
          completedAt: record.completedAt,
          triggerReason: record.triggerReason,
          fingerprint: record.fingerprint,
          providerModel: record.providerModel,
          tier: record.tier,
          durationMs: record.durationMs,
          status: record.status,
          summaryJson: JSON.stringify(record.summary),
        });
      const id = Number(res.lastInsertRowid);
      const summaryWithId = { ...record.summary, id };
      this.db
        .prepare("UPDATE model_benchmark_runs SET summary_json = ? WHERE id = ?")
        .run(JSON.stringify(summaryWithId), id);
      this.db
        .prepare(
          `DELETE FROM model_benchmark_runs
           WHERE id NOT IN (SELECT id FROM model_benchmark_runs ORDER BY id DESC LIMIT 50)`,
        )
        .run();
      return id;
    });
    return insertTx();
  }

  public getLatestModelBenchmarkRun(): {
    id: number;
    startedAt: string;
    completedAt: string;
    triggerReason: string;
    fingerprint: string;
    providerModel: string;
    tier: string;
    durationMs: number;
    status: string;
    summary: any;
  } | null {
    const rows = this.getModelBenchmarkHistory(1);
    return rows.length > 0 ? rows[0] : null;
  }

  public getModelBenchmarkHistory(limit = 20): {
    id: number;
    startedAt: string;
    completedAt: string;
    triggerReason: string;
    fingerprint: string;
    providerModel: string;
    tier: string;
    durationMs: number;
    status: string;
    summary: any;
  }[] {
    const safeLimit = Math.max(1, Math.min(50, Math.floor(limit)));
    const rows = this.db
      .prepare(
        `SELECT id, started_at, completed_at, trigger_reason, fingerprint, provider_model, tier, duration_ms, status, summary_json
         FROM model_benchmark_runs
         ORDER BY id DESC
         LIMIT ?`,
      )
      .all(safeLimit) as any[];
    return rows
      .map((r) => {
        try {
          const parsed = JSON.parse(r.summary_json);
          return {
            id: r.id,
            startedAt: r.started_at,
            completedAt: r.completed_at,
            triggerReason: r.trigger_reason,
            fingerprint: r.fingerprint,
            providerModel: r.provider_model,
            tier: r.tier,
            durationMs: r.duration_ms,
            status: r.status,
            summary: { ...parsed, id: r.id },
          };
        } catch {
          return null;
        }
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x));
  }

  // --- Group Activity Rank, Streak & MOTW/MOTM Methods ---

  private mapGroupActivityRow(r: any): GroupMemberActivityRecord {
    return {
      groupId: r.group_id,
      userId: r.user_id,
      displayName: r.display_name || "Member",
      isAdmin: Boolean(r.is_admin),
      totalPoints: Number(r.total_points) || 0,
      weeklyPoints: Number(r.weekly_points) || 0,
      monthlyPoints: Number(r.monthly_points) || 0,
      totalMessages: Number(r.total_messages) || 0,
      weeklyMessages: Number(r.weekly_messages) || 0,
      monthlyMessages: Number(r.monthly_messages) || 0,
      currentStreak: Number(r.current_streak) || 0,
      bestStreak: Number(r.best_streak) || 0,
      lastActiveDate: r.last_active_date || null,
      lastPointAt: Number(r.last_point_at) || 0,
      motwWins: Number(r.motw_wins) || 0,
      motmWins: Number(r.motm_wins) || 0,
      weekKey: r.week_key || "",
      monthKey: r.month_key || "",
      updatedAt: r.updated_at || "",
    };
  }

  public getGroupMemberActivity(
    groupId: string,
    userId: string,
  ): GroupMemberActivityRecord | null {
    const row = this.db
      .prepare(
        `SELECT * FROM group_member_activity WHERE group_id = ? AND user_id = ?`,
      )
      .get(groupId, userId);
    return row ? this.mapGroupActivityRow(row) : null;
  }

  public upsertGroupMemberActivity(
    record: Omit<GroupMemberActivityRecord, "updatedAt">,
  ): GroupMemberActivityRecord {
    this.db
      .prepare(
        `INSERT INTO group_member_activity (
          group_id, user_id, display_name, is_admin,
          total_points, weekly_points, monthly_points,
          total_messages, weekly_messages, monthly_messages,
          current_streak, best_streak, last_active_date, last_point_at,
          motw_wins, motm_wins, week_key, month_key, updated_at
        ) VALUES (
          @groupId, @userId, @displayName, @isAdmin,
          @totalPoints, @weeklyPoints, @monthlyPoints,
          @totalMessages, @weeklyMessages, @monthlyMessages,
          @currentStreak, @bestStreak, @lastActiveDate, @lastPointAt,
          @motwWins, @motmWins, @weekKey, @monthKey, CURRENT_TIMESTAMP
        )
        ON CONFLICT(group_id, user_id) DO UPDATE SET
          display_name = excluded.display_name,
          is_admin = excluded.is_admin,
          total_points = excluded.total_points,
          weekly_points = excluded.weekly_points,
          monthly_points = excluded.monthly_points,
          total_messages = excluded.total_messages,
          weekly_messages = excluded.weekly_messages,
          monthly_messages = excluded.monthly_messages,
          current_streak = excluded.current_streak,
          best_streak = excluded.best_streak,
          last_active_date = excluded.last_active_date,
          last_point_at = excluded.last_point_at,
          motw_wins = excluded.motw_wins,
          motm_wins = excluded.motm_wins,
          week_key = excluded.week_key,
          month_key = excluded.month_key,
          updated_at = CURRENT_TIMESTAMP`,
      )
      .run({
        ...record,
        isAdmin: record.isAdmin ? 1 : 0,
      });
    return this.getGroupMemberActivity(record.groupId, record.userId)!;
  }

  public penalizeGroupMemberPoints(
    groupId: string,
    userId: string,
    penalty: number,
    weekKey: string,
    monthKey: string,
  ): void {
    const safePenalty = Math.max(0, Math.floor(penalty));
    if (safePenalty === 0) return;
    const existing = this.getGroupMemberActivity(groupId, userId);
    if (!existing) return;
    const weekly = existing.weekKey === weekKey ? Math.max(0, existing.weeklyPoints - safePenalty) : 0;
    const monthly = existing.monthKey === monthKey ? Math.max(0, existing.monthlyPoints - safePenalty) : 0;
    this.db
      .prepare(
        `UPDATE group_member_activity
         SET total_points = MAX(0, total_points - ?),
             weekly_points = ?,
             monthly_points = ?,
             updated_at = CURRENT_TIMESTAMP
         WHERE group_id = ? AND user_id = ?`,
      )
      .run(safePenalty, weekly, monthly, groupId, userId);
  }

  public getGlobalActivityLeaderboard(): {
    userId: string; displayName: string; points: number; groups: number; isAdmin: number;
  }[] {
    return this.db.prepare(`
      WITH named_activity AS (
        SELECT *, ROW_NUMBER() OVER (
          PARTITION BY user_id ORDER BY last_point_at DESC, updated_at DESC, group_id ASC
        ) AS name_order
        FROM group_member_activity
      )
      SELECT user_id AS userId,
        MAX(CASE WHEN name_order = 1 THEN display_name END) AS displayName,
        SUM(total_points) AS points, COUNT(*) AS groups, MAX(is_admin) AS isAdmin
      FROM named_activity
      GROUP BY user_id
      HAVING SUM(total_points) > 0
      ORDER BY points DESC, user_id ASC LIMIT 10
    `).all() as { userId: string; displayName: string; points: number; groups: number; isAdmin: number }[];
  }

  public getGroupActivityLeaderboard(
    groupId: string,
    scope: "week" | "month" | "total",
    periodKey: string,
    limit = 10,
    includeAdmins = false,
  ): GroupMemberActivityRecord[] {
    const safeLimit = Math.max(1, Math.min(50, Math.floor(limit)));
    const adminFilter = includeAdmins ? "" : "AND is_admin = 0";
    if (scope === "week") {
      const rows = this.db
        .prepare(
          `SELECT * FROM group_member_activity
           WHERE group_id = ? ${adminFilter} AND week_key = ? AND weekly_points > 0
           ORDER BY weekly_points DESC, current_streak DESC, weekly_messages DESC, updated_at ASC
           LIMIT ?`,
        )
        .all(groupId, periodKey, safeLimit);
      return rows.map((r) => this.mapGroupActivityRow(r));
    }
    if (scope === "month") {
      const rows = this.db
        .prepare(
          `SELECT * FROM group_member_activity
           WHERE group_id = ? ${adminFilter} AND month_key = ? AND monthly_points > 0
           ORDER BY monthly_points DESC, best_streak DESC, monthly_messages DESC, updated_at ASC
           LIMIT ?`,
        )
        .all(groupId, periodKey, safeLimit);
      return rows.map((r) => this.mapGroupActivityRow(r));
    }
    const rows = this.db
      .prepare(
        `SELECT * FROM group_member_activity
         WHERE group_id = ? ${adminFilter} AND total_points > 0
         ORDER BY total_points DESC, best_streak DESC, total_messages DESC, updated_at ASC
         LIMIT ?`,
      )
      .all(groupId, safeLimit);
    return rows.map((r) => this.mapGroupActivityRow(r));
  }

  public getGroupMemberStanding(
    groupId: string,
    userId: string,
    scope: "week" | "month" | "total",
    periodKey: string,
  ): number | null {
    const board = this.getGroupActivityLeaderboard(groupId, scope, periodKey, 500, false);
    const idx = board.findIndex((row) => row.userId === userId);
    return idx >= 0 ? idx + 1 : null;
  }

  public hasGroupAward(
    groupId: string,
    awardType: "motw" | "motm",
    periodKey: string,
  ): boolean {
    const row = this.db
      .prepare(
        `SELECT 1 FROM group_awards_history WHERE group_id = ? AND award_type = ? AND period_key = ? LIMIT 1`,
      )
      .get(groupId, awardType, periodKey);
    return Boolean(row);
  }

  public recordGroupAward(input: {
    groupId: string;
    awardType: "motw" | "motm";
    periodKey: string;
    winnerUserId: string;
    winnerName: string;
    points: number;
    runnerUps: Array<{ userId: string; name: string; points: number }>;
  }): boolean {
    const tx = this.db.transaction(() => {
      const res = this.db
        .prepare(
          `INSERT OR IGNORE INTO group_awards_history (
            group_id, award_type, period_key, winner_user_id, winner_name, points, runner_ups
          ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.groupId,
          input.awardType,
          input.periodKey,
          input.winnerUserId,
          input.winnerName,
          input.points,
          JSON.stringify(input.runnerUps || []),
        );
      if (res.changes === 0) return false;
      const winCol = input.awardType === "motw" ? "motw_wins" : "motm_wins";
      this.db
        .prepare(
          `UPDATE group_member_activity
           SET ${winCol} = ${winCol} + 1, updated_at = CURRENT_TIMESTAMP
           WHERE group_id = ? AND user_id = ?`,
        )
        .run(input.groupId, input.winnerUserId);
      return true;
    });
    return tx();
  }

  public getGroupAwardsHistory(groupId: string, limit = 10): GroupAwardRecord[] {
    const safeLimit = Math.max(1, Math.min(50, Math.floor(limit)));
    const rows = this.db
      .prepare(
        `SELECT * FROM group_awards_history WHERE group_id = ? ORDER BY id DESC LIMIT ?`,
      )
      .all(groupId, safeLimit) as any[];
    return rows.map((r) => {
      let runnerUps: Array<{ userId: string; name: string; points: number }> = [];
      try {
        const parsed = JSON.parse(r.runner_ups || "[]");
        if (Array.isArray(parsed)) runnerUps = parsed;
      } catch {
        // ignore invalid json
      }
      return {
        id: Number(r.id),
        groupId: r.group_id,
        awardType: r.award_type === "motm" ? "motm" : "motw",
        periodKey: r.period_key,
        winnerUserId: r.winner_user_id,
        winnerName: r.winner_name,
        points: Number(r.points) || 0,
        runnerUps,
        announcedAt: r.announced_at || "",
      };
    });
  }

  public resetGroupActivity(
    groupId: string,
    scope: "week" | "month" | "all",
  ): number {
    if (scope === "week") {
      return this.db
        .prepare(
          `UPDATE group_member_activity SET weekly_points = 0, weekly_messages = 0, updated_at = CURRENT_TIMESTAMP WHERE group_id = ?`,
        )
        .run(groupId).changes;
    }
    if (scope === "month") {
      return this.db
        .prepare(
          `UPDATE group_member_activity SET monthly_points = 0, monthly_messages = 0, updated_at = CURRENT_TIMESTAMP WHERE group_id = ?`,
        )
        .run(groupId).changes;
    }
    return this.db
      .prepare(`DELETE FROM group_member_activity WHERE group_id = ?`)
      .run(groupId).changes;
  }

  // --- DANA Kaget (.daget) Atomic Campaign & Claim Methods ---

  private mapDagetCampaignRow(r: any): DagetCampaignRecord {
    let links: string[] = [];
    try {
      const parsed = JSON.parse(r.links_json || "[]");
      if (Array.isArray(parsed)) links = parsed.map((x) => String(x)).filter(Boolean);
    } catch {
      // ignore
    }
    return {
      id: Number(r.id),
      groupId: r.group_id || null,
      title: r.title || "Dana Kaget",
      links,
      maxSlots: Number(r.max_slots) || 0,
      claimedCount: Number(r.claimed_count) || 0,
      active: Boolean(r.active),
      createdAt: r.created_at || "",
    };
  }

  public createDagetCampaign(input: {
    groupId?: string | null;
    title?: string;
    links: string[];
    maxSlots: number;
  }): DagetCampaignRecord {
    const cleanLinks = input.links.map((l) => l.trim()).filter(Boolean);
    if (cleanLinks.length === 0) {
      throw new Error("Minimal satu link Dana Kaget wajib diisi.");
    }
    const maxSlots = Math.max(1, Math.min(500, Math.floor(input.maxSlots)));
    const targetGroup = input.groupId && input.groupId.trim() && input.groupId !== "all" ? input.groupId.trim() : null;
    const title = (input.title || "Dana Kaget").trim().slice(0, 80) || "Dana Kaget";

    const res = this.db
      .prepare(
        `INSERT INTO daget_campaigns (group_id, title, links_json, max_slots, claimed_count, active)
         VALUES (?, ?, ?, ?, 0, 1)`,
      )
      .run(targetGroup, title, JSON.stringify(cleanLinks), maxSlots);
    return this.getDagetCampaign(Number(res.lastInsertRowid))!;
  }

  public getDagetCampaign(id: number): DagetCampaignRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM daget_campaigns WHERE id = ?`)
      .get(id);
    return row ? this.mapDagetCampaignRow(row) : null;
  }

  public listDagetCampaigns(limit = 20): DagetCampaignRecord[] {
    const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
    const rows = this.db
      .prepare(`SELECT * FROM daget_campaigns ORDER BY active DESC, id DESC LIMIT ?`)
      .all(safeLimit);
    return rows.map((r) => this.mapDagetCampaignRow(r));
  }

  public addDagetSlots(
    campaignId: number,
    addSlots: number,
    extraLinks: string[] = [],
  ): DagetCampaignRecord | null {
    const cleanAdd = Math.max(0, Math.min(500, Math.floor(addSlots)));
    const cleanExtra = extraLinks.map((l) => l.trim()).filter(Boolean);
    if (cleanAdd === 0 && cleanExtra.length === 0) return this.getDagetCampaign(campaignId);

    const tx = this.db.transaction(() => {
      const current = this.getDagetCampaign(campaignId);
      if (!current) return null;
      const mergedLinks = [...current.links, ...cleanExtra];
      const nextSlots = Math.min(500, current.maxSlots + Math.max(cleanAdd, cleanExtra.length));
      this.db
        .prepare(
          `UPDATE daget_campaigns
           SET links_json = ?, max_slots = ?, active = 1
           WHERE id = ?`,
        )
        .run(JSON.stringify(mergedLinks), nextSlots, campaignId);
      return this.getDagetCampaign(campaignId);
    });
    return tx();
  }

  public closeDagetCampaign(campaignId: number): boolean {
    const res = this.db
      .prepare(`UPDATE daget_campaigns SET active = 0 WHERE id = ?`)
      .run(campaignId);
    return res.changes > 0;
  }

  public getDagetClaims(campaignId: number): DagetClaimRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM daget_claims WHERE campaign_id = ? ORDER BY slot_number ASC, id ASC`,
      )
      .all(campaignId) as any[];
    return rows.map((r) => ({
      id: Number(r.id),
      campaignId: Number(r.campaign_id),
      groupId: r.group_id,
      userId: r.user_id,
      userName: r.user_name,
      slotNumber: Number(r.slot_number),
      linkSent: r.link_sent,
      claimedAt: r.claimed_at || "",
    }));
  }

  public claimDagetSlot(
    groupId: string,
    userId: string,
    userName: string,
  ): DagetClaimAttempt {
    const tx = this.db.transaction((): DagetClaimAttempt => {
      // Prefer active campaign targeted to this exact group, otherwise active global campaign (group_id IS NULL)
      const candidates = this.db
        .prepare(
          `SELECT * FROM daget_campaigns
           WHERE active = 1 AND (group_id = ? OR group_id IS NULL)
           ORDER BY CASE WHEN group_id = ? THEN 0 ELSE 1 END,
                    CASE WHEN claimed_count < max_slots THEN 0 ELSE 1 END,
                    id DESC`,
        )
        .all(groupId, groupId)
        .map((r) => this.mapDagetCampaignRow(r));

      if (candidates.length === 0) {
        return { status: "none" };
      }

      // First check if user already claimed in the top active campaign that still has slots or most recent active one
      const availableCampaign = candidates.find((c) => c.claimedCount < c.maxSlots);
      const chosen = availableCampaign || candidates[0];

      const existingClaim = this.db
        .prepare(
          `SELECT slot_number FROM daget_claims WHERE campaign_id = ? AND user_id = ?`,
        )
        .get(chosen.id, userId) as { slot_number: number } | undefined;

      if (existingClaim) {
        return {
          status: "already_claimed",
          campaignId: chosen.id,
          title: chosen.title,
          slotNumber: Number(existingClaim.slot_number),
          maxSlots: chosen.maxSlots,
        };
      }

      if (chosen.claimedCount >= chosen.maxSlots) {
        return {
          status: "exhausted",
          campaignId: chosen.id,
          title: chosen.title,
          maxSlots: chosen.maxSlots,
        };
      }

      const slotNumber = chosen.claimedCount + 1;
      const link =
        chosen.links.length === 1
          ? chosen.links[0]
          : chosen.links[(slotNumber - 1) % chosen.links.length];

      this.db
        .prepare(
          `UPDATE daget_campaigns
           SET claimed_count = claimed_count + 1
           WHERE id = ? AND claimed_count < max_slots`,
        )
        .run(chosen.id);

      this.db
        .prepare(
          `INSERT INTO daget_claims (campaign_id, group_id, user_id, user_name, slot_number, link_sent)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(chosen.id, groupId, userId, userName || "Member", slotNumber, link);

      return {
        status: "claimed",
        campaignId: chosen.id,
        title: chosen.title,
        slotNumber,
        maxSlots: chosen.maxSlots,
        link,
      };
    });
    return tx();
  }

  public rollbackDagetClaim(campaignId: number, userId: string): boolean {
    const tx = this.db.transaction(() => {
      const del = this.db
        .prepare(`DELETE FROM daget_claims WHERE campaign_id = ? AND user_id = ?`)
        .run(campaignId, userId);
      if (del.changes === 0) return false;
      this.db
        .prepare(
          `UPDATE daget_campaigns SET claimed_count = MAX(0, claimed_count - 1) WHERE id = ?`,
        )
        .run(campaignId);
      return true;
    });
    return tx();
  }

  // --- LID -> Phone Alias Persistence & Duplicate Activity Merging ---

  public saveLidPhoneAlias(lid: string, phoneJid: string): void {
    const cleanLid = String(lid || "").trim();
    const cleanPhone = String(phoneJid || "").trim();
    if (!cleanLid.endsWith("@lid") || !cleanPhone.endsWith("@s.whatsapp.net")) return;
    this.db
      .prepare(
        `INSERT INTO lid_phone_map (lid, phone_jid, updated_at)
         VALUES (?, ?, CURRENT_TIMESTAMP)
         ON CONFLICT(lid) DO UPDATE SET
           phone_jid = excluded.phone_jid,
           updated_at = CURRENT_TIMESTAMP`,
      )
      .run(cleanLid, cleanPhone);
  }

  public resolveLidPhoneAlias(lid: string): string | null {
    const cleanLid = String(lid || "").trim();
    if (!cleanLid.endsWith("@lid")) return null;
    const row = this.db
      .prepare(`SELECT phone_jid FROM lid_phone_map WHERE lid = ?`)
      .get(cleanLid) as { phone_jid: string } | undefined;
    return row?.phone_jid || null;
  }

  public saveContactDisplayName(jid: string, displayName: string): void {
    const cleanJid = String(jid || "").trim();
    const cleanName = String(displayName || "").replace(/\s+/g, " ").trim();
    if (!cleanJid.includes("@") || !cleanName) return;
    // Never overwrite a contact name with raw phone/LID digits or generic placeholders
    if (/^\+?[\d\s\-()]{5,}$/.test(cleanName)) return;
    if (/^(kamu|member|user|unknown)$/i.test(cleanName)) return;
    this.db
      .prepare(
        `INSERT INTO whatsapp_contacts (jid, display_name, updated_at)
         VALUES (?, ?, CURRENT_TIMESTAMP)
         ON CONFLICT(jid) DO UPDATE SET
           display_name = excluded.display_name,
           updated_at = CURRENT_TIMESTAMP`,
      )
      .run(cleanJid, cleanName.slice(0, 80));
  }

  public getContactDisplayName(jid: string): string | null {
    const cleanJid = String(jid || "").trim();
    if (!cleanJid.includes("@")) return null;
    const row = this.db
      .prepare(`SELECT display_name FROM whatsapp_contacts WHERE jid = ?`)
      .get(cleanJid) as { display_name: string } | undefined;
    return row?.display_name || null;
  }

  /**
   * Backfills `whatsapp_contacts` from existing `user_profiles` and `group_member_activity` rows
   * (plus any paired LIDs in `lid_phone_map`) so previously seen members immediately have names.
   */
  public backfillContactDisplayNamesFromHistory(): number {
    let saved = 0;
    const isUsable = (val?: string | null): val is string => {
      const s = String(val || "").replace(/\s+/g, " ").trim();
      if (!s || /^[\W_]+$/.test(s)) return false;
      if (/^\+?[\d\s\-()]{5,}$/.test(s)) return false;
      if (/^(kamu|member|user|unknown)$/i.test(s)) return false;
      return true;
    };

    const lidByPhone = new Map<string, string[]>();
    const aliasRows = this.db.prepare(`SELECT lid, phone_jid FROM lid_phone_map`).all() as Array<{
      lid: string;
      phone_jid: string;
    }>;
    for (const r of aliasRows) {
      const list = lidByPhone.get(r.phone_jid) || [];
      list.push(r.lid);
      lidByPhone.set(r.phone_jid, list);
    }

    const record = (jid: string, name?: string | null) => {
      if (!jid || !jid.includes("@") || !isUsable(name)) return;
      if (!this.getContactDisplayName(jid)) {
        this.saveContactDisplayName(jid, name);
        saved++;
      }
      for (const lid of lidByPhone.get(jid) || []) {
        if (!this.getContactDisplayName(lid)) {
          this.saveContactDisplayName(lid, name);
          saved++;
        }
      }
    };

    const profileRows = this.db
      .prepare(`SELECT raw_user_id, remembered_name, push_name FROM user_profiles ORDER BY updated_at DESC`)
      .all() as Array<{ raw_user_id: string; remembered_name: string | null; push_name: string | null }>;
    for (const r of profileRows) {
      record(r.raw_user_id, r.remembered_name || r.push_name);
    }

    const activityRows = this.db
      .prepare(`SELECT user_id, display_name FROM group_member_activity ORDER BY updated_at DESC`)
      .all() as Array<{ user_id: string; display_name: string }>;
    for (const r of activityRows) {
      record(r.user_id, r.display_name);
    }
    return saved;
  }

  /**
   * Resolves the best human-readable username for a member across `user_profiles`,
   * `whatsapp_contacts`, and `group_member_activity` (matching both current group and cross-group history).
   */
  public findKnownDisplayName(candidateJids: readonly string[], groupId?: string): string | null {
    const cleanJids = Array.from(
      new Set(candidateJids.map((j) => String(j || "").trim()).filter((j) => j.includes("@"))),
    );
    if (!cleanJids.length) return null;

    const isUsable = (val?: string | null): val is string => {
      const s = String(val || "").replace(/\s+/g, " ").trim();
      if (!s || /^[\W_]+$/.test(s)) return false;
      if (/^\+?[\d\s\-()]{5,}$/.test(s)) return false;
      if (/^(kamu|member|user|unknown)$/i.test(s)) return false;
      return true;
    };

    const placeholders = cleanJids.map(() => "?").join(", ");

    // 1. Remembered name in user_profiles (prefer current group)
    const profRows = this.db
      .prepare(
        `SELECT group_id, remembered_name, push_name FROM user_profiles
         WHERE raw_user_id IN (${placeholders})
         ORDER BY CASE WHEN group_id = ? THEN 0 ELSE 1 END, updated_at DESC`,
      )
      .all(...cleanJids, groupId || "") as Array<{
      group_id: string | null;
      remembered_name: string | null;
      push_name: string | null;
    }>;
    for (const row of profRows) {
      if (isUsable(row.remembered_name)) return row.remembered_name.trim();
    }

    // 2. Synced WhatsApp contact name (from phonebook app-state / contacts.upsert / pushName cache)
    for (const jid of cleanJids) {
      const cName = this.getContactDisplayName(jid);
      if (isUsable(cName)) return cName.trim();
    }

    // 3. Push name in user_profiles (across any group or DM)
    for (const row of profRows) {
      if (isUsable(row.push_name)) return row.push_name.trim();
    }

    // 4. Activity display name (prefer current group, then any group)
    const actRows = this.db
      .prepare(
        `SELECT group_id, display_name FROM group_member_activity
         WHERE user_id IN (${placeholders})
         ORDER BY CASE WHEN group_id = ? THEN 0 ELSE 1 END, updated_at DESC`,
      )
      .all(...cleanJids, groupId || "") as Array<{ group_id: string; display_name: string }>;
    for (const row of actRows) {
      if (isUsable(row.display_name)) return row.display_name.trim();
    }

    return null;
  }

  public mergeGroupMemberActivity(
    groupId: string,
    sourceUserId: string,
    targetUserId: string,
  ): boolean {
    if (!groupId || !sourceUserId || !targetUserId || sourceUserId === targetUserId) {
      return false;
    }
    const tx = this.db.transaction(() => {
      const src = this.getGroupMemberActivity(groupId, sourceUserId);
      if (!src) return false;
      const dst = this.getGroupMemberActivity(groupId, targetUserId);

      if (!dst) {
        this.db
          .prepare(
            `UPDATE group_member_activity
             SET user_id = ?, updated_at = CURRENT_TIMESTAMP
             WHERE group_id = ? AND user_id = ?`,
          )
          .run(targetUserId, groupId, sourceUserId);
      } else {
        const keepWeek =
          dst.weekKey >= src.weekKey ? dst.weekKey : src.weekKey;
        const mergedWeekPts =
          (dst.weekKey === keepWeek ? dst.weeklyPoints : 0) +
          (src.weekKey === keepWeek ? src.weeklyPoints : 0);
        const mergedWeekMsgs =
          (dst.weekKey === keepWeek ? dst.weeklyMessages : 0) +
          (src.weekKey === keepWeek ? src.weeklyMessages : 0);

        const keepMonth =
          dst.monthKey >= src.monthKey ? dst.monthKey : src.monthKey;
        const mergedMonthPts =
          (dst.monthKey === keepMonth ? dst.monthlyPoints : 0) +
          (src.monthKey === keepMonth ? src.monthlyPoints : 0);
        const mergedMonthMsgs =
          (dst.monthKey === keepMonth ? dst.monthlyMessages : 0) +
          (src.monthKey === keepMonth ? src.monthlyMessages : 0);

        const lastActive =
          !dst.lastActiveDate
            ? src.lastActiveDate
            : !src.lastActiveDate
              ? dst.lastActiveDate
              : dst.lastActiveDate >= src.lastActiveDate
                ? dst.lastActiveDate
                : src.lastActiveDate;

        const chosenName =
          dst.displayName && dst.displayName !== "Member" && dst.displayName !== "Kamu"
            ? dst.displayName
            : src.displayName;

        this.db
          .prepare(
            `UPDATE group_member_activity
             SET display_name = ?,
                 is_admin = ?,
                 total_points = ?,
                 weekly_points = ?,
                 monthly_points = ?,
                 total_messages = ?,
                 weekly_messages = ?,
                 monthly_messages = ?,
                 current_streak = ?,
                 best_streak = ?,
                 last_active_date = ?,
                 last_point_at = ?,
                 motw_wins = ?,
                 motm_wins = ?,
                 week_key = ?,
                 month_key = ?,
                 updated_at = CURRENT_TIMESTAMP
             WHERE group_id = ? AND user_id = ?`,
          )
          .run(
            chosenName,
            dst.isAdmin || src.isAdmin ? 1 : 0,
            dst.totalPoints + src.totalPoints,
            mergedWeekPts,
            mergedMonthPts,
            dst.totalMessages + src.totalMessages,
            mergedWeekMsgs,
            mergedMonthMsgs,
            Math.max(dst.currentStreak, src.currentStreak),
            Math.max(dst.bestStreak, src.bestStreak),
            lastActive,
            Math.max(dst.lastPointAt, src.lastPointAt),
            dst.motwWins + src.motwWins,
            dst.motmWins + src.motmWins,
            keepWeek,
            keepMonth,
            groupId,
            targetUserId,
          );

        this.db
          .prepare(`DELETE FROM group_member_activity WHERE group_id = ? AND user_id = ?`)
          .run(groupId, sourceUserId);
      }

      // Also merge daily quotas & MOTW bonuses from sourceUserId into targetUserId
      const srcQuotas = this.db
        .prepare(
          `SELECT date_key, ai_used, media_used FROM group_daily_quotas WHERE group_id = ? AND user_id = ?`,
        )
        .all(groupId, sourceUserId) as Array<{ date_key: string; ai_used: number; media_used: number }>;
      for (const q of srcQuotas) {
        this.db
          .prepare(
            `INSERT INTO group_daily_quotas (group_id, user_id, date_key, ai_used, media_used)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(group_id, user_id, date_key) DO UPDATE SET
               ai_used = group_daily_quotas.ai_used + excluded.ai_used,
               media_used = group_daily_quotas.media_used + excluded.media_used`,
          )
          .run(groupId, targetUserId, q.date_key, q.ai_used, q.media_used);
      }
      this.db
        .prepare(`DELETE FROM group_daily_quotas WHERE group_id = ? AND user_id = ?`)
        .run(groupId, sourceUserId);

      this.db
        .prepare(
          `UPDATE OR IGNORE group_motw_bonuses SET user_id = ? WHERE group_id = ? AND user_id = ?`,
        )
        .run(targetUserId, groupId, sourceUserId);

      return true;
    });
    return tx();
  }

  public mergeAllLidDuplicatesForAlias(lid: string, phoneJid: string): number {
    if (!lid || !phoneJid || lid === phoneJid) return 0;
    const rows = this.db
      .prepare(`SELECT DISTINCT group_id FROM group_member_activity WHERE user_id = ?`)
      .all(lid) as Array<{ group_id: string }>;
    let merged = 0;
    for (const r of rows) {
      if (this.mergeGroupMemberActivity(r.group_id, lid, phoneJid)) {
        merged++;
      }
    }
    return merged;
  }

  // --- Group Daily Quotas & MOTW 5x Bonus Pass Methods ---

  public getGroupDailyQuotaUsage(
    groupId: string,
    userId: string,
    dateKey: string,
  ): GroupDailyQuotaUsage {
    const row = this.db
      .prepare(
        `SELECT ai_used, media_used FROM group_daily_quotas WHERE group_id = ? AND user_id = ? AND date_key = ?`,
      )
      .get(groupId, userId, dateKey) as { ai_used: number; media_used: number } | undefined;
    return {
      groupId,
      userId,
      dateKey,
      aiUsed: Number(row?.ai_used) || 0,
      mediaUsed: Number(row?.media_used) || 0,
    };
  }

  public grantMotwBonusPass(input: {
    groupId: string;
    userId: string;
    periodKey: string;
    uses?: number;
    nowMs?: number;
    ttlMs?: number;
  }): boolean {
    const nowMs = input.nowMs ?? Date.now();
    const ttlMs = input.ttlMs ?? 7 * 24 * 3600 * 1000;
    const uses = Math.max(1, Math.floor(input.uses ?? 5));
    const res = this.db
      .prepare(
        `INSERT OR IGNORE INTO group_motw_bonuses (
          group_id, user_id, remaining_uses, granted_at, expires_at, period_key
        ) VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(input.groupId, input.userId, uses, nowMs, nowMs + ttlMs, input.periodKey);
    return res.changes > 0;
  }

  public getActiveMotwBonus(
    groupId: string,
    userId: string,
    nowMs = Date.now(),
  ): GroupMotwBonusSummary {
    const rows = this.db
      .prepare(
        `SELECT remaining_uses, expires_at FROM group_motw_bonuses
         WHERE group_id = ? AND user_id = ? AND remaining_uses > 0 AND expires_at > ?
         ORDER BY expires_at ASC`,
      )
      .all(groupId, userId, nowMs) as Array<{ remaining_uses: number; expires_at: number }>;
    if (rows.length === 0) {
      return { remainingUses: 0, earliestExpiresAt: null, latestExpiresAt: null };
    }
    const remainingUses = rows.reduce((sum, r) => sum + (Number(r.remaining_uses) || 0), 0);
    return {
      remainingUses,
      earliestExpiresAt: Number(rows[0].expires_at),
      latestExpiresAt: Number(rows[rows.length - 1].expires_at),
    };
  }

  /**
   * Atomically checks & consumes 1 unit of daily quota (preferred) or active MOTW 5x bonus pass.
   */
  public consumeGroupDailyOrBonusQuota(input: {
    groupId: string;
    userId: string;
    dateKey: string;
    kind: GroupQuotaKind;
    dailyLimit: number;
    nowMs?: number;
  }): GroupQuotaConsumeResult {
    const nowMs = input.nowMs ?? Date.now();
    const safeLimit = Math.max(0, Math.floor(input.dailyLimit));
    const col = input.kind === "ai" ? "ai_used" : "media_used";

    const tx = this.db.transaction((): GroupQuotaConsumeResult => {
      const usage = this.getGroupDailyQuotaUsage(input.groupId, input.userId, input.dateKey);
      const currentUsed = input.kind === "ai" ? usage.aiUsed : usage.mediaUsed;

      if (currentUsed < safeLimit) {
        this.db
          .prepare(
            `INSERT INTO group_daily_quotas (group_id, user_id, date_key, ai_used, media_used)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(group_id, user_id, date_key) DO UPDATE SET
               ${col} = group_daily_quotas.${col} + 1`,
          )
          .run(
            input.groupId,
            input.userId,
            input.dateKey,
            input.kind === "ai" ? 1 : 0,
            input.kind === "media" ? 1 : 0,
          );
        const bonus = this.getActiveMotwBonus(input.groupId, input.userId, nowMs);
        const nextUsed = currentUsed + 1;
        return {
          allowed: true,
          source: "daily",
          dailyLimit: safeLimit,
          dailyUsed: nextUsed,
          dailyRemaining: Math.max(0, safeLimit - nextUsed),
          motwRemaining: bonus.remainingUses,
          motwExpiresAt: bonus.latestExpiresAt,
        };
      }

      // Daily quota is 0 or exhausted -> try active MOTW bonus pass (earliest-expiring first)
      const bonusRow = this.db
        .prepare(
          `SELECT id FROM group_motw_bonuses
           WHERE group_id = ? AND user_id = ? AND remaining_uses > 0 AND expires_at > ?
           ORDER BY expires_at ASC, id ASC
           LIMIT 1`,
        )
        .get(input.groupId, input.userId, nowMs) as { id: number } | undefined;

      if (bonusRow) {
        this.db
          .prepare(
            `UPDATE group_motw_bonuses SET remaining_uses = remaining_uses - 1 WHERE id = ? AND remaining_uses > 0`,
          )
          .run(bonusRow.id);
        const bonusAfter = this.getActiveMotwBonus(input.groupId, input.userId, nowMs);
        return {
          allowed: true,
          source: "motw_bonus",
          dailyLimit: safeLimit,
          dailyUsed: currentUsed,
          dailyRemaining: 0,
          motwRemaining: bonusAfter.remainingUses,
          motwExpiresAt: bonusAfter.latestExpiresAt,
          bonusIdUsed: bonusRow.id,
        };
      }

      return {
        allowed: false,
        source: "denied",
        dailyLimit: safeLimit,
        dailyUsed: currentUsed,
        dailyRemaining: 0,
        motwRemaining: 0,
        motwExpiresAt: null,
      };
    });

    return tx();
  }

  public refundGroupQuota(input: {
    groupId: string;
    userId: string;
    dateKey: string;
    kind: GroupQuotaKind;
    source: "daily" | "motw_bonus";
    bonusIdUsed?: number;
  }): void {
    const tx = this.db.transaction(() => {
      if (input.source === "daily") {
        const col = input.kind === "ai" ? "ai_used" : "media_used";
        this.db
          .prepare(
            `UPDATE group_daily_quotas
             SET ${col} = MAX(0, ${col} - 1)
             WHERE group_id = ? AND user_id = ? AND date_key = ?`,
          )
          .run(input.groupId, input.userId, input.dateKey);
      } else if (input.source === "motw_bonus" && input.bonusIdUsed) {
        this.db
          .prepare(
            `UPDATE group_motw_bonuses SET remaining_uses = remaining_uses + 1 WHERE id = ?`,
          )
          .run(input.bonusIdUsed);
      }
    });
    tx();
  }

  public close(): void {
    try {
      this.db.close();
    } catch (error) {
      console.error("[DB] Error closing database:", error);
    }
  }
}
