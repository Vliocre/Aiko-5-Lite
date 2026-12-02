import { WASocket } from "@whiskeysockets/baileys";
import { Database } from "../db/database";
import {
  GroupMemberActivityRecord,
  GroupQuotaConsumeResult,
  GroupQuotaKind,
  GroupRankTier,
} from "../db/types";
import { maxWarnings } from "./group-commands";
import { isOwnerOnlyMode } from "./owner";

export const DEFAULT_GROUP_RANK_TIERS: readonly GroupRankTier[] = [
  { name: "Rakyat Jelata", minPoints: 0 },
  { name: "Prajurit", minPoints: 75 },
  { name: "Ksatria", minPoints: 250 },
  { name: "Bangsawan", minPoints: 600 },
  { name: "Sepuh 1", minPoints: 1200 },
  { name: "Sepuh 2", minPoints: 1350 },
  { name: "Sepuh 3", minPoints: 1500 },
  { name: "Sepuh 4", minPoints: 1650 },
  { name: "Sepuh 5", minPoints: 1800 },
  { name: "Leluhur", minPoints: 2000 },
  { name: "Penghuni Abadi", minPoints: 3000 },
];

export const GROUP_AI_DAILY_LIMIT_MEMBER = 1;
export const GROUP_AI_DAILY_LIMIT_ADMIN = 5;
export const GROUP_MEDIA_PER_RANK_STEP = 2;
export const MOTW_BONUS_USES = 5;
export const MOTW_BONUS_TTL_MS = 7 * 24 * 3600 * 1000;
export const WARN_EXP_PENALTY = 15;

const POINT_COOLDOWN_MS = 15_000;
const WIB_OFFSET_MS = 7 * 3600 * 1000;

function isTestRuntime(): boolean {
  return (
    process.env.NODE_ENV === "test" ||
    process.env.AIKO_FAST_TEST === "1" ||
    process.execArgv.includes("--test") ||
    process.argv.some((arg) => arg.includes("test"))
  );
}

export function isGroupQuotaEnabled(db: Database, groupId: string): boolean {
  const explicit = db.getSetting<boolean | null>("group-quota:" + groupId, null);
  if (typeof explicit === "boolean") return explicit;
  // Active by default in production and whenever Owner-Only mode is enabled
  return !isTestRuntime() || isOwnerOnlyMode(db);
}

export function setGroupQuotaEnabled(
  db: Database,
  groupId: string,
  enabled: boolean,
): void {
  db.setSetting("group-quota:" + groupId, enabled);
}

export function formatWibShortDateTime(epochMs: number): string {
  const wib = new Date(epochMs + WIB_OFFSET_MS);
  return `${pad2(wib.getUTCDate())}/${pad2(wib.getUTCMonth() + 1)} ${pad2(wib.getUTCHours())}:${pad2(wib.getUTCMinutes())} WIB`;
}

export function getMemberDailyLimits(
  db: Database,
  groupId: string,
  userId: string,
  opts: { isOwner: boolean; isAdmin: boolean },
): {
  aiDailyLimit: number;
  mediaDailyLimit: number;
  rankName: string;
  nextRankName: string | null;
  nextRankMinPoints: number | null;
  tierIndex: number;
} {
  const tiers = getGroupRankTiers(db, groupId);
  const activity = db.getGroupMemberActivity(groupId, userId);
  const totalPoints = activity?.totalPoints || 0;
  const progress = resolveRankProgress(totalPoints, tiers);

  if (opts.isOwner) {
    return {
      aiDailyLimit: Number.POSITIVE_INFINITY,
      mediaDailyLimit: Number.POSITIVE_INFINITY,
      rankName: progress.current.name,
      nextRankName: progress.next?.name || null,
      nextRankMinPoints: progress.next?.minPoints ?? null,
      tierIndex: progress.tierIndex,
    };
  }

  if (opts.isAdmin) {
    return {
      aiDailyLimit: GROUP_AI_DAILY_LIMIT_ADMIN,
      mediaDailyLimit: Number.POSITIVE_INFINITY,
      rankName: progress.current.name,
      nextRankName: progress.next?.name || null,
      nextRankMinPoints: progress.next?.minPoints ?? null,
      tierIndex: progress.tierIndex,
    };
  }

  return {
    aiDailyLimit: GROUP_AI_DAILY_LIMIT_MEMBER,
    mediaDailyLimit: (DEFAULT_GROUP_RANK_TIERS.slice(4).some(tier => tier.name === progress.current.name)
      ? 4 : progress.tierIndex) * GROUP_MEDIA_PER_RANK_STEP,
    rankName: progress.current.name,
    nextRankName: progress.next?.name || null,
    nextRankMinPoints: progress.next?.minPoints ?? null,
    tierIndex: progress.tierIndex,
  };
}

