export type ExpressionType = "happy" | "pout" | "blush" | "angry" | "neutral";

export type PersonalityType =
  "tsundere" | "kuudere" | "genki" | "deredere" | "yandere";

export interface BotMoodState {
  affection: number; // 0 - 100
  mood: number; // -50 - 50
  energy: number; // 0 - 100
  expression: ExpressionType;
  personality: PersonalityType;
}

export interface WarnRecord {
  id: number;
  userId: string;
  groupId: string;
  warnCount: number;
  lastWarnAt: string;
}

export interface GroupSettings {
  groupId: string;
  name: string;
  aiChatEnabled: boolean;
  stickerEnabled: boolean;
  moderationEnabled: boolean;
  personalityMode: string;
  memberCount: number;
}

export interface TokenUsageLog {
  id: number;
  groupId: string | null;
  userId: string;
  tokensUsed: number;
  timestamp: string;
}

export interface GroupTokenUsage {
  groupId: string | null;
  totalTokens: number;
}

export interface PersonaConfig {
  tsundereWeight: number;
  deredereWeight: number;
  kuudereWeight: number;
  yandereWeight: number;
  toneOfVoice: string[];
  memoryLength: number;
}

export interface DeepSeekResponse {
  reply: string;
  replies?: string[];
  mood_change: number;
  affection_change: number;
  expression: ExpressionType;
}

export interface BotStatus {
  connected: boolean;
  qrData: string | null;
  uptime: number;
  groupCount: number;
  messagesToday: number;
}

export type WsEventType =
  | "status_update"
  | "qr"
  | "mood_update"
  | "group_update"
  | "new_message"
  | "token_usage";

export interface WsMessage<T = unknown> {
  event: WsEventType;
  data: T;
  timestamp: string;
}

export type MemoryType = "semantic" | "episodic" | "relationship" | "working";
export type MemoryStatus = "active" | "superseded" | "resolved";
export type EmotionalTone = "positive" | "negative" | "neutral" | "vulnerable";

export interface UserMemory {
  id: number;
  userId: string;
  category: string;
  fact: string;
  memoryType?: MemoryType;
  importance?: number;
  emotionalTone?: EmotionalTone;
  eventTime?: string | null;
  status?: MemoryStatus;
  metadata?: string | null;
  lastRecalledAt?: string | null;
  recallCount?: number;
  createdAt: string;
}

export type UserProfileRole = "owner" | "admin" | "member";

export interface UserProfile {
  userKey: string;
  groupId: string | null;
  rawUserId: string;
  rememberedName: string | null;
  pushName: string | null;
  role: UserProfileRole;
  updatedAt: string;
}

export type RelationshipStage =
  | "stranger"
  | "acquaintance"
  | "friend"
  | "close"
  | "soulmate";

export type ConflictStatus = "none" | "active" | "discussed" | "resolved";

export interface RelationshipMilestone {
  id: string;
  title: string;
  date: string;
  description: string;
  importance: number;
}

export interface RelationshipState {
  userId: string;
  stage: RelationshipStage;
  stageLevel: number; // 1 to 5
  trustScore: number; // 0 - 100
  longTermBond: number; // 0 - 100
  activeConflictStatus: ConflictStatus;
  activeConflictTopic: string | null;
  lastApologyAt: string | null;
  milestones: RelationshipMilestone[];
  weeklyRecap: string | null;
  lastProactivePingAt: string | null;
  updatedAt: string;
}

export interface ReminderRecord {
  id: number;
  userId: string;
  targetChatId: string;
  message: string;
  dueTime: number;
  dueDateStr: string;
  status: "pending" | "completed" | "cancelled";
  createdAt: string;
}

export interface UserMoodEntry {
  id: number;
  userId: string;
  moodLabel: string;
  moodScore: number; // 1 (sangat sedih/down) to 5 (sangat bahagia/semangat)
  note: string;
  createdAt: string;
}

export interface HomeworkRecord {
  id: number;
  userId: string;
  title: string;
  subject: string;
  deadlineTime: number | null;
  deadlineStr: string;
  notes: string;
  status: "pending" | "completed";
  createdAt: string;
  completedAt: string | null;
}

export interface UserBudgetRecord {
  id: number;
  userId: string;
  weeklyBudget: number;
  weekStartDate: string;
  allowanceDay: number; // 0 = Minggu, 1 = Senin, ... 6 = Sabtu (default: 0)
  updatedAt: string;
}

export interface IncomeRecord {
  id: number;
  userId: string;
  amount: number;
  description: string;
  date: string;
  createdAt: string;
}