export interface GroupQuotaDecision extends GroupQuotaConsumeResult {
  dateKey: string;
  denialMessage?: string;
}

/**
 * Checks and atomically consumes 1 group quota unit (daily first, then 7-day MOTW 5x bonus).
 * Owner is always unlimited; Admin has 5x/day AI chat & unlimited media; Member has 1x/day AI
 * and rank-scaled daily media (tierIndex * 2: Rakyat Jelata 0x, Prajurit 2x, Ksatria 4x, ...).
 */
export function consumeGroupFeatureQuota(
  db: Database,
  input: {
    groupId: string;
    userId: string;
    isOwner: boolean;
    isAdmin: boolean;
    kind: GroupQuotaKind;
    nowMs?: number;
  },
): GroupQuotaDecision {
  const nowMs = input.nowMs ?? Date.now();
  const wib = getWibCalendarParts(nowMs);

  if (!isGroupQuotaEnabled(db, input.groupId)) {
    return {
      allowed: true,
      source: "unlimited",
      dailyLimit: Number.POSITIVE_INFINITY,
      dailyUsed: 0,
      dailyRemaining: Number.POSITIVE_INFINITY,
      motwRemaining: 0,
      motwExpiresAt: null,
      dateKey: wib.dateKey,
    };
  }

  const limits = getMemberDailyLimits(db, input.groupId, input.userId, {
    isOwner: input.isOwner,
    isAdmin: input.isAdmin,
  });
  const limit = input.kind === "ai" ? limits.aiDailyLimit : limits.mediaDailyLimit;

  if (!Number.isFinite(limit)) {
    const bonus = db.getActiveMotwBonus(input.groupId, input.userId, nowMs);
    return {
      allowed: true,
      source: "unlimited",
      dailyLimit: Number.POSITIVE_INFINITY,
      dailyUsed: 0,
      dailyRemaining: Number.POSITIVE_INFINITY,
      motwRemaining: bonus.remainingUses,
      motwExpiresAt: bonus.latestExpiresAt,
      dateKey: wib.dateKey,
    };
  }

  const res = db.consumeGroupDailyOrBonusQuota({
    groupId: input.groupId,
    userId: input.userId,
    dateKey: wib.dateKey,
    kind: input.kind,
    dailyLimit: limit,
    nowMs,
  });

  if (res.allowed) {
    return { ...res, dateKey: wib.dateKey };
  }

  let denialMessage: string;
  if (input.kind === "ai") {
    const roleLabel = input.isAdmin ? "Admin grup" : "Member";
    denialMessage = `Kuota ngobrol AI kamu hari ini sudah habis (*${res.dailyUsed}/${res.dailyLimit}* untuk ${roleLabel}, reset otomatis jam 00:00 WIB).${
      !input.isAdmin
        ? " Raih *Member of the Week* untuk bonus *5x* kuota ekstra berlaku 7 hari! Cek kuotamu lewat `.me`."
        : ""
    }`;
  } else if (res.dailyLimit === 0) {
    const nextHint = limits.nextRankName
      ? `Naik ke rank *${limits.nextRankName}* (${limits.nextRankMinPoints} poin) untuk dapat *${GROUP_MEDIA_PER_RANK_STEP}x/hari*`
      : "Naikkan rank kamu";
    denialMessage = `Rank *${limits.rankName}* belum memiliki kuota harian untuk fitur stiker/toimg/wm/caption/TikTok/IG (*0x/hari*). ${nextHint}, atau raih *Member of the Week* untuk bonus *5x* berlaku 7 hari! Cek progresmu lewat \`.me\`.`;
  } else {
    denialMessage = `Kuota fitur stiker/toimg/wm/caption/TikTok/IG kamu hari ini sudah habis (*${res.dailyUsed}/${res.dailyLimit}* untuk rank *${limits.rankName}*, reset otomatis jam 00:00 WIB). Naikkan rank untuk +2 kuota harian atau raih *Member of the Week* untuk bonus 5x!`;
  }

  return {
    ...res,
    dateKey: wib.dateKey,
    denialMessage,
  };
}

export function refundGroupFeatureQuota(
  db: Database,
  decision: GroupQuotaDecision,
  input: { groupId: string; userId: string; kind: GroupQuotaKind },
): void {
  if (!decision.allowed) return;
  if (decision.source !== "daily" && decision.source !== "motw_bonus") return;
  db.refundGroupQuota({
    groupId: input.groupId,
    userId: input.userId,
    dateKey: decision.dateKey,
    kind: input.kind,
    source: decision.source,
    bonusIdUsed: decision.bonusIdUsed,
  });
}