export interface ExpenseRecord {
  id: number;
  userId: string;
  amount: number;
  description: string;
  category: string;
  date: string;
  createdAt: string;
}

export interface DailyBudgetStatus {
  weeklyBudget: number;
  weekStartDate: string;
  weekEndDate: string;
  dayOfWeek: number;
  dayName: string;
  allowanceDayName: string;
  endDayName: string;
  daysRemaining: number;
  daysAfterToday: number;
  totalIncomeThisWeek: number;
  totalSpentThisWeek: number;
  remainingWeeklyBudget: number;
  spentToday: number;
  baseDailyLimit: number;
  idealDailyLimitToday: number;
  remainingToday: number;
  isOverDailyLimit: boolean;
  adjustedDailyForRestOfWeek: number;
  advice: string;
}

export interface WishlistRecord {
  id: number;
  userId: string;
  title: string;
  category: "beli" | "pergi" | "main" | "nonton" | "aktivitas" | "lainnya";
  status: "pending" | "completed";
  createdAt: string;
  completedAt: string | null;
}

export type AikoLifeCategory = "sedih" | "senang" | "susah";

export interface AikoLifeEvent {
  id: string;
  category: AikoLifeCategory;
  title: string;
  story: string;
  status: "waiting_response" | "responded";
  sharedAt: number;
  userReaction?: "supportive" | "indifferent" | "unclear" | null;
  moodImpact?: number;
}

export type ActivityCategory = "outing" | "home" | "study" | "social" | "relax";

export interface CharacterActivity {
  id: string;
  character: "aika" | "aiko" | "alice";
  title: string;
  category: ActivityCategory;
  location: string;
  isOuting: boolean;
  slowResponse: boolean;
  slowResponseReason: string;
  startTime: number;
  endTime: number;
  expectedReturnTimeStr: string;
  departureMessage: string;
  returnMessage: string;
  departureNotified: boolean;
  returnNotified: boolean;
  status: "active" | "completed";
}

export interface GroupRankTier {
  name: string;
  minPoints: number;
}

export interface GroupMemberActivityRecord {
  groupId: string;
  userId: string;
  displayName: string;
  isAdmin: boolean;
  totalPoints: number;
  weeklyPoints: number;
  monthlyPoints: number;
  totalMessages: number;
  weeklyMessages: number;
  monthlyMessages: number;
  currentStreak: number;
  bestStreak: number;
  lastActiveDate: string | null;
  lastPointAt: number;
  motwWins: number;
  motmWins: number;
  weekKey: string;
  monthKey: string;
  updatedAt: string;
}

export interface GroupAwardRecord {
  id: number;
  groupId: string;
  awardType: "motw" | "motm";
  periodKey: string;
  winnerUserId: string;
  winnerName: string;
  points: number;
  runnerUps: Array<{ userId: string; name: string; points: number }>;
  announcedAt: string;
}

export interface DagetCampaignRecord {
  id: number;
  groupId: string | null;
  title: string;
  links: string[];
  maxSlots: number;
  claimedCount: number;
  active: boolean;
  createdAt: string;
}

export interface DagetClaimRecord {
  id: number;
  campaignId: number;
  groupId: string;
  userId: string;
  userName: string;
  slotNumber: number;
  linkSent: string;
  claimedAt: string;
}

export type DagetClaimAttempt =
  | {
      status: "claimed";
      campaignId: number;
      title: string;
      slotNumber: number;
      maxSlots: number;
      link: string;
    }
  | {
      status: "already_claimed";
      campaignId: number;
      title: string;
      slotNumber: number;
      maxSlots: number;
    }
  | {
      status: "exhausted";
      campaignId: number;
      title: string;
      maxSlots: number;
    }
  | {
      status: "none";
    };

export interface GroupDailyQuotaUsage {
  groupId: string;
  userId: string;
  dateKey: string;
  aiUsed: number;
  mediaUsed: number;
}

export interface GroupMotwBonusSummary {
  remainingUses: number;
  earliestExpiresAt: number | null;
  latestExpiresAt: number | null;
}

export type GroupQuotaKind = "ai" | "media";

export interface GroupQuotaConsumeResult {
  allowed: boolean;
  source: "unlimited" | "daily" | "motw_bonus" | "denied";
  dailyLimit: number;
  dailyUsed: number;
  dailyRemaining: number;
  motwRemaining: number;
  motwExpiresAt: number | null;
  bonusIdUsed?: number;
}