export interface WibCalendarParts {
  year: number;
  month: number; // 1..12
  day: number; // 1..31
  weekday: number; // 0 = Sunday .. 6 = Saturday
  hour: number; // 0..23
  minute: number; // 0..59
  dateKey: string; // YYYY-MM-DD
  yesterdayKey: string; // YYYY-MM-DD
  weekKey: string; // YYYY-Www (ISO Monday-Sunday in WIB)
  monthKey: string; // YYYY-MM
  prevMonthKey: string; // YYYY-MM
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function isoWeekKey(year: number, month: number, day: number): string {
  const date = new Date(Date.UTC(year, month - 1, day));
  const dayNum = date.getUTCDay() || 7; // Mon=1 .. Sun=7
  date.setUTCDate(date.getUTCDate() + 4 - dayNum);
  const weekYear = date.getUTCFullYear();
  const yearStart = new Date(Date.UTC(weekYear, 0, 1));
  const weekNo = Math.ceil((((date.getTime() - yearStart.getTime()) / 86400000) + 1) / 7);
  return `${weekYear}-W${pad2(weekNo)}`;
}

export function getWibCalendarParts(nowMs = Date.now()): WibCalendarParts {
  const wib = new Date(nowMs + WIB_OFFSET_MS);
  const year = wib.getUTCFullYear();
  const month = wib.getUTCMonth() + 1;
  const day = wib.getUTCDate();
  const weekday = wib.getUTCDay();
  const hour = wib.getUTCHours();
  const minute = wib.getUTCMinutes();

  const yesterday = new Date(nowMs + WIB_OFFSET_MS - 86_400_000);
  const yesterdayKey = `${yesterday.getUTCFullYear()}-${pad2(yesterday.getUTCMonth() + 1)}-${pad2(yesterday.getUTCDate())}`;

  const prevMonthYear = month === 1 ? year - 1 : year;
  const prevMonthNum = month === 1 ? 12 : month - 1;

  return {
    year,
    month,
    day,
    weekday,
    hour,
    minute,
    dateKey: `${year}-${pad2(month)}-${pad2(day)}`,
    yesterdayKey,
    weekKey: isoWeekKey(year, month, day),
    monthKey: `${year}-${pad2(month)}`,
    prevMonthKey: `${prevMonthYear}-${pad2(prevMonthNum)}`,
  };
}

export function isActivityRankEnabled(db: Database, groupId: string): boolean {
  return db.getSetting<boolean>("activity-rank:" + groupId, true);
}

export function setActivityRankEnabled(
  db: Database,
  groupId: string,
  enabled: boolean,
): void {
  db.setSetting("activity-rank:" + groupId, enabled);
}

export function getGroupRankTiers(db: Database, groupId: string): GroupRankTier[] {
  const saved = db.getSetting<unknown>("rank-tiers:" + groupId, null);
  if (Array.isArray(saved) && saved.length >= 2) {
    const valid = saved
      .map((item: any) => ({
        name: String(item?.name || "").trim().slice(0, 32),
        minPoints: Math.max(0, Math.floor(Number(item?.minPoints) || 0)),
      }))
      .filter((t) => t.name.length > 0)
      .sort((a, b) => a.minPoints - b.minPoints);
    if (valid.length >= 2) {
      valid[0].minPoints = 0;
      if (valid.length === 5 && valid[4].minPoints === 1200 && ["Sepuh", "Kaisar"].includes(valid[4].name)) {
        const upgraded = [...valid.slice(0, 4), ...DEFAULT_GROUP_RANK_TIERS.slice(4).map(tier => ({ ...tier }))];
        db.setSetting("rank-tiers:" + groupId, upgraded);
        return upgraded;
      }
      return valid;
    }
  }
  return DEFAULT_GROUP_RANK_TIERS.map((t) => ({ ...t }));
}

export function setGroupRankTiers(
  db: Database,
  groupId: string,
  tiers: GroupRankTier[],
): GroupRankTier[] {
  const cleaned = tiers
    .map((t) => ({
      name: String(t.name || "").trim().slice(0, 32),
      minPoints: Math.max(0, Math.floor(Number(t.minPoints) || 0)),
    }))
    .filter((t) => t.name.length > 0)
    .slice(0, 20)
    .sort((a, b) => a.minPoints - b.minPoints);

  if (cleaned.length < 2) {
    throw new Error("Minimal harus ada 2 tier rank.");
  }
  cleaned[0].minPoints = 0;
  db.setSetting("rank-tiers:" + groupId, cleaned);
  return cleaned;
}

export function resolveRankProgress(
  points: number,
  tiers: readonly GroupRankTier[],
): {
  current: GroupRankTier;
  next: GroupRankTier | null;
  tierIndex: number;
  progressPct: number;
  pointsToNext: number;
} {
  const sorted = [...tiers].sort((a, b) => a.minPoints - b.minPoints);
  let tierIndex = 0;
  for (let i = 0; i < sorted.length; i++) {
    if (points >= sorted[i].minPoints) tierIndex = i;
  }
  const current = sorted[tierIndex] || DEFAULT_GROUP_RANK_TIERS[0];
  const next = sorted[tierIndex + 1] || null;
  if (!next) {
    return {
      current,
      next: null,
      tierIndex,
      progressPct: 100,
      pointsToNext: 0,
    };
  }
  const span = Math.max(1, next.minPoints - current.minPoints);
  const gained = Math.max(0, points - current.minPoints);
  const progressPct = Math.max(0, Math.min(100, Math.round((gained / span) * 100)));
  return {
    current,
    next,
    tierIndex,
    progressPct,
    pointsToNext: Math.max(0, next.minPoints - points),
  };
}

function progressBar(pct: number, width = 10): string {
  const filled = Math.max(0, Math.min(width, Math.round((pct / 100) * width)));
  return `[${"█".repeat(filled)}${"░".repeat(width - filled)}] ${pct}%`;
}

/**
 * Records a clean group message toward a user's activity points, daily WIB streak,
 * and weekly/monthly MOTW/MOTM counters with built-in anti-spam cooldown (15s).
 */
export function recordGroupActivity(
  db: Database,
  input: {
    groupId: string;
    userId: string;
    displayName: string;
    isAdmin: boolean;
    messageText: string;
    nowMs?: number;
  },
): { credited: boolean; pointsAdded: number; streakIncreased: boolean; record: GroupMemberActivityRecord | null } {
  if (!isActivityRankEnabled(db, input.groupId)) {
    return { credited: false, pointsAdded: 0, streakIncreased: false, record: null };
  }

  // Reject ultra-short spam (e.g. "p", ".") from earning points
  const visibleText = (input.messageText || "").replace(/\s+/g, "").trim();
  if (visibleText.length < 2) {
    return { credited: false, pointsAdded: 0, streakIncreased: false, record: null };
  }

  const nowMs = input.nowMs ?? Date.now();
  const wib = getWibCalendarParts(nowMs);
  const existing = db.getGroupMemberActivity(input.groupId, input.userId);

  const prevWeekPoints = existing && existing.weekKey === wib.weekKey ? existing.weeklyPoints : 0;
  const prevWeekMsgs = existing && existing.weekKey === wib.weekKey ? existing.weeklyMessages : 0;
  const prevMonthPoints = existing && existing.monthKey === wib.monthKey ? existing.monthlyPoints : 0;
  const prevMonthMsgs = existing && existing.monthKey === wib.monthKey ? existing.monthlyMessages : 0;

  // Enforce 15-second cooldown per user per group so rapid spam doesn't farm points
  const withinCooldown = Boolean(
    existing && existing.lastPointAt > 0 && nowMs - existing.lastPointAt < POINT_COOLDOWN_MS,
  );

  // Daily streak progression (WIB calendar day)
  let currentStreak = existing?.currentStreak || 0;
  let bestStreak = existing?.bestStreak || 0;
  let streakIncreased = false;
  let lastActiveDate = existing?.lastActiveDate || null;

  if (lastActiveDate !== wib.dateKey) {
    if (lastActiveDate === wib.yesterdayKey) {
      currentStreak = currentStreak + 1;
    } else {
      currentStreak = 1;
    }
    if (currentStreak > bestStreak) bestStreak = currentStreak;
    lastActiveDate = wib.dateKey;
    streakIncreased = true;
  }

  const basePoint = withinCooldown ? 0 : 1;
  const streakBonus = streakIncreased && currentStreak >= 2 ? 2 : 0;
  const pointsAdded = basePoint + streakBonus;

  const updated = db.upsertGroupMemberActivity({
    groupId: input.groupId,
    userId: input.userId,
    displayName: input.displayName || existing?.displayName || "Member",
    isAdmin: input.isAdmin,
    totalPoints: (existing?.totalPoints || 0) + pointsAdded,
    weeklyPoints: prevWeekPoints + pointsAdded,
    monthlyPoints: prevMonthPoints + pointsAdded,
    totalMessages: (existing?.totalMessages || 0) + 1,
    weeklyMessages: prevWeekMsgs + 1,
    monthlyMessages: prevMonthMsgs + 1,
    currentStreak,
    bestStreak,
    lastActiveDate,
    lastPointAt: pointsAdded > 0 ? nowMs : existing?.lastPointAt || 0,
    motwWins: existing?.motwWins || 0,
    motmWins: existing?.motmWins || 0,
    weekKey: wib.weekKey,
    monthKey: wib.monthKey,
  });

  return {
    credited: pointsAdded > 0,
    pointsAdded,
    streakIncreased,
    record: updated,
  };
}

export interface MemberProfileInput {
  groupId: string;
  userId: string;
  warnUserId?: string;
  displayName: string;
  isAdmin: boolean;
  isOwner?: boolean;
  nowMs?: number;
}

export interface MemberProfileSnapshot {
  groupId: string;
  groupName: string;
  userId: string;
  displayName: string;
  isAdmin: boolean;
  isOwner: boolean;
  roleLabel: string;
  roleShortLabel: string;
  tierIndex: number;
  totalTiers: number;
  rankName: string;
  nextRankName: string | null;
  nextRankMinPoints: number | null;
  progressPct: number;
  pointsToNext: number;
  totalPoints: number;
  weekPoints: number;
  monthPoints: number;
  weekKey: string;
  monthKey: string;
  weekPos: number | null;
  monthPos: number | null;
  totalMessages: number;
  activeStreak: number;
  bestStreak: number;
  warnCount: number;
  warnMax: number;
  motwWins: number;
  motmWins: number;
  awardTags: string[];
  aiDailyLimit: number;
  aiUsed: number;
  mediaDailyLimit: number;
  mediaUsed: number;
  motwBonusRemaining: number;
  motwBonusExpiresAt: number | null;
  motwBonusExpiresLabel: string | null;
}

/**
 * Builds the canonical snapshot of a member's group profile (rank, streak, quotas, warns)
 * shared by both the 2D RPG visual card and the text fallback.
 */
export function buildMemberProfileSnapshot(
  db: Database,
  input: MemberProfileInput,
): MemberProfileSnapshot {
  const nowMs = input.nowMs ?? Date.now();
  const wib = getWibCalendarParts(nowMs);
  const group = db.getGroupSettings(input.groupId);
  const tiers = getGroupRankTiers(db, input.groupId);
  const activity = db.getGroupMemberActivity(input.groupId, input.userId);

  const totalPoints = activity?.totalPoints || 0;
  const weekPoints = activity && activity.weekKey === wib.weekKey ? activity.weeklyPoints : 0;
  const monthPoints = activity && activity.monthKey === wib.monthKey ? activity.monthlyPoints : 0;

  // Show active streak (0 if user missed more than yesterday)
  const streakAlive =
    activity?.lastActiveDate === wib.dateKey || activity?.lastActiveDate === wib.yesterdayKey;
  const activeStreak = streakAlive ? activity?.currentStreak || 0 : 0;
  const bestStreak = activity?.bestStreak || 0;

  const progress = resolveRankProgress(totalPoints, tiers);
  const warnCount = Math.max(
    db.getWarnCount(input.userId, input.groupId),
    input.warnUserId && input.warnUserId !== input.userId
      ? db.getWarnCount(input.warnUserId, input.groupId)
      : 0,
  );
  const warnMax = maxWarnings(db, input.groupId);

  const weekPos = input.isAdmin
    ? null
    : db.getGroupMemberStanding(input.groupId, input.userId, "week", wib.weekKey);
  const monthPos = input.isAdmin
    ? null
    : db.getGroupMemberStanding(input.groupId, input.userId, "month", wib.monthKey);

  const motwWins = activity?.motwWins || 0;
  const motmWins = activity?.motmWins || 0;
  const awardTags: string[] = [];
  if (motwWins > 0) awardTags.push(`${motwWins}x Member of the Week`);
  if (motmWins > 0) awardTags.push(`${motmWins}x Member of the Month`);

  const isOwnerFlag = Boolean(input.isOwner);
  const limits = getMemberDailyLimits(db, input.groupId, input.userId, {
    isOwner: isOwnerFlag,
    isAdmin: input.isAdmin,
  });
  const usage = db.getGroupDailyQuotaUsage(input.groupId, input.userId, wib.dateKey);
  const motwBonus = db.getActiveMotwBonus(input.groupId, input.userId, nowMs);

  const roleLabel = isOwnerFlag
    ? "Ayah Aiko"
    : input.isAdmin
      ? "Admin Grup (tidak ikut klasemen MOTW/MOTM)"
      : "Member";
  const roleShortLabel = isOwnerFlag ? "Ayah Aiko" : input.isAdmin ? "Admin Grup" : "Member";

  return {
    groupId: input.groupId,
    groupName: group.name || "Grup WhatsApp",
    userId: input.userId,
    displayName: input.displayName,
    isAdmin: input.isAdmin,
    isOwner: isOwnerFlag,
    roleLabel,
    roleShortLabel,
    tierIndex: progress.tierIndex,
    totalTiers: tiers.length,
    rankName: progress.current.name,
    nextRankName: progress.next?.name || null,
    nextRankMinPoints: progress.next?.minPoints ?? null,
    progressPct: progress.progressPct,
    pointsToNext: progress.pointsToNext,
    totalPoints,
    weekPoints,
    monthPoints,
    weekKey: wib.weekKey,
    monthKey: wib.monthKey,
    weekPos,
    monthPos,
    totalMessages: activity?.totalMessages || 0,
    activeStreak,
    bestStreak,
    warnCount,
    warnMax,
    motwWins,
    motmWins,
    awardTags,
    aiDailyLimit: limits.aiDailyLimit,
    aiUsed: usage.aiUsed,
    mediaDailyLimit: limits.mediaDailyLimit,
    mediaUsed: usage.mediaUsed,
    motwBonusRemaining: motwBonus.remainingUses,
    motwBonusExpiresAt: motwBonus.latestExpiresAt,
    motwBonusExpiresLabel: motwBonus.latestExpiresAt
      ? formatWibShortDateTime(motwBonus.latestExpiresAt)
      : null,
  };
}

/**
 * Formats the `.me` member profile summary for WhatsApp groups.
 */
export function formatMemberProfileMessage(db: Database, input: MemberProfileInput): string {
  const s = buildMemberProfileSnapshot(db, input);

  const rankLine =
    s.nextRankName && s.nextRankMinPoints !== null
      ? `*${s.rankName}* (${s.totalPoints} / ${s.nextRankMinPoints} poin ke *${s.nextRankName}*)`
      : `*${s.rankName}* (${s.totalPoints} poin · Rank Tertinggi)`;

  const aiQuotaLine = !Number.isFinite(s.aiDailyLimit)
    ? "Unlimited"
    : `*${Math.max(0, s.aiDailyLimit - s.aiUsed)}/${s.aiDailyLimit}* tersisa`;

  const mediaQuotaLine = !Number.isFinite(s.mediaDailyLimit)
    ? "Unlimited"
    : s.mediaDailyLimit === 0
      ? `*0/0*${s.nextRankName ? ` (naik ke ${s.nextRankName} -> ${GROUP_MEDIA_PER_RANK_STEP}x/hari)` : ""}`
      : `*${Math.max(0, s.mediaDailyLimit - s.mediaUsed)}/${s.mediaDailyLimit}* tersisa`;

  const lines = [
    `*Profil Member · ${s.displayName}*`,
    `Grup: ${s.groupName}`,
    `Role: ${s.roleLabel}`,
    "",
    `Rank: ${rankLine}`,
    `Progres: ${progressBar(s.progressPct)}`,
    `Streak: *${s.activeStreak} hari* berturut-turut (Rekor: ${s.bestStreak} hari)`,
    "",
    "*Kuota Hari Ini (reset 00:00 WIB)*",
    `- Chat AI: ${aiQuotaLine}`,
    `- Stiker/ToImg/WM/Caption/TikTok/IG: ${mediaQuotaLine}`,
    ...(s.motwBonusRemaining > 0
      ? [
          `- Bonus MOTW: *${s.motwBonusRemaining}x tersisa*${
            s.motwBonusExpiresLabel ? ` (berlaku s.d. ${s.motwBonusExpiresLabel})` : ""
          }`,
        ]
      : []),
    "",
    "*Aktivitas*",
    `- Minggu ini (${s.weekKey}): *${s.weekPoints} poin*${s.weekPos ? ` (#${s.weekPos})` : ""}`,
    `- Bulan ini (${s.monthKey}): *${s.monthPoints} poin*${s.monthPos ? ` (#${s.monthPos})` : ""}`,
    `- Total chat tercatat: ${s.totalMessages}`,
    ...(s.awardTags.length > 0 ? [`- Gelar: ${s.awardTags.join(" · ")}`] : []),
    "",
    `Pelanggaran: *${s.warnCount}/${s.warnMax} warn* (${s.warnCount === 0 ? "Bersih" : "Hati-hati ya"})`,
  ];

  return lines.join("\n");
}

/**
 * Formats the `.rank` group leaderboard (non-admin members only) for MOTW, MOTM, and total rank.
 */
export function formatGlobalLeaderboardMessage(db: Database): string {
  const rows = db.getGlobalActivityLeaderboard();
  return [
    "*Leaderboard Global Aiko*",
    "Total poin dari seluruh grup · Member, admin, dan owner",
    rows.length
      ? rows.map((row, index) => {
          const name = row.displayName.replace(/[\r\n]/g, " ").replace(/@/g, "").trim() || "Pengguna";
          return `${index + 1}. ${name} · *${row.points} poin* · ${row.groups} grup`;
        }).join("\n")
      : "Belum ada data rank yang tercatat.",
  ].join("\n\n");
}

export function formatGroupLeaderboardMessage(
  db: Database,
  input: {
    groupId: string;
    requesterUserId: string;
    requesterIsAdmin: boolean;
    scope: "overview" | "week" | "month" | "all";
    nowMs?: number;
  },
): { text: string; mentions: string[] } {
  const nowMs = input.nowMs ?? Date.now();
  const wib = getWibCalendarParts(nowMs);
  const group = db.getGroupSettings(input.groupId);
  const tiers = getGroupRankTiers(db, input.groupId);

  const formatRow = (row: GroupMemberActivityRecord, idx: number, pts: number) => {
    const tier = resolveRankProgress(row.totalPoints, tiers).current.name;
    const streakTxt = row.currentStreak > 0 ? ` · ${row.currentStreak}d` : "";
    return `${idx + 1}. ${row.displayName} · *${pts} poin* · ${tier}${streakTxt}`;
  };

  const sections: string[] = [
    `*Klasemen Grup · ${group.name || "Grup WhatsApp"}*`,
    `_Catatan: Khusus member (admin grup tidak ikut klasemen MOTW/MOTM)._`,
  ];

  if (input.scope === "overview" || input.scope === "week") {
    const limit = input.scope === "week" ? 10 : 5;
    const weekly = db.getGroupActivityLeaderboard(input.groupId, "week", wib.weekKey, limit, false);
    sections.push(
      [
        `*Member of the Week (${wib.weekKey})*`,
        ...(weekly.length > 0
          ? weekly.map((r, i) => formatRow(r, i, r.weeklyPoints))
          : ["Belum ada aktivitas member tercatat minggu ini."]),
      ].join("\n"),
    );
  }

  if (input.scope === "overview" || input.scope === "month") {
    const limit = input.scope === "month" ? 10 : 5;
    const monthly = db.getGroupActivityLeaderboard(input.groupId, "month", wib.monthKey, limit, false);
    sections.push(
      [
        `*Member of the Month (${wib.monthKey})*`,
        ...(monthly.length > 0
          ? monthly.map((r, i) => formatRow(r, i, r.monthlyPoints))
          : ["Belum ada aktivitas member tercatat bulan ini."]),
      ].join("\n"),
    );
  }

  if (input.scope === "all") {
    const overall = db.getGroupActivityLeaderboard(input.groupId, "total", "", 10, false);
    sections.push(
      [
        `*Top Rank Keseluruhan*`,
        ...(overall.length > 0
          ? overall.map((r, i) => formatRow(r, i, r.totalPoints))
          : ["Belum ada data rank member di grup ini."]),
      ].join("\n"),
    );
  }

  if (!input.requesterIsAdmin) {
    const wPos = db.getGroupMemberStanding(input.groupId, input.requesterUserId, "week", wib.weekKey);
    const mPos = db.getGroupMemberStanding(input.groupId, input.requesterUserId, "month", wib.monthKey);
    sections.push(
      `Posisimu: Mingguan ${wPos ? `#${wPos}` : "-"} · Bulanan ${mPos ? `#${mPos}` : "-"} (ketik \`.me\` untuk profil lengkap)`,
    );
  }

  sections.push("Ketik `.rank week`, `.rank month`, atau `.rank all` untuk tampilan lengkap.");

  return { text: sections.join("\n\n"), mentions: [] };
}

/**
 * Announces Member of the Week or Member of the Month in a group and records the winner
 * idempotently in `group_awards_history`.
 */
export async function announceGroupPeriodAward(
  sock: WASocket,
  db: Database,
  groupId: string,
  awardType: "motw" | "motm",
  nowMs = Date.now(),
  options?: { periodKeyOverride?: string; forceManual?: boolean },
): Promise<{ announced: boolean; reason?: string; winnerName?: string }> {
  const wib = getWibCalendarParts(nowMs);
  const periodKey =
    options?.periodKeyOverride ||
    (awardType === "motw" ? wib.weekKey : wib.day === 1 ? wib.prevMonthKey : wib.monthKey);

  if (!options?.forceManual && db.hasGroupAward(groupId, awardType, periodKey)) {
    return { announced: false, reason: "already_announced" };
  }

  const scope = awardType === "motw" ? "week" : "month";
  const top = db.getGroupActivityLeaderboard(groupId, scope, periodKey, 5, false);
  if (top.length === 0) {
    return { announced: false, reason: "no_eligible_members" };
  }

  const winner = top[0];
  const winnerPts = awardType === "motw" ? winner.weeklyPoints : winner.monthlyPoints;
  const runnerUps = top.slice(1, 3).map((r) => ({
    userId: r.userId,
    name: r.displayName,
    points: awardType === "motw" ? r.weeklyPoints : r.monthlyPoints,
  }));

  const inserted = db.recordGroupAward({
    groupId,
    awardType,
    periodKey,
    winnerUserId: winner.userId,
    winnerName: winner.displayName,
    points: winnerPts,
    runnerUps,
  });

  if (!inserted && !options?.forceManual) {
    return { announced: false, reason: "already_announced" };
  }

  // Grant 5x MOTW bonus pass (valid 7 days, does NOT reset daily) to Member of the Week winner
  if (awardType === "motw") {
    db.grantMotwBonusPass({
      groupId,
      userId: winner.userId,
      periodKey,
      uses: MOTW_BONUS_USES,
      nowMs,
      ttlMs: MOTW_BONUS_TTL_MS,
    });
  }

  const tiers = getGroupRankTiers(db, groupId);
  const winnerTier = resolveRankProgress(winner.totalPoints, tiers).current.name;
  const mentions: string[] = [];
  const tagOf = (uid: string, fallbackName: string) => {
    if (uid.includes("@")) {
      mentions.push(uid);
      return `@${uid.split("@")[0]}`;
    }
    return fallbackName;
  };

  const title =
    awardType === "motw"
      ? `MEMBER OF THE WEEK (${periodKey})`
      : `MEMBER OF THE MONTH (${periodKey})`;

  const lines = [
    `*${title}*`,
    "",
    `Selamat kepada *${winner.displayName}* (${tagOf(winner.userId, winner.displayName)}) sebagai member paling aktif di grup!`,
    `- Poin periode ini: *${winnerPts} poin*`,
    `- Rank saat ini: *${winnerTier}*`,
    `- Streak terbaik: *${winner.bestStreak} hari*`,
    ...(awardType === "motw"
      ? [`- Hadiah MOTW: *Bonus ${MOTW_BONUS_USES}x kuota ekstra* (Chat AI / Stiker / Caption / TikTok / IG), berlaku 7 hari!`]
      : []),
  ];

  if (runnerUps.length > 0) {
    lines.push("", "*Runner-Up*");
    runnerUps.forEach((ru, i) => {
      lines.push(`${i + 2}. ${ru.name} (${tagOf(ru.userId, ru.name)}) · ${ru.points} poin`);
    });
  }

  lines.push("", "Terima kasih sudah bikin grup tetap ramai. Cek profilmu kapan saja lewat `.me` atau klasemen lewat `.rank`.");

  await sock.sendMessage(groupId, {
    text: lines.join("\n"),
    mentions: [...new Set(mentions)],
  });

  return { announced: true, winnerName: winner.displayName };
}

/**
 * Periodic WIB scheduler for automatic group awards:
 * - Member of the Week (MOTW): every Sunday at 20:00 WIB (20:00 - 23:59 window, idempotent once/week)
 * - Member of the Month (MOTM): 1st of every month at 08:00 WIB (08:00 - 23:59 window, idempotent once/month)
 */
export class GroupActivityScheduler {
  private running = false;

  constructor(
    private db: Database,
    private socket: () => WASocket | null,
    private broadcast: (event: string, data: unknown) => void = () => {},
  ) {}

  public async tick(nowMs = Date.now()): Promise<void> {
    if (this.db.getSetting("features:group_moderation_only", false)) return;
    if (this.running) return;
    const sock = this.socket();
    if (!sock) return;
    this.running = true;
    try {
      const wib = getWibCalendarParts(nowMs);
      const isMotwWindow = wib.weekday === 0 && wib.hour >= 20; // Sunday >= 20:00 WIB
      const isMotmWindow = wib.day === 1 && wib.hour >= 8; // 1st of month >= 08:00 WIB
      if (!isMotwWindow && !isMotmWindow) return;

      for (const group of this.db.getAllGroups()) {
        if (!isActivityRankEnabled(this.db, group.groupId)) continue;

        if (isMotwWindow && !this.db.hasGroupAward(group.groupId, "motw", wib.weekKey)) {
          try {
            const res = await announceGroupPeriodAward(sock, this.db, group.groupId, "motw", nowMs, {
              periodKeyOverride: wib.weekKey,
            });
            if (res.announced) {
              this.broadcast("group_award", {
                groupId: group.groupId,
                awardType: "motw",
                periodKey: wib.weekKey,
                winnerName: res.winnerName,
              });
            }
          } catch (err) {
            console.warn("[GroupActivity/MOTW]", group.name, err instanceof Error ? err.message : err);
          }
        }

        if (isMotmWindow && !this.db.hasGroupAward(group.groupId, "motm", wib.prevMonthKey)) {
          try {
            const res = await announceGroupPeriodAward(sock, this.db, group.groupId, "motm", nowMs, {
              periodKeyOverride: wib.prevMonthKey,
            });
            if (res.announced) {
              this.broadcast("group_award", {
                groupId: group.groupId,
                awardType: "motm",
                periodKey: wib.prevMonthKey,
                winnerName: res.winnerName,
              });
            }
          } catch (err) {
            console.warn("[GroupActivity/MOTM]", group.name, err instanceof Error ? err.message : err);
          }
        }
      }
    } finally {
      this.running = false;
    }
  }
}
