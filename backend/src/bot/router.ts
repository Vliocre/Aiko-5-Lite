import {MediaReferences} from "./media-references";
import { defaultMediaServices, MediaCommand, MediaCommandError, MediaCommandServices, prepareMediaRequest, runMediaRequest } from "./media-commands";
import { suspendWarnMember } from "./group-suspension";
import { isMetadataRateLimit } from "./group-metadata-cache";
import {
  WAMessage,
  WASocket,
  proto,
  downloadContentFromMessage,
  normalizeMessageContent,
  jidNormalizedUser,
} from "@whiskeysockets/baileys";
import { Database } from "../db/database";
import { downloadTikTok, downloadTikTokAudio, enhanceVideoForHdStatus, formatDownloadEta, HdStatusVideoPlan, normalizeVideoForWhatsApp, TIKTOK_MP4_MAX_BYTES, tiktokLink } from "./tiktok";
import { downloadInstagram, instagramLink } from "./instagram";
import { ActiveTaskRegistry, CancelledError, isAbortError, throwIfAborted } from "./cancel";
import {
  completeHdQualityReport,
  extractSupportedMediaUrlFromArgs,
  findMediaSource,
  formatOwnerReportList,
  formatOwnerReportNotification,
  HD_STATUS_BETA_WARNING,
  listHdQualityReports,
  rememberHdStatusResult,
  rememberMediaSource,
  removeHdQualityReport,
  resolveHdReportContext,
  saveHdQualityReport,
} from "./hd-report";
import { getActiveWhatsAppModel, getModelDefinition } from "../models";
import { chat as aiChat } from "../ai/deepseek";
import {
  captionSticker,
  imageToSticker,
  isAnimatedWebpBuffer,
  isGifBuffer,
  parseStickerWatermark,
  stickerToPng,
  videoToSticker,
  watermarkSticker,
} from "./sticker";
import { albumContent, StickerAlbums } from "./sticker-albums";
import { features } from "../ai/emotions";
import { botAddresses, contactAddresses } from "./identity";
import { isOwner, ownerJid, ownerLid, isOwnerOnlyMode, isAllowedChatSender, senderPhone } from "./owner";
import { resolve } from "node:path";
import { privateRoleplay } from "./roleplay";
import {
  activateStudyMode,
  deactivateStudyMode,
  defaultStudyModeSolver,
  formatStudyModeGuide,
  isStudyModeActive,
  parseModeCommand,
  resetStudyMode,
  studyModeKey,
  StudyQuestionSolver,
} from "./study-mode";
import { updateHistory, aikoAbout, aikoAllCommands, aikoMenu, aikoMenuTopic, maxWarnings, updateScheduleTime, formatRuntime } from "./group-commands";
import { groupControls } from "./group-schedule";
import {
  recordOwnerActivity,
  isAikoSleeping,
  wakeUpAiko,
  recordMissedMessageDuringSleep,
  putAikoToSleep,
  detectSleepTogetherIntent,
} from "./owner-checkin";
import { getActivityTypingDelay } from "./activity-engine";
import {
  MAX_MEDIA_BYTES,
  prepareVisual,
  visionConfigured,
  VisualInput,
} from "./media";
import {
  saveUserMemory,
  formatUserMemoryList,
  detectMemoryIntent,
} from "../ai/memory";
import {
  resolveMemoryUserKey,
  detectNameIntroduction,
} from "../ai/user-identity";
import {
  detectSenaEasterEggTrigger,
  runSenaEasterEggSequence,
} from "./sena-easter-egg";
import { STAGES } from "../ai/relationship-engine";
import { generateWeeklyRecap } from "../ai/reflection-engine";
import {
  detectHomeworkIntent,
  detectHomeworkCompletionIntent,
  formatHomeworkListForWhatsApp,
} from "./homework";
import {
  detectExpenseIntent,
  calculateDailyBudgetStatus,
  formatBudgetStatusForWhatsApp,
  formatRp,
  getWeekBoundaries,
  parseAmount,
  parseDayName,
  DAY_NAMES_ID,
  ParsedExpenseItem,
  adjustRemainingBalance,
  formatNaturalExpenseReply,
  formatNaturalCorrectionReply,
  formatNaturalDateCorrectionReply,
  formatNaturalBudgetCheck,
  formatNaturalBalanceUpdate,
  formatNaturalIncomeReply,
  formatNaturalSetBudgetReply,
  formatNaturalAllowanceDayReply,
  detectExpenseReportIntent,
} from "./finance";
import {
  buildExpenseReport,
  renderExpenseReportImages,
  formatReportCaption,
} from "./finance-report";
import {
  detectWishlistAddIntent,
  detectWishlistCompleteIntent,
  formatWishlistForWhatsApp,
} from "./wishlist";
import {
  isLastChatRequest,
  pickRandomLifeStory,
  setAikoActiveLifeEvent,
} from "./aiko-life";
import {
  detectCurhatOrMoodIntent,
  formatWeeklyMoodReport,
  recordMoodAndBuildReply,
} from "../ai/mood-diary";
import { parseNaturalReminder } from "./reminder-parser";
import {
  processAntiLink,
  isAntiLinkEnabled,
  setAntiLinkEnabled,
  getAntiLinkMode,
  setAntiLinkMode,
  grantLinkPass,
  revokeLinkPass,
} from "./group-antilink";
import {
  processAntiToxic,
  isAntiToxicEnabled,
  setAntiToxicEnabled,
  getAntiToxicMode,
  setAntiToxicMode,
  addCustomToxicWord,
  removeToxicWord,
  getCustomToxicWords,
  getIgnoredToxicWords,
  getActiveToxicWords,
  maskToxicWord,
  DEFAULT_TOXIC_WORDS,
} from "./group-antitoxic";
import {
  recordGroupActivity,
  buildMemberProfileSnapshot,
  formatMemberProfileMessage,
  formatGroupLeaderboardMessage,
  formatGlobalLeaderboardMessage,
  isActivityRankEnabled,
  setActivityRankEnabled,
  getGroupRankTiers,
  setGroupRankTiers,
  announceGroupPeriodAward,
  getWibCalendarParts,
  isGroupQuotaEnabled,
  setGroupQuotaEnabled,
  consumeGroupFeatureQuota,
  WARN_EXP_PENALTY,
  refundGroupFeatureQuota,
} from "./group-activity";
import {
  fetchMemberAvatarBuffer,
  formatMemberProfileCaption,
  renderRpgProfileCard,
} from "./group-profile-card";
import {
  handleDagetClaimCommand,
  saveDagetStickerFromBuffer,
  loadDagetStickerBuffer,
} from "./group-daget";
import {
  isWelcomeEnabled,
  setWelcomeEnabled,
  getWelcomeMessage,
  setWelcomeMessage,
  handleGroupParticipantsUpdate,
} from "./group-welcome";
import {
  AUDIO_STICKER_STATIC_MAX_SECONDS,
  AudioStickerPayload,
  ExtendedStickerMessage,
  findSentAudioSticker,
  PreparedStickerAudio,
  getAudioStickerWireProfile,
  installAudioStickerProtoSupport,
  observeIncomingAudioSticker,
  parseAudioStickerVideoClipArg,
  sendAudioSticker,
  setAudioStickerWireMode,
  transcodeToStickerOpus,
  unwrapStickerMessage,
  videoToAudioStickerAssets,
  visualAndAudioToStickerAssets,
} from "./audio-sticker";
import {
  RATIO_MAX_VIDEO_SECONDS,
  imageToSquare,
  parseRatioSquareMode,
  videoToSquare,
} from "./ratio";

installAudioStickerProtoSupport();

interface AdminCheckResult {
  isSenderAdmin: boolean;
  isBotAdmin: boolean;
}

/**
 * Downloads media from Baileys message stream into a Buffer
 */
async function downloadMedia(
  mediaMessage:
    | proto.Message.IImageMessage
    | proto.Message.IVideoMessage
    | proto.Message.IStickerMessage
    | proto.Message.IDocumentMessage
    | proto.Message.IAudioMessage,
  type: "image" | "video" | "sticker" | "audio" | "document",
  maxBytes = MAX_MEDIA_BYTES,
  signal?: AbortSignal,
): Promise<Buffer> {
  throwIfAborted(signal);
  const sizeError = `Media maksimal ${maxBytes / (1024 * 1024)} MB ya.`;
  if (Number(mediaMessage.fileLength || 0) > maxBytes)
    throw new Error(sizeError);
  const stream = await downloadContentFromMessage(mediaMessage, type);
  const onAbort = () => {
    try {
      (stream as { destroy?: (err?: Error) => void }).destroy?.(new CancelledError());
    } catch {
      // ignore stream destroy errors
    }
  };
  if (signal) {
    if (signal.aborted) {
      onAbort();
      throwIfAborted(signal);
    }
    signal.addEventListener("abort", onAbort, { once: true });
  }
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const chunk of stream) {
      throwIfAborted(signal);
      size += chunk.length;
      if (size > maxBytes) throw new Error(sizeError);
      chunks.push(chunk);
    }
    throwIfAborted(signal);
    return Buffer.concat(chunks);
  } finally {
    if (signal) signal.removeEventListener("abort", onAbort);
  }
}

async function loadMediaVisual(
  media:
    | proto.Message.IImageMessage
    | proto.Message.IVideoMessage
    | proto.Message.IStickerMessage,
  kind: VisualInput["kind"],
): Promise<VisualInput> {
  try {
    return await prepareVisual(await downloadMedia(media, kind), kind);
  } catch (error) {
    if (
      error instanceof Error &&
      /Media maksimal|Video belum bisa/.test(error.message)
    )
      throw error;
    throw new Error(
      "Medianya belum bisa dibaca. Coba kirim ulang foto atau video yang lain ya.",
    );
  }
}

/**
 * Checks admin status of sender and bot inside a WhatsApp group
 */
async function checkAdminStatus(
  sock: WASocket,
  groupId: string,
  senderId: string,
): Promise<AdminCheckResult> {
  try {
    const metadata = await sock.groupMetadata(groupId);
    const ownAddresses = await botAddresses(sock, groupId);
    const cleanSender = jidNormalizedUser(senderId);

    const botPart = metadata.participants.find((p) =>
      contactAddresses(p).some((id) => ownAddresses.has(id)),
    );
    const senderPart = metadata.participants.find((p) =>
      contactAddresses(p).includes(cleanSender),
    );

    const isBotAdmin =
      botPart?.admin === "admin" || botPart?.admin === "superadmin";
    const isSenderAdmin =
      isOwner(senderId) ||
      contactAddresses(senderPart).some(isOwner) ||
      senderPart?.admin === "admin" ||
      senderPart?.admin === "superadmin";

    return { isSenderAdmin, isBotAdmin };
  } catch (err) {
    if (!isMetadataRateLimit(err)) console.error("[Router] Error checking admin status:", err);
    return { isSenderAdmin: isOwner(senderId), isBotAdmin: false };
  }
}

/**
 * Calculates network or execution response latency in milliseconds.
 */
export function calculateDelayMs(
  messageTimestamp?: number | { low?: number } | null,
  receivedAt: number = Date.now(),
): number {
  const now = Date.now();
  let epochMs: number | undefined;

  if (typeof messageTimestamp === "number") {
    epochMs = messageTimestamp > 1e11 ? messageTimestamp : messageTimestamp * 1000;
  } else if (messageTimestamp && typeof (messageTimestamp as any).low === "number") {
    const val = (messageTimestamp as any).low;
    epochMs = val > 1e11 ? val : val * 1000;
  } else if (messageTimestamp) {
    const n = Number(messageTimestamp);
    if (!Number.isNaN(n) && n > 0) {
      epochMs = n > 1e11 ? n : n * 1000;
    }
  }

  if (epochMs) {
    const diff = now - epochMs;
    if (diff >= 5 && diff <= 30000) {
      return diff;
    }
    if (diff > -2000 && diff < 5) {
      return Math.max(1, now - receivedAt);
    }
  }

  return Math.max(1, now - receivedAt);
}

function isTestEnvironment(): boolean {
  return (
    process.env.NODE_ENV === "test" ||
    process.env.AIKO_FAST_TEST === "1" ||
    process.execArgv.includes("--test") ||
    process.argv.some((a) => a.includes("test"))
  );
}

function extractEpochMs(
  messageTimestamp?: number | { low?: number } | null,
): number | undefined {
  if (typeof messageTimestamp === "number") {
    return messageTimestamp > 1e11 ? messageTimestamp : messageTimestamp * 1000;
  }
  if (messageTimestamp && typeof (messageTimestamp as any).low === "number") {
    const val = (messageTimestamp as any).low;
    return val > 1e11 ? val : val * 1000;
  }
  if (messageTimestamp) {
    const n = Number(messageTimestamp);
    if (!Number.isNaN(n) && n > 0) {
      return n > 1e11 ? n : n * 1000;
    }
  }
  return undefined;
}

function toJakartaDateStr(epochMs?: number): string {
  const ref = epochMs && Number.isFinite(epochMs) && epochMs > 0 ? new Date(epochMs) : new Date();
  const d = new Date(ref.toLocaleString("en-US", { timeZone: "Asia/Jakarta" }));
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * Calculates human-like typing delay for natural conversation feel.
 * Skipped (0ms) in test environments to keep test suite fast.
 */
export function calculateTypingDelay(text: string): number {
  if (isTestEnvironment()) {
    return 0;
  }
  const len = text.length;
  // Natural typing simulation: ~28ms per character, min 800ms, max 2500ms
  const ms = 600 + len * 28;
  return Math.min(2500, Math.max(800, ms));
}

/**
 * Splits an AI reply into 1 or 2 natural chat bubbles if appropriate.
 */
export function splitIntoChatBubbles(
  reply: string,
  replies?: string[],
): string[] {
  if (replies && replies.length > 0) {
    return replies;
  }
  const trimmed = reply.trim();
  if (!trimmed) return [];

  if (trimmed.includes("\n\n") && !trimmed.includes("```") && !trimmed.includes("|")) {
    const parts = trimmed.split(/\n\s*\n/).map((s) => s.trim()).filter(Boolean);
    if (parts.length > 1 && parts.length <= 3) {
      return parts;
    }
  }

  if (trimmed.includes("|||")) {
    const parts = trimmed.split("|||").map((s) => s.trim()).filter(Boolean);
    if (parts.length > 1) {
      return parts;
    }
  }

  return [trimmed];
}

/**
 * Merges short consecutive chat bubbles into a single natural WhatsApp bubble
 * when the per-chat double-bubble pacer enforces single-bubble balance.
 */
export function mergeChatBubbles(bubbles: string[]): string {
  const clean = bubbles.map((b) => b.trim()).filter(Boolean);
  if (clean.length <= 1) return clean[0] || "";
  let merged = clean[0];
  for (let i = 1; i < clean.length; i++) {
    const next = clean[i];
    const endsWithBreak = /[!?….,\n]$|[\p{Extended_Pictographic}]$/u.test(merged);
    const endsWithKaomoji =
      /(?:>\/+<|>_<|\^[_.\-~o]?\^|[tT]_[tT]|-_-|<3|:[-']?[)D(pP3])$/.test(merged);
    merged = endsWithBreak || endsWithKaomoji ? `${merged} ${next}` : `${merged}, ${next}`;
  }
  return merged;
}

function isGifDocument(doc?: proto.Message.IDocumentMessage | null): boolean {
  if (!doc) return false;
  return (
    doc.mimetype?.toLowerCase() === "image/gif" ||
    /\.gif$/i.test(doc.fileName || "")
  );
}

function isImageDocument(doc?: proto.Message.IDocumentMessage | null): boolean {
  if (!doc) return false;
  return (
    /^image\/(?!gif)/i.test(doc.mimetype || "") ||
    /\.(?:png|jpe?g|webp)$/i.test(doc.fileName || "")
  );
}

function isStickerDocument(doc?: proto.Message.IDocumentMessage | null): boolean {
  return isGifDocument(doc) || isImageDocument(doc);
}

/**
 * Main Message Router for AIKO.OS
 */
export function setupRouter(
  sock: WASocket,
  db: Database,
  broadcastWs?: (event: string, data: unknown) => void,
  respond: typeof aiChat = aiChat,
  loadVisual: typeof loadMediaVisual = loadMediaVisual,
  makeSticker: (content: proto.IMessage, signal?: AbortSignal) => Promise<Buffer> = async (content, signal) => {
    if (content.imageMessage) {
      const buf = await downloadMedia(content.imageMessage, "image", MAX_MEDIA_BYTES, signal);
      if (content.imageMessage.mimetype?.toLowerCase() === "image/gif" || isGifBuffer(buf) || isAnimatedWebpBuffer(buf)) {
        return videoToSticker(buf, undefined, undefined, 15, signal);
      }
      return imageToSticker(buf);
    }
    if (content.videoMessage) {
      if (!content.videoMessage.gifPlayback && (content.videoMessage.seconds || 0) > 15) {
        throw new Error("videonya maksimal 15 detik ya");
      }
      return videoToSticker(await downloadMedia(content.videoMessage, "video", MAX_MEDIA_BYTES, signal), undefined, undefined, 15, signal);
    }
    if (content.documentMessage && isStickerDocument(content.documentMessage)) {
      const buf = await downloadMedia(content.documentMessage, "document", MAX_MEDIA_BYTES, signal);
      if (isGifDocument(content.documentMessage) || isGifBuffer(buf) || isAnimatedWebpBuffer(buf)) {
        return videoToSticker(buf, undefined, undefined, 15, signal);
      }
      return imageToSticker(buf);
    }
    throw new Error("Foto, GIF, atau video tidak ditemukan.");
  },
  makeCaptionSticker: (imageBuffer: Buffer, text: string) => Promise<Buffer> = captionSticker,
  makeStickerToPng: (content: proto.IMessage) => Promise<Buffer> = async content => {
    if (content.stickerMessage) {
      return stickerToPng(await downloadMedia(content.stickerMessage, "sticker"));
    }
    throw new Error("Stiker tidak ditemukan.");
  },
  makeWatermarkSticker: (
    content: proto.IMessage,
    packName: string,
    author: string,
  ) => Promise<Buffer> = async (content, packName, author) => {
    if (content.stickerMessage) {
      return watermarkSticker(await downloadMedia(content.stickerMessage, "sticker"), packName, author);
    }
    if (content.imageMessage) {
      const buf = await downloadMedia(content.imageMessage, "image");
      if (content.imageMessage.mimetype?.toLowerCase() === "image/gif" || isGifBuffer(buf) || isAnimatedWebpBuffer(buf)) {
        return videoToSticker(buf, packName, author, 6);
      }
      return imageToSticker(buf, packName, author);
    }
    if (content.videoMessage) {
      if (!content.videoMessage.gifPlayback && (content.videoMessage.seconds || 0) > 6) {
        throw new Error("videonya maksimal 6 detik ya");
      }
      return videoToSticker(await downloadMedia(content.videoMessage, "video"), packName, author, 6);
    }
    if (content.documentMessage && isStickerDocument(content.documentMessage)) {
      const buf = await downloadMedia(content.documentMessage, "document");
      if (isGifDocument(content.documentMessage) || isGifBuffer(buf) || isAnimatedWebpBuffer(buf)) {
        return videoToSticker(buf, packName, author, 6);
      }
      return imageToSticker(buf, packName, author);
    }
    throw new Error("Stiker, foto, GIF, atau video tidak ditemukan.");
  },
  deliverAudioSticker: (
    jid: string,
    payload: AudioStickerPayload,
    options?: { quoted?: WAMessage },
  ) => Promise<string | void> = async (jid, payload, options) =>
    sendAudioSticker(sock, jid, payload, { quoted: options?.quoted, db }),
  downloadMediaBuffer: typeof downloadMedia = downloadMedia,
  mediaServices: Partial<MediaCommandServices> = {},
  solveStudy: StudyQuestionSolver = defaultStudyModeSolver,
): void {
  const media = { ...defaultMediaServices, download: downloadMediaBuffer, ...mediaServices };
  const stickerRequests = new Set<string>();
  const mediaReferences = new MediaReferences();
  const pendingAudioStickerClips = new Map<
    string,
    { audio: PreparedStickerAudio; expiresAt: number }
  >();
  const nonOwnerNotifiedTimes = new Map<string, number>();
  // Tracks minimum single-bubble turns remaining per chat before another 2-bubble reply is allowed
  const multiBubbleCooldown = new Map<string, number>();
  const adminGroupCommands = new Set([
    "aichat", "settutup", "setbuka", "setwarn", "welcome", "setwelcome", "antilink", "setantilink",
    "antitoxic", "setantitoxic", "addtoxic", "deltoxic", "listtoxic", "toxiclist", "setdagetsticker",
    "rankmode", "setranks", "announceweek", "announcemonth", "resetrank", "quotamode",
    "allowlink", "izinkanlink", "passlink", "revokelink", "batallink", "del", "delete", "hapus",
    "buka", "tutup", "warn", "delwarn", "hapuswarn",
  ]);
  const handleRoleplay = privateRoleplay(db);
  const moderationOnlyCommands = new Set([
    "settutup", "setbuka", "setwarn", "welcome", "setwelcome", "antilink", "setantilink",
    "antitoxic", "setantitoxic", "addtoxic", "deltoxic", "listtoxic", "toxiclist",
    "allowlink", "izinkanlink", "passlink", "revokelink", "batallink",
    "del", "delete", "hapus", "buka", "tutup", "warn", "cekwarn", "delwarn", "hapuswarn",
    "report", "reports", "listreport", "cekreport",
  ]);
  const MEMBER_ALLOWED_GROUP_COMMANDS = new Set(["me", "rank", "global", "daget", "upd", "cancel", "batal", "report"]);
  const MEMBER_QUOTA_MEDIA_COMMANDS = new Set([
    "s", "stiker", "sticker",
    "sa", "stickeraudio", "stikeraudio", "audiosticker",
    "toimg", "toimage", "topng",
    "rr", "ratio", "square", "1:1",
    "wm", "watermark", "take", "swm",
    "caption", "smeme", "scaption", "stickercaption",
    "tt", "tiktok", "ttm", "ig", "hd", "sw",
    "igm", "rvo", "mp3", "yt", "ytm", "pin", "fb", "fbm",
  ]);
  const DOWNLOADER_MAINTENANCE_COMMANDS = new Set(["ig", "tt", "tiktok", "ttm", "igm", "yt", "ytm", "pin", "fb", "fbm"]);
  const DEFAULT_DOWNLOADER_MAINTENANCE_UNTIL_MS = Date.parse("2026-11-28T22:00:00+07:00");
  const getDownloaderMaintenanceState = (nowMs = Date.now()): { active: boolean; untilMs: number | null } => {
    const manual = db.getSetting<boolean | null>("features:downloader_maintenance", null);
    const customUntil = db.getSetting<number | null>("features:downloader_maintenance_until", null);
    if (manual === false) return { active: false, untilMs: null };
    if (manual === true) {
      if (typeof customUntil === "number" && Number.isFinite(customUntil)) {
        if (nowMs >= customUntil) {
          db.setSetting("features:downloader_maintenance", false);
          db.setSetting("features:downloader_maintenance_until", null);
          return { active: false, untilMs: null };
        }
        return { active: true, untilMs: customUntil };
      }
      return { active: true, untilMs: null };
    }
    // Default scheduled maintenance: automatically unlocks at 22:00 WIB on 2026-11-28
    if (nowMs < DEFAULT_DOWNLOADER_MAINTENANCE_UNTIL_MS) {
      return { active: true, untilMs: DEFAULT_DOWNLOADER_MAINTENANCE_UNTIL_MS };
    }
    return { active: false, untilMs: null };
  };
  const formatWibClock = (ms: number): string => {
    const parts = new Intl.DateTimeFormat("id-ID", {
      timeZone: "Asia/Jakarta",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(new Date(ms));
    const hh = parts.find((p) => p.type === "hour")?.value || "22";
    const mm = parts.find((p) => p.type === "minute")?.value || "00";
    return `${hh}:${mm} WIB`;
  };
  const convertTasks = new ActiveTaskRegistry();
  let activeStatusVideoTaskId: number | null = null;
  const isStatusVideoBusy = () =>
    activeStatusVideoTaskId !== null && convertTasks.has(activeStatusVideoTaskId);
  const albums = new StickerAlbums(Date.now, db, [
    ...contactAddresses(sock.user), ...contactAddresses(sock.authState?.creds?.me),
  ]);
  const processedMsgIds = new Set<string>(
    db.getSetting<string[]>("router:processed_msg_ids", []),
  );
  const rememberProcessedId = (id?: string | null) => {
    if (!id) return;
    processedMsgIds.add(id);
    if (processedMsgIds.size > 500) {
      const oldest = processedMsgIds.values().next().value;
      if (oldest) processedMsgIds.delete(oldest);
    }
    db.setSetting("router:processed_msg_ids", [...processedMsgIds]);
  };

  let pendingAppendMessages: proto.IWebMessageInfo[] = [];
  let appendTimer: NodeJS.Timeout | null = null;

  const processUpsertBatch = async (
    rawMessages: proto.IWebMessageInfo[],
    type: string,
  ) => {
    // 1. Scan batch for revokes (deleted messages), edits, and unread keys
    const revokedIds = new Set<string>();
    const editsByTargetId = new Map<string, proto.IMessage>();
    const keysToRead: proto.IMessageKey[] = [];

    for (const m of rawMessages) {
      if (!m?.key) continue;
      const rJid = m.key.remoteJid;
      if (
        m.message &&
        !m.key.fromMe &&
        rJid &&
        m.key.id &&
        rJid !== "status@broadcast" &&
        !rJid.endsWith("@newsletter")
      ) {
        keysToRead.push(m.key);
      }

      mediaReferences.remember(m);
      const norm = normalizeMessageContent(m.message);
      const protoMsg = norm?.protocolMessage;
      if (protoMsg) {
        const pType = protoMsg.type;
        if (
          (pType === proto.Message.ProtocolMessage.Type.REVOKE ||
            (pType as unknown) === 0) &&
          protoMsg.key?.id
        ) {
          revokedIds.add(protoMsg.key.id);
          if (rJid) mediaReferences.forget(rJid,protoMsg.key.id);
        } else if (
          (pType === proto.Message.ProtocolMessage.Type.MESSAGE_EDIT ||
            (pType as unknown) === 14 ||
            Boolean(protoMsg.editedMessage)) &&
          protoMsg.key?.id &&
          protoMsg.editedMessage
        ) {
          editsByTargetId.set(protoMsg.key.id, protoMsg.editedMessage);
        }
      }
    }

    for (const packet of rawMessages) {
      if (packet.key?.remoteJid && packet.key.id && revokedIds.has(packet.key.id)) {
        mediaReferences.forget(packet.key.remoteJid,packet.key.id);
      }
    }

    // Immediately mark all incoming unread messages as read on WhatsApp (blue ticks)
    if (typeof sock.readMessages === "function" && keysToRead.length > 0) {
      await sock.readMessages(keysToRead).catch(() => {});
    }

    const rawIdsInBatch = new Set<string>(
      rawMessages.map((m) => m?.key?.id).filter((id): id is string => Boolean(id)),
    );

    const effectiveMessages: Array<
      proto.IWebMessageInfo & { _editedTargetId?: string }
    > = [];
    const maxOfflineAgeMs = 7 * 24 * 3600 * 1000;

    for (const m of rawMessages) {
      if (!m.message || m.key.fromMe) continue;
      const chatId = m.key.remoteJid;
      if (!chatId || chatId === "status@broadcast" || chatId.endsWith("@newsletter")) {
        continue;
      }

      const msgId = m.key.id;
      if (msgId && revokedIds.has(msgId)) {
        if (type === "append") rememberProcessedId(msgId);
        continue;
      }
      if (type === "append" && msgId && processedMsgIds.has(msgId)) {
        continue;
      }

      if (type === "append") {
        const tsMs = extractEpochMs(m.messageTimestamp);
        if (tsMs && Date.now() - tsMs > maxOfflineAgeMs) {
          continue;
        }
      }

      const norm = normalizeMessageContent(m.message);
      const protoMsg = norm?.protocolMessage;
      if (protoMsg) {
        const pType = protoMsg.type;
        const isEdit =
          (pType === proto.Message.ProtocolMessage.Type.MESSAGE_EDIT ||
            (pType as unknown) === 14 ||
            Boolean(protoMsg.editedMessage)) &&
          protoMsg.key?.id &&
          protoMsg.editedMessage;

        if (isEdit) {
          const targetId = protoMsg.key!.id!;
          if (rawIdsInBatch.has(targetId)) {
            // Target message is in the same batch; it will be updated in-place below
            rememberProcessedId(msgId);
            continue;
          }
          // Target message was processed earlier; process this edit as an update
          const editedClone = Object.assign({}, m, {
            message: protoMsg.editedMessage,
            _editedTargetId: targetId,
          });
          effectiveMessages.push(editedClone);
          continue;
        }
        // Skip non-edit protocolMessages (revoke, history sync, ephemeral settings, etc.)
        rememberProcessedId(msgId);
        continue;
      }

      if (msgId && editsByTargetId.has(msgId)) {
        const updatedClone = Object.assign({}, m, {
          message: editsByTargetId.get(msgId)!,
        });
        effectiveMessages.push(updatedClone);
      } else {
        effectiveMessages.push(m);
      }
    }

    // Pre-scan batch for multiple unread expense logs or chat messages per chatId
    const expenseIndicesByChat = new Map<string, number[]>();
    const chatIndicesByChat = new Map<string, number[]>();
    const pendingChatTextsByChat = new Map<string, string[]>();
    const batchExpensesByChat = new Map<
      string,
      { totalAmount: number; items: ParsedExpenseItem[] }
    >();

    for (let idx = 0; idx < effectiveMessages.length; idx++) {
      const m = effectiveMessages[idx];
      const chatId = m.key.remoteJid!;
      const isGroup = chatId.endsWith("@g.us");
      if (isGroup) continue;
      const msg = albumContent(m.message);
      if (!msg) continue;
      const text = (
        msg.conversation ||
        msg.extendedTextMessage?.text ||
        msg.imageMessage?.caption ||
        msg.videoMessage?.caption ||
        ""
      ).trim();
      if (!text || text.startsWith(".") || text.startsWith("/")) continue;

      const exp = detectExpenseIntent(text);
      if (exp && exp.type === "log_expense" && exp.amount && !m._editedTargetId) {
        const list = expenseIndicesByChat.get(chatId) || [];
        list.push(idx);
        expenseIndicesByChat.set(chatId, list);
      } else if (!exp) {
        const list = chatIndicesByChat.get(chatId) || [];
        list.push(idx);
        chatIndicesByChat.set(chatId, list);
      }
    }

    for (let msgIdx = 0; msgIdx < effectiveMessages.length; msgIdx++) {
      const m = effectiveMessages[msgIdx];
      const messageReceivedAt = Date.now();
      try {
        if (!m.message || m.key.fromMe) continue;
        if (type === "append") rememberProcessedId(m.key.id);

        const chatId = m.key.remoteJid;
        if (!chatId || chatId === "status@broadcast") continue;

        const isGroup = chatId.endsWith("@g.us");
        const replyOptions = isGroup ? { quoted: m } : undefined;
        const senderId = isGroup
          ? m.key.participant || m.participant || chatId
          : chatId;
        const senderName = m.pushName || "Kamu";

        // Log message & persist sender's pushName so Welcome/Leave cards always show real usernames
        db.logMessage(isGroup ? chatId : null, senderId);
        if (m.pushName) {
          db.saveContactDisplayName(senderId, m.pushName);
        }

        // Learn exact native WhatsApp Audio Sticker wire format automatically whenever one arrives
        observeIncomingAudioSticker(db, m.message);

        // Extract message content
        const msg = albumContent(m.message);
        if (!msg) continue;
        const conversationText = msg.conversation || "";
        const extendedText = msg.extendedTextMessage?.text || "";
        const imageCaption = msg.imageMessage?.caption || "";
        const videoCaption = msg.videoMessage?.caption || "";
        const documentCaption = msg.documentMessage?.caption?.trim() || "";

        const messageText = (
          conversationText ||
          extendedText ||
          imageCaption ||
          videoCaption ||
          (/^[./](?:hd(?:\s+status)?|mp3|rvo|s|stiker|sticker|(?:wm|watermark|take|swm)(?:\s+.+)?)$/i.test(documentCaption)
            ? documentCaption
            : "")
        ).trim();

        // For offline ('append') sync, only process unread text messages (chats, expenses, commands)
        if (type === "append" && !messageText) continue;

        const directSticker = unwrapStickerMessage(msg);
        const contextInfo =
          msg.extendedTextMessage?.contextInfo ||
          msg.imageMessage?.contextInfo ||
          msg.videoMessage?.contextInfo ||
          msg.documentMessage?.contextInfo ||
          directSticker?.contextInfo;
        const quoted = normalizeMessageContent(contextInfo?.quotedMessage);
        if (contextInfo?.quotedMessage) {
          observeIncomingAudioSticker(db, contextInfo.quotedMessage);
        }
        const quotedSticker = findSentAudioSticker(db, chatId, contextInfo?.stanzaId)
          || unwrapStickerMessage(quoted || contextInfo?.quotedMessage);

        // Detect media (direct or quoted)
        const directImage = msg.imageMessage;
        const directVideo = msg.videoMessage;
        const directStickerDoc = isStickerDocument(msg.documentMessage)
          ? msg.documentMessage
          : undefined;
        // Album descriptors were cached before routing, so .s can still use silent uploads.
        const allowSilentStudyImage =
          !isGroup &&
          Boolean(directImage) &&
          !m.message?.messageContextInfo?.messageAssociation &&
          isStudyModeActive(db, chatId);
        if (!messageText && (directImage || directVideo) && !allowSilentStudyImage) continue;
        const quotedImage = quoted?.imageMessage;
        const quotedVideo = quoted?.videoMessage;
        const quotedStickerDoc = isStickerDocument(quoted?.documentMessage)
          ? quoted?.documentMessage
          : undefined;
        const visualMedia =
          directImage ||
          directSticker ||
          directVideo ||
          quotedImage ||
          quotedSticker ||
          quotedVideo;
        const visualKind: VisualInput["kind"] = directImage
          ? "image"
          : directSticker
            ? "sticker"
            : directVideo
              ? "video"
              : quotedImage
                ? "image"
                : quotedSticker
                  ? "sticker"
                  : "video";

        // Broadcast new incoming message to web dashboard
        if (broadcastWs) {
          broadcastWs("new_message", {
            chatId,
            senderId,
            senderName,
            text: messageText,
            isGroup,
            timestamp: new Date().toISOString(),
          });
        }

        // Check group settings if in group
        let groupSettings = isGroup ? db.getGroupSettings(chatId) : null;
        if (
          isGroup &&
          groupSettings &&
          groupSettings.name.startsWith("Group ")
        ) {
          // Asynchronously update group metadata name in DB
          sock
            .groupMetadata(chatId)
            .then((meta) => {
              db.updateGroupSettings(chatId, {
                name: meta.subject,
                memberCount: meta.participants.length,
              });
            })
            .catch(() => {});
        }

        const globalFeatures = features(db);
        const isCommand =
          messageText.startsWith(".") || messageText.startsWith("/");

        const mentions = contextInfo?.mentionedJid || [];
        const replyAuthor = quoted ? contextInfo?.participant : undefined;
        const ownAddresses = isGroup ? await botAddresses(sock, chatId, [
          ...mentions, ...(replyAuthor ? [replyAuthor] : []),
        ]) : new Set<string>();
        const isMentioned = mentions.some((jid) =>
          ownAddresses.has(jidNormalizedUser(jid)),
        );
        const isReplied = Boolean(
          replyAuthor && ownAddresses.has(jidNormalizedUser(replyAuthor)),
        );
        const addressedToBot = !isGroup
          ? true
          : (isCommand || isMentioned || isReplied);




        let verifiedSender = senderId;
        let senderIsGroupAdmin = false;
        let allowedInChat = isAllowedChatSender(senderId);
        let lifeUserId = (isOwner(senderId) || (!isGroup && !ownerJid())) ? "mobile-owner" : senderId;
        let memoryUserKey = resolveMemoryUserKey(senderId, isGroup ? chatId : undefined);
        const rawEpochMs = extractEpochMs(m.messageTimestamp);
        const msgTime =
          rawEpochMs && Number.isFinite(rawEpochMs) && rawEpochMs > 0
            ? Math.min(rawEpochMs, Date.now())
            : Date.now();
        const msgDateStr = toJakartaDateStr(msgTime);

        const detectedIntroName =
          messageText && !isCommand ? detectNameIntroduction(messageText) : null;

        if (
          (addressedToBot && (messageText || visualMedia || msg.audioMessage || msg.documentMessage)) ||
          (isGroup && detectedIntroName)
        ) {
          // Resolve only WhatsApp's sender envelope, never names or message claims.
          const senderKey = m.key as typeof m.key & {
            participantPn?: string; senderPn?: string;
            participantAlt?: string; remoteJidAlt?: string;
          };
          verifiedSender = await senderPhone(
            sock,
            senderId,
            isGroup ? chatId : undefined,
            isGroup
              ? senderKey.participantPn || senderKey.participantAlt
              : senderKey.senderPn || senderKey.remoteJidAlt,
            db,
          );
          if (m.pushName) {
            db.saveContactDisplayName(verifiedSender, m.pushName);
          }
          lifeUserId = (isOwner(verifiedSender) || (!isGroup && !ownerJid())) ? "mobile-owner" : verifiedSender;
          memoryUserKey = resolveMemoryUserKey(verifiedSender, isGroup ? chatId : undefined);
          allowedInChat = isAllowedChatSender(verifiedSender);
          if (!isGroup && messageText && (allowedInChat || !isOwnerOnlyMode(db)) &&
              await handleRoleplay(verifiedSender, messageText, globalFeatures.aiChat && globalFeatures.privateChat,
                async text => { await sock.sendMessage(chatId, { text }); })) {
            if (/^[./]rp\s+(?!off\b)/i.test(messageText.trim())) {
              deactivateStudyMode(db, chatId);
            }
            continue;
          }
          if (isGroup && typeof sock.groupMetadata === "function") {
            senderIsGroupAdmin = (await checkAdminStatus(sock, chatId, senderId)).isSenderAdmin;
          }
          if (isGroup && !allowedInChat && isOwnerOnlyMode(db)) {
            allowedInChat = senderIsGroupAdmin;
          }

          // Persist isolated per-user / per-group profile (remembered name + admin/member role)
          const profileRole = isOwner(verifiedSender)
            ? "owner"
            : isGroup && senderIsGroupAdmin
              ? "admin"
              : "member";
          if (detectedIntroName || isGroup) {
            try {
              db.upsertUserProfile({
                userKey: memoryUserKey,
                groupId: isGroup ? chatId : null,
                rawUserId: verifiedSender,
                rememberedName: detectedIntroName || undefined,
                pushName: senderName,
                role: profileRole,
              });
              if (detectedIntroName) {
                const roleTag =
                  profileRole === "admin"
                    ? " (Admin grup)"
                    : profileRole === "owner"
                      ? " (Owner)"
                      : "";
                const nameFact = `Nama: ${detectedIntroName}${roleTag}`;
                const existingMems = db.getMemories(memoryUserKey, 25);
                const alreadySaved = existingMems.some(
                  (mem) => mem.fact.toLowerCase() === nameFact.toLowerCase(),
                );
                if (!alreadySaved) {
                  db.addLotusMemory({
                    userId: memoryUserKey,
                    fact: nameFact,
                    category: "identity",
                    memoryType: "semantic",
                    importance: 5,
                  });
                }
              }
            } catch {
              // non-critical profile update
            }
          }

          if (addressedToBot) {
            recordOwnerActivity(db, verifiedSender, msgTime, isGroup ? undefined : chatId);

            const sleepCheckTime = type === "append" ? Date.now() : msgTime;
            const isFinanceNote = Boolean(messageText && detectExpenseIntent(messageText));
            const isModeInteraction =
              /^[./]mode\b/i.test(messageText.trim()) ||
              isStudyModeActive(db, studyModeKey(chatId, verifiedSender, false));
            if (!isGroup && isOwner(verifiedSender) && !isFinanceNote && !isModeInteraction && isAikoSleeping(db, sleepCheckTime)) {
              const isWakeCmd = /^\.(?:bangun|wake)\b/i.test(messageText);
              if (isWakeCmd) {
                wakeUpAiko(db, sleepCheckTime);
                await sock.sendMessage(chatId, { text: "Hoammm... Aku udah bangun kok sayang 🥱🌸" }, replyOptions);
              } else {
                recordMissedMessageDuringSleep(db, messageText, msgTime);
              }
              continue;
            }

            // Last Chat Request: user asks "last chat di aku yah" -> react with love/emoji without sending text
            if (!isCommand && (!isGroup || isOwner(verifiedSender) || !db.getSetting("features:group_moderation_only", false)) && isLastChatRequest(messageText) && (!isOwnerOnlyMode(db) || allowedInChat)) {
              try {
                await sock.sendMessage(chatId, {
                  react: {
                    text: "❤️",
                    key: m.key,
                  },
                });
              } catch (err) {
                console.warn("[Router] Last chat reaction failed:", err);
              }
              continue;
            }
          }
        }

        // Anti-link & Anti-toxic enforcement in groups (reuses one admin lookup when either filter is active)
        let cachedAdminStatus: AdminCheckResult | null = null;
        if (isGroup && messageText && (!isCommand || /^\.{2,}/.test(messageText))) {
          const checkLink = !isCommand && isAntiLinkEnabled(db, chatId);
          const checkToxic = isAntiToxicEnabled(db, chatId);
          if (checkLink || checkToxic) {
            cachedAdminStatus = await checkAdminStatus(
              sock,
              chatId,
              senderId,
            );
            const { isSenderAdmin, isBotAdmin } = cachedAdminStatus;
            if (checkLink) {
              const antiLinkRes = await processAntiLink(
                sock,
                db,
                chatId,
                senderId,
                messageText,
                m.key,
                isSenderAdmin,
                isBotAdmin,
              );
              if (antiLinkRes.handled) {
                if (antiLinkRes.action === "warned" || antiLinkRes.action === "kicked") {
                  const senderKey = m.key as typeof m.key & {
                    participantPn?: string;
                    participantAlt?: string;
                  };
                  const warnedUserId = await senderPhone(
                    sock,
                    senderId,
                    chatId,
                    senderKey.participantPn || senderKey.participantAlt,
                    db,
                  );
                  const wibNow = getWibCalendarParts(msgTime);
                  db.penalizeGroupMemberPoints(chatId, warnedUserId, WARN_EXP_PENALTY, wibNow.weekKey, wibNow.monthKey);
                  if (warnedUserId !== senderId && !db.getGroupMemberActivity(chatId, warnedUserId)) {
                    db.penalizeGroupMemberPoints(chatId, senderId, WARN_EXP_PENALTY, wibNow.weekKey, wibNow.monthKey);
                  }
                }
                continue;
              }
            }
            if (checkToxic) {
              const antiToxicRes = await processAntiToxic(
                sock,
                db,
                chatId,
                senderId,
                messageText,
                m.key,
                isSenderAdmin,
                isBotAdmin,
              );
              if (antiToxicRes.handled) {
                // Deduct 15 EXP when warned/kicked, or 5 EXP in delete-only mode
                const senderKey = m.key as typeof m.key & {
                  participantPn?: string;
                  participantAlt?: string;
                };
                const toxicUserId = await senderPhone(
                  sock,
                  senderId,
                  chatId,
                  senderKey.participantPn || senderKey.participantAlt,
                  db,
                );
                const wibNow = getWibCalendarParts(msgTime);
                const penalty =
                  antiToxicRes.action === "warned" || antiToxicRes.action === "kicked"
                    ? WARN_EXP_PENALTY
                    : 5;
                db.penalizeGroupMemberPoints(
                  chatId,
                  toxicUserId,
                  penalty,
                  wibNow.weekKey,
                  wibNow.monthKey,
                );
                if (toxicUserId !== senderId && !db.getGroupMemberActivity(chatId, toxicUserId)) {
                  db.penalizeGroupMemberPoints(
                    chatId,
                    senderId,
                    penalty,
                    wibNow.weekKey,
                    wibNow.monthKey,
                  );
                }
                continue;
              }
            }
          }
        }

        if (isGroup && !isOwner(verifiedSender) && db.getSetting("features:group_moderation_only", false)) {
          const command = isCommand ? messageText.slice(1).trim().split(/\s+/)[0].toLowerCase() : "";
          if (!moderationOnlyCommands.has(command)) {
            if (isCommand) {
              const noticeKey = `group-maintenance-notice:${chatId}:${verifiedSender}`;
              const now = Date.now();
              if (now >= db.getSetting(noticeKey, 0)) {
                db.setSetting(noticeKey, now + 5 * 60_000);
                await sock.sendMessage(chatId, { text: "Maaf untuk saat ini beberapa command sedang dibatasi untuk pembaruan besok" }, replyOptions);
              }
            }
            continue;
          }
        }

        // Record clean group message activity & daily WIB streak (runs even in Owner-Only mode so member rankings stay live)
        if (isGroup && !isCommand && messageText) {
          try {
            const senderKey = m.key as typeof m.key & {
              participantPn?: string;
              participantAlt?: string;
            };
            const activityUserId = await senderPhone(
              sock,
              senderId,
              chatId,
              senderKey.participantPn || senderKey.participantAlt,
              db,
            );
            const isAdminMember =
              cachedAdminStatus?.isSenderAdmin ??
              (typeof sock.groupMetadata === "function"
                ? (await checkAdminStatus(sock, chatId, senderId)).isSenderAdmin
                : false);
            const activityMemoryKey = resolveMemoryUserKey(activityUserId, chatId);
            const profile = db.getUserProfile(activityMemoryKey);
            const displayName = profile?.rememberedName || senderName || "Member";
            recordGroupActivity(db, {
              groupId: chatId,
              userId: activityUserId,
              displayName,
              isAdmin: isAdminMember,
              messageText,
              nowMs: msgTime,
            });
          } catch {
            // non-critical activity tracking
          }
        }

        // --- OWNER-ONLY RESTRICTION ---
        const commandNamePreview = isCommand
          ? messageText.slice(1).trim().split(/\s+/)[0]?.toLowerCase()
          : "";
        const quotaActiveInGroup = isGroup && isGroupQuotaEnabled(db, chatId);
        const isMemberPublicGroupCommand =
          isGroup && isCommand && MEMBER_ALLOWED_GROUP_COMMANDS.has(commandNamePreview);
        const isMemberQuotaGroupAction =
          quotaActiveInGroup &&
          ((isCommand &&
            (MEMBER_QUOTA_MEDIA_COMMANDS.has(commandNamePreview) ||
              commandNamePreview === "vn" ||
              commandNamePreview === "mode")) ||
            (!isCommand && addressedToBot));
        const ownerOnly = isOwnerOnlyMode(db);
        if (
          ownerOnly &&
          !allowedInChat &&
          !isMemberPublicGroupCommand &&
          !isMemberQuotaGroupAction
        ) {
          if (!isGroup) {
            // Private Chat (DM) from non-owner
            const lastNotified = nonOwnerNotifiedTimes.get(verifiedSender) || 0;
            if (Date.now() - lastNotified > 6 * 3600 * 1000) {
              nonOwnerNotifiedTimes.set(verifiedSender, Date.now());
              await sock.sendMessage(
                chatId,
                {
                  text: "Maaf ya, AIKO.OS saat ini disetel khusus untuk owner secara privat dan tidak dapat menerima pesan dari nomor lain 🌸",
                },
                replyOptions,
              );
            }
          }
          continue;
        }

        const consumeGroupQuotaOrDeny = async (kind: "ai" | "media") => {
          if (!isGroup) return null;
          const isAdminSender =
            cachedAdminStatus?.isSenderAdmin ??
            (typeof sock.groupMetadata === "function"
              ? (await checkAdminStatus(sock, chatId, senderId)).isSenderAdmin
              : false);
          const decision = consumeGroupFeatureQuota(db, {
            groupId: chatId,
            userId: verifiedSender,
            isOwner: isOwner(verifiedSender),
            isAdmin: isAdminSender,
            kind,
          });
          if (!decision.allowed) {
            const noticeKey = `quota-notice:${chatId}:${verifiedSender}:${kind}`;
            if (db.getSetting(noticeKey, "") === decision.dateKey) return false as const;
            db.setSetting(noticeKey, decision.dateKey);
            await sock.sendMessage(
              chatId,
              { text: decision.denialMessage || "Kuota harian kamu sudah habis." },
              replyOptions,
            );
            return false as const;
          }
          return decision;
        };

        if (isCommand) {
          const parts = messageText.slice(1).trim().split(/\s+/);
          const command = parts[0]?.toLowerCase();
          const args = parts.slice(1);
          if (isGroup && adminGroupCommands.has(command) && !senderIsGroupAdmin && !isOwner(verifiedSender)) continue;
          if (isGroup && !isOwner(verifiedSender) && (command === "me" || command === "rank" || command === "global")) {
            const key = `rank-cooldown:${chatId}:${verifiedSender}:${command}`;
            const now = Date.now();
            if (now < db.getSetting(key, 0)) continue;
            db.setSetting(key, now + 5 * 60_000);
          }

          console.log(
            `[Router] Received command: .${command} from ${senderName} in ${chatId}`,
          );

          const isSwLinkCommand = command === "sw" && (args.length >= 1 || isGroup || !isOwner(verifiedSender));
          const dlMaintenance = (DOWNLOADER_MAINTENANCE_COMMANDS.has(command) || isSwLinkCommand)
            ? getDownloaderMaintenanceState()
            : { active: false, untilMs: null };
          if (dlMaintenance.active && !isOwner(verifiedSender)) {
            const clockStr = dlMaintenance.untilMs ? formatWibClock(dlMaintenance.untilMs) : "";
            const untilText = dlMaintenance.untilMs
              ? ` Coba lagi nanti jam ${clockStr}${clockStr === "22:00 WIB" ? " (jam 10 malam)" : ""} ya.`
              : " Untuk sementara hanya owner yang bisa mengaksesnya, mohon tunggu sampai selesai ya.";
            await sock.sendMessage(
              chatId,
              {
                text: `Fitur .${command} sedang dalam pembaruan oleh owner (vlio).${untilText}`,
              },
              replyOptions,
            );
            continue;
          }

          if (
            ["warn", "buka", "tutup"].includes(command) &&
            (!globalFeatures.moderation ||
              (groupSettings && !groupSettings.moderationEnabled))
          ) {
            await sock.sendMessage(
              chatId,
              { text: "Moderasi dinonaktifkan untuk grup ini." },
              replyOptions,
            );
            continue;
          }
          switch (command) {
            case "owneronly":
            case "lockdown": {
              if (!isOwner(verifiedSender)) {
                if (isGroup) continue;
                await sock.sendMessage(chatId, { text: "Hanya pemilik/owner yang bisa mengubah pengaturan ini." }, replyOptions);
                continue;
              }
              const sub = args[0]?.toLowerCase();
              if (sub === "on" || sub === "aktif" || sub === "enable") {
                db.setSetting("features:owner_only", true);
                await sock.sendMessage(chatId, { text: "🔒 *Mode Khusus Owner DIAKTIFKAN.*\nSekarang AIKO.OS hanya merespons pesan dan perintah dari nomor kamu." }, replyOptions);
              } else if (sub === "off" || sub === "mati" || sub === "disable") {
                db.setSetting("features:owner_only", false);
                await sock.sendMessage(chatId, { text: "🔓 *Mode Khusus Owner DINONAKTIFKAN.*\nAIKO.OS sekarang dapat merespons nomor lain sesuai izin grup/fitur." }, replyOptions);
              } else {
                const current = isOwnerOnlyMode(db);
                await sock.sendMessage(chatId, {
                  text: `Status Mode Khusus Owner: *${current ? "AKTIF (Terkunci untuk Nomor Owner Saja)" : "NONAKTIF (Terbuka)"}*\n\nGunakan:\n• *.owneronly on* untuk mengaktifkan\n• *.owneronly off* untuk menonaktifkan`,
                }, replyOptions);
              }
              continue;
            }
            case "maintenancedl":
            case "mtndl": {
              if (!isOwner(verifiedSender)) {
                if (isGroup) continue;
                await sock.sendMessage(chatId, { text: "Hanya pemilik/owner (vlio) yang bisa mengubah mode maintenance ini." }, replyOptions);
                continue;
              }
              const sub = args[0]?.toLowerCase();
              if (sub === "on" || sub === "aktif" || sub === "enable") {
                db.setSetting("features:downloader_maintenance", true);
                db.setSetting("features:downloader_maintenance_until", null);
                await sock.sendMessage(chatId, { text: "Mode pembaruan downloader (.ig, .tt, .tiktok, .ttm) DIAKTIFKAN. Hanya owner (vlio) yang bisa mengaksesnya." }, replyOptions);
              } else if (sub === "off" || sub === "mati" || sub === "disable") {
                db.setSetting("features:downloader_maintenance", false);
                db.setSetting("features:downloader_maintenance_until", null);
                await sock.sendMessage(chatId, { text: "Mode pembaruan downloader (.ig, .tt, .tiktok, .ttm) DINONAKTIFKAN. Semua pengguna bisa mengakses kembali." }, replyOptions);
              } else {
                const st = getDownloaderMaintenanceState();
                const statusLabel = st.active
                  ? st.untilMs
                    ? `AKTIF (terbuka otomatis jam ${formatWibClock(st.untilMs)})`
                    : "AKTIF (Khusus Owner)"
                  : "NONAKTIF (Terbuka)";
                await sock.sendMessage(chatId, {
                  text: `Status pembaruan downloader (.ig, .tt, .tiktok, .ttm): *${statusLabel}*\n\nGunakan:\n• *.maintenancedl on* untuk mengaktifkan\n• *.maintenancedl off* untuk menonaktifkan`,
                }, replyOptions);
              }
              continue;
            }
            case "aichat": {
              if (!isGroup) {
                await sock.sendMessage(chatId, { text: "Kirim .aichat di grup yang ingin diatur." }, replyOptions);
                continue;
              }
              const mode = args[0]?.toLowerCase();
              if (args.length === 1 && (mode === "on" || mode === "off")) {
                groupSettings = db.updateGroupSettings(chatId, { aiChatEnabled: mode === "on" });
                broadcastWs?.("group_update", groupSettings);
                await sock.sendMessage(chatId, { text: mode === "off"
                  ? "Chat AI di grup ini dimatikan, termasuk balasan gambar yang memakai token. Perintah stiker, unduh media, dan administrasi grup tetap tersedia. Permintaan AI yang sudah berjalan mungkin masih selesai."
                  : "Chat AI di grup ini diaktifkan. Tag atau balas pesan Aiko untuk ngobrol." }, replyOptions);
              } else {
                const enabled = db.getGroupSettings(chatId).aiChatEnabled;
                await sock.sendMessage(chatId, { text: `Chat AI grup ini ${enabled ? "aktif" : "nonaktif"}.\nGunakan .aichat off untuk mematikan atau .aichat on untuk mengaktifkan.` }, replyOptions);
              }
              continue;
            }
            case "settutup":
            case "setbuka":
            case "setwarn": {
              if (!isGroup) {
                await sock.sendMessage(chatId, { text: "Perintah ini dipakai di grup yang mau diatur ya." }, replyOptions);
                continue;
              }
              try {
                if (args.length !== 1) throw new Error(command === "setwarn"
                  ? "Contoh: .setmaxwarn 5 (angka 1–100)."
                  : `Contoh: .${command} ${command === "settutup" ? "22:00" : "07:00"}, atau .${command} off.`);
                let text: string;
                if (command === "setwarn") {
                  if (!/^\d{1,3}$/.test(args[0]) || Number(args[0]) < 1 || Number(args[0]) > 100)
                    throw new Error("Batas warn harus angka bulat 1–100 ya.");
                  const limit = Number(args[0]);
                  db.setSetting("max-warn:" + chatId, limit);
                  text = `Batas warn grup ini jadi ${limit}. Berlaku saat peringatan berikutnya; warn lama tetap tersimpan.`;
                } else {
                  const opening = command === "setbuka";
                  const schedule = updateScheduleTime(db, chatId, opening ? "open" : "close", args[0]);
                  const label = opening ? "buka" : "tutup";
                  const enabled = opening ? schedule.openEnabled : schedule.enabled;
                  text = enabled
                    ? `Jadwal ${label} grup aktif pukul ${opening ? schedule.openTime : schedule.closeTime} (${schedule.timezone}).`
                    : `Jadwal ${label} grup dinonaktifkan.`;
                  if (enabled) text += " Pastikan Aiko admin, moderasi aktif, dan backend menyala.";
                }
                broadcastWs?.("group_update", { groupId: chatId, ...groupControls(db, chatId), maxWarnings: maxWarnings(db, chatId) });
                await sock.sendMessage(chatId, { text }, replyOptions);
              } catch (error) {
                await sock.sendMessage(chatId, { text: error instanceof Error ? error.message : "Pengaturan belum berhasil disimpan." }, replyOptions);
              }
              continue;
            }

            // --- AIKO LIFE & CURHAT (AIKO 3.6.2 LOTUS) ---
            case "curhataiko": {
              const catArg = args[0]?.toLowerCase();
              const category = catArg === "sedih" || catArg === "senang" || catArg === "susah" ? catArg : undefined;
              const event = pickRandomLifeStory(category);
              setAikoActiveLifeEvent(db, event);
              await sock.sendMessage(chatId, { text: event.story }, replyOptions);
              continue;
            }

            // --- LONG-TERM MEMORY COMMANDS ---
            case "ingat": {
              const fact = args.join(" ").trim();
              if (!fact) {
                await sock.sendMessage(
                  chatId,
                  {
                    text: "Contoh: *.ingat ulang tahunku 15 Mei* atau *.ingat aku suka sushi*",
                  },
                  replyOptions,
                );
                continue;
              }
              const res = saveUserMemory(db, memoryUserKey, fact);
              await sock.sendMessage(chatId, { text: res.replyText }, replyOptions);
              continue;
            }
            case "memori":
            case "ingatan": {
              const memories = db.getMemories(memoryUserKey, 25);
              const text = formatUserMemoryList(memories);
              await sock.sendMessage(chatId, { text }, replyOptions);
              continue;
            }
            case "lupa": {
              const id = Number(args[0]);
              if (!id || !Number.isInteger(id)) {
                await sock.sendMessage(
                  chatId,
                  {
                    text: "Contoh: *.lupa 1* (masukkan ID nomor memori yang mau dihapus. Cek ID lewat *.memori*).",
                  },
                  replyOptions,
                );
                continue;
              }
              const ok = db.deleteMemory(memoryUserKey, id);
              await sock.sendMessage(
                chatId,
                {
                  text: ok
                    ? `Catatan memori ID #${id} udah dihapus ya!`
                    : `Catatan memori ID #${id} tidak ditemukan.`,
                },
                replyOptions,
              );
              continue;
            }
            case "lupasemua": {
              const count = db.clearMemories(memoryUserKey);
              await sock.sendMessage(
                chatId,
                {
                  text:
                    count > 0
                      ? `Semua catatan memori kamu (${count} catatan) udah dibersihkan.`
                      : "Kamu belum punya catatan memori untuk dibersihkan.",
                },
                replyOptions,
              );
              continue;
            }
            case "statusrelasi":
            case "relasi":
            case "tahaprelasi": {
              const rel = db.getRelationshipState(verifiedSender);
              const mood = db.getMoodState();
              const stageInfo = STAGES[rel.stage] || STAGES.friend;
              const text =
                `🌸 *Status Hubungan Kamu & Aiko* 🌸\n\n` +
                `• *Tahap Hubungan:* ${stageInfo.label} (Level ${rel.stageLevel}/5)\n` +
                `• *Deskripsi:* ${stageInfo.description}\n` +
                `• *Ikatan Jangka Panjang:* ${rel.longTermBond}/100\n` +
                `• *Kepercayaan:* ${rel.trustScore}/100\n` +
                `• *Status Konflik:* ${
                  rel.activeConflictStatus === "active"
                    ? "⚠️ Ada Masalah / Ngambek"
                    : rel.activeConflictStatus === "resolved"
                      ? "✨ Selesai Dimaafkan / Harmonis"
                      : "Aman & Harmonis"
                }\n` +
                `• *Suasana Hati Aiko Saat Ini:* ${mood.expression} (Affection: ${mood.affection}%)`;
              await sock.sendMessage(chatId, { text }, replyOptions);
              continue;
            }
            case "rekapmingguan":
            case "rekaprelasi": {
              const recap = generateWeeklyRecap(db, verifiedSender);
              await sock.sendMessage(chatId, { text: recap.recapText }, replyOptions);
              continue;
            }

            // --- PERSONAL REMINDER COMMANDS ---
            case "remind":
            case "ingatkan": {
              const payload = args.join(" ").trim();
              if (!payload) {
                await sock.sendMessage(
                  chatId,
                  {
                    text: "Contoh:\n• *.remind 10 menit | angkat jemuran*\n• *.remind besok 07:00 | ada meeting pagi*\n• *.remind nanti malam jam 8 | belajar*",
                  },
                  replyOptions,
                );
                continue;
              }
              const parsed = parseNaturalReminder("ingatkan " + payload, new Date());
              if (!parsed) {
                await sock.sendMessage(
                  chatId,
                  {
                    text: "Format waktu belum pas nih. Contoh:\n• *.remind 15 menit | cek oven*\n• *.remind besok jam 07:00 | meeting pagi*\n• *.remind nanti jam 19:00 | makan malam*",
                  },
                  replyOptions,
                );
                continue;
              }
              const remId = db.createReminder(
                verifiedSender,
                chatId,
                parsed.message,
                parsed.dueTime,
                parsed.dueDateStr,
              );
              await sock.sendMessage(
                chatId,
                {
                  text: `⏰ *Pengingat Dicatat!* (ID: #${remId})\nNanti pada *${parsed.dueDateStr}*, Aiko akan ingatkan:\n"${parsed.message}"`,
                },
                replyOptions,
              );
              continue;
            }
            case "reminders":
            case "daftarpengingat": {
              const list = db.getUserReminders(verifiedSender, true);
              if (!list.length) {
                await sock.sendMessage(
                  chatId,
                  {
                    text: "Kamu belum punya pengingat yang aktif. Buat dengan *.remind 10 menit | tugas* ya!",
                  },
                  replyOptions,
                );
                continue;
              }
              const lines = list.map(
                (r) => `• [ID: #${r.id}] ${r.dueDateStr}\n  "${r.message}"`,
              );
              await sock.sendMessage(
                chatId,
                {
                  text: `⏰ *Daftar Pengingat Aktif Kamu:*\n${lines.join("\n\n")}\n\n_Ketik *.batalremind <ID>* untuk membatalkan._`,
                },
                replyOptions,
              );
              continue;
            }
            case "batalremind":
            case "cancelremind": {
              const id = Number(args[0]);
              if (!id || !Number.isInteger(id)) {
                await sock.sendMessage(
                  chatId,
                  {
                    text: "Contoh: *.batalremind 1* (masukkan nomor ID pengingat. Cek ID lewat *.reminders*).",
                  },
                  replyOptions,
                );
                continue;
              }
              const ok = db.cancelReminder(verifiedSender, id);
              await sock.sendMessage(
                chatId,
                {
                  text: ok
                    ? `Pengingat ID #${id} berhasil dibatalkan.`
                    : `Pengingat ID #${id} tidak ditemukan atau sudah selesai.`,
                },
                replyOptions,
              );
              continue;
            }

            // --- MOOD & DIARY COMPANION COMMANDS (AIKO 3.3 LOTUS) ---
            case "curhat":
            case "cerita": {
              const story = args.join(" ").trim();
              if (!story) {
                await sock.sendMessage(
                  chatId,
                  {
                    text: "🌸 *Ruang Aman Curhat Aiko*\nSini cerita aja apa yang lagi kamu rasain hari ini~ Kamu bisa ketik:\n• *.curhat hari ini aku capek banget karena banyak tugas*\n• *.curhat aku senang banget hari ini semuanya lancar*\n\nAtau langsung cerita santai di chat pribadi bareng Aiko ya! 🫂🌷",
                  },
                  replyOptions,
                );
                continue;
              }
              const res = recordMoodAndBuildReply(db, verifiedSender, story, "curhat");
              await sock.sendMessage(chatId, { text: res.replyText }, replyOptions);
              continue;
            }
            case "diary":
            case "jurnal": {
              const entry = args.join(" ").trim();
              if (!entry) {
                const history = db.getUserMoodHistory(verifiedSender, 7, 30);
                await sock.sendMessage(
                  chatId,
                  { text: formatWeeklyMoodReport(history) },
                  replyOptions,
                );
                continue;
              }
              const res = recordMoodAndBuildReply(db, verifiedSender, entry, "diary");
              await sock.sendMessage(chatId, { text: res.replyText }, replyOptions);
              continue;
            }
            case "mood":
            case "catatmood": {
              const feeling = args.join(" ").trim();
              if (!feeling) {
                const history = db.getUserMoodHistory(verifiedSender, 7, 30);
                await sock.sendMessage(
                  chatId,
                  { text: formatWeeklyMoodReport(history) },
                  replyOptions,
                );
                continue;
              }
              const res = recordMoodAndBuildReply(db, verifiedSender, feeling, "mood");
              await sock.sendMessage(chatId, { text: res.replyText }, replyOptions);
              continue;
            }
            case "moodku":
            case "rekapmood":
            case "moodtrack": {
              const history = db.getUserMoodHistory(verifiedSender, 7, 30);
              await sock.sendMessage(
                chatId,
                { text: formatWeeklyMoodReport(history) },
                replyOptions,
              );
              continue;
            }
            case "hapusmood":
            case "hapusdiary":
            case "hapusjurnal": {
              const id = Number(args[0]);
              if (!id || !Number.isInteger(id)) {
                await sock.sendMessage(
                  chatId,
                  {
                    text: "Contoh: *.hapusmood 1* (masukkan ID nomor catatan mood/jurnal yang ingin dihapus. Cek ID lewat *.moodku*).",
                  },
                  replyOptions,
                );
                continue;
              }
              const ok = db.deleteUserMood(verifiedSender, id);
              await sock.sendMessage(
                chatId,
                {
                  text: ok
                    ? `Catatan mood/jurnal ID #${id} berhasil dihapus ya! 🌸`
                    : `Catatan mood/jurnal ID #${id} tidak ditemukan.`,
                },
                replyOptions,
              );
              continue;
            }

            // --- HOMEWORK & ASSIGNMENTS (AIKO 3.5 LOTUS) ---
            case "pr":
            case "tugas": {
              const sub = args[0]?.toLowerCase();
              if (sub === "tambah" || sub === "add") {
                const rest = args.slice(1).join(" ");
                const parts = rest.split("|").map((s) => s.trim());
                if (parts.length < 2) {
                  await sock.sendMessage(
                    chatId,
                    {
                      text: "Contoh: *.tugas tambah Matematika | PR Halaman 50 | Besok jam 10*\nFormat: *.tugas tambah <Mapel> | <Judul PR> | [Deadline]*",
                    },
                    replyOptions,
                  );
                  continue;
                }
                const subject = parts[0];
                const title = parts[1];
                const deadlineStr = parts[2] || "";
                const id = db.addHomework(lifeUserId, title, subject, null, deadlineStr);
                await sock.sendMessage(
                  chatId,
                  {
                    text: `📝 *PR Berhasil Ditambahkan!* (ID: #${id})\n• Mata Pelajaran: *${subject}*\n• Tugas: *${title}*${deadlineStr ? `\n• Deadline: *${deadlineStr}*` : ""}\n\nSemangat ngerjainnya yaa! 💕`,
                  },
                  replyOptions,
                );
                continue;
              }
              if (sub === "selesai" || sub === "done" || sub === "centang") {
                const id = Number(args[1]);
                if (!id || !Number.isInteger(id)) {
                  await sock.sendMessage(
                    chatId,
                    {
                      text: "Contoh: *.tugas selesai 1* (masukkan nomor ID tugas. Cek ID lewat *.tugas*).",
                    },
                    replyOptions,
                  );
                  continue;
                }
                const ok = db.completeHomework(lifeUserId, id);
                await sock.sendMessage(
                  chatId,
                  {
                    text: ok
                      ? `🎉 Tugas PR ID #${id} berhasil dicentang selesai! Hebat banget kamu ✨`
                      : `Tugas PR ID #${id} tidak ditemukan.`,
                  },
                  replyOptions,
                );
                continue;
              }
              if (sub === "hapus" || sub === "del" || sub === "delete") {
                const id = Number(args[1]);
                if (!id || !Number.isInteger(id)) {
                  await sock.sendMessage(
                    chatId,
                    {
                      text: "Contoh: *.tugas hapus 1* (masukkan nomor ID tugas).",
                    },
                    replyOptions,
                  );
                  continue;
                }
                const ok = db.deleteHomework(lifeUserId, id);
                await sock.sendMessage(
                  chatId,
                  {
                    text: ok
                      ? `Tugas PR ID #${id} berhasil dihapus.`
                      : `Tugas PR ID #${id} tidak ditemukan.`,
                  },
                  replyOptions,
                );
                continue;
              }
              const list = db.getHomeworkList(lifeUserId);
              await sock.sendMessage(
                chatId,
                {
                  text: formatHomeworkListForWhatsApp(list),
                },
                replyOptions,
              );
              continue;
            }

            // --- FINANCIAL BUDGETING (AIKO 3.5 LOTUS) ---
            case "koreksi":
            case "ralat": {
              const rest = args.join(" ");
              const parts = rest.split("|").map((s) => s.trim());
              let targetId: number | null = null;
              let targetQuery: string | undefined = undefined;
              let newAmt: number | null = null;

              if (parts.length >= 2) {
                const maybeId = Number(parts[0]);
                if (Number.isInteger(maybeId) && maybeId > 0) {
                  targetId = maybeId;
                } else {
                  targetQuery = parts[0];
                }
                newAmt = parseAmount(parts[1]);
              } else if (parts.length === 1 && parts[0]) {
                newAmt = parseAmount(parts[0]);
                const nonAmt = parts[0]
                  .replace(/(?:rp\.?\s*)?\b\d+(?:[.,]\d+)?\s*(?:jt|juta|rb|ribu|k|r)\b/gi, "")
                  .replace(/(?:rp\.?\s*)?\b\d{1,3}(?:\.\d{3})+\b/gi, "")
                  .replace(/(?:rp\.?\s*)?\b\d+\b/gi, "")
                  .trim();
                if (nonAmt.length >= 2) {
                  targetQuery = nonAmt;
                }
              }

              if (!newAmt || newAmt <= 0) {
                await sock.sendMessage(
                  chatId,
                  {
                    text: "Contoh: *.koreksi 15rb* (koreksi belanjaan terakhir) atau *.koreksi kupat tahu | 15rb*",
                  },
                  replyOptions,
                );
                continue;
              }

              const recent = db.getRecentExpenses(lifeUserId, 15);
              if (!recent.length) {
                await sock.sendMessage(
                  chatId,
                  { text: "Belum ada catatan pengeluaran yang bisa dikoreksi nih." },
                  replyOptions,
                );
                continue;
              }

              let target = recent[0];
              if (targetId) {
                const found = recent.find((e) => e.id === targetId);
                if (found) target = found;
              } else if (targetQuery) {
                const qWords = targetQuery.toLowerCase().split(/\s+/).filter((w) => w.length >= 2);
                const found = recent.find((e) => qWords.some((w) => e.description.toLowerCase().includes(w)));
                if (found) target = found;
              }

              const oldAmount = target.amount;
              db.updateExpense(lifeUserId, target.id, { amount: newAmt });
              const status = calculateDailyBudgetStatus(db, lifeUserId);
              if (broadcastWs) {
                broadcastWs("finance_update", {
                  budget: db.getUserBudget(lifeUserId),
                  status,
                  expenses: db.getRecentExpenses(lifeUserId, 30),
                  incomes: db.getRecentIncomes(lifeUserId, 30),
                });
              }
              await sock.sendMessage(
                chatId,
                {
                  text: status
                    ? formatNaturalCorrectionReply(status, target.description, oldAmount, newAmt)
                    : `Catatan pengeluaran *[${target.description}]* berhasil dikoreksi dari Rp${oldAmount.toLocaleString("id-ID")} jadi Rp${newAmt.toLocaleString("id-ID")}.`,
                },
                replyOptions,
              );
              continue;
            }

            case "uang":
            case "budget": {
              const sub = args[0]?.toLowerCase();
              const broadcastFinance = (st: any) => {
                if (broadcastWs) {
                  broadcastWs("finance_update", {
                    budget: db.getUserBudget(lifeUserId),
                    status: st,
                    expenses: db.getRecentExpenses(lifeUserId, 30),
                    incomes: db.getRecentIncomes(lifeUserId, 30),
                  });
                }
              };

              if (sub === "set") {
                const rest = args.slice(1).join(" ");
                const amt = parseAmount(rest);
                if (!amt || amt < 1000) {
                  await sock.sendMessage(
                    chatId,
                    {
                      text: "Contoh: *.uang set 650000* atau *.uang set 650rb minggu* (atur jatah uang saku mingguanmu dan hari masuknya).",
                    },
                    replyOptions,
                  );
                  continue;
                }
                const day = parseDayName(rest);
                const safeDay = day !== null ? day : undefined;
                const { weekStartDate } = getWeekBoundaries(new Date(), safeDay ?? 0);
                db.setUserWeeklyBudget(lifeUserId, amt, weekStartDate, safeDay);
                const status = calculateDailyBudgetStatus(db, lifeUserId);
                broadcastFinance(status);
                await sock.sendMessage(
                  chatId,
                  {
                    text: status
                      ? `💰 Uang saku mingguan berhasil diatur ke *Rp${amt.toLocaleString("id-ID")}* (setiap hari *${status.allowanceDayName}*)!\n\n` +
                        formatBudgetStatusForWhatsApp(status)
                      : `Uang saku mingguan berhasil diatur ke *Rp${amt.toLocaleString("id-ID")}*.`,
                  },
                  replyOptions,
                );
                continue;
              }
              if (sub === "sisa" || sub === "saldo") {
                const rest = args.slice(1).join(" ");
                const amt = parseAmount(rest);
                if (!amt || amt < 0) {
                  await sock.sendMessage(
                    chatId,
                    {
                      text: "Contoh: *.uang sisa 214rb* atau *.uang sisa 214000* (perbarui sisa uang sakumu saat ini).",
                    },
                    replyOptions,
                  );
                  continue;
                }
                const status = adjustRemainingBalance(db, lifeUserId, amt);
                broadcastFinance(status);
                await sock.sendMessage(
                  chatId,
                  {
                    text: `💰 Sisa uang saku berhasil diperbarui ke *Rp${amt.toLocaleString("id-ID")}*!\n\n` +
                      `💡 *Solusi Aiko:*\n${status.advice}\n\n` +
                      formatBudgetStatusForWhatsApp(status),
                  },
                  replyOptions,
                );
                continue;
              }
              if (sub === "hari" || sub === "jadwal") {
                const dayStr = args.slice(1).join(" ");
                const day = parseDayName(dayStr);
                if (day === null) {
                  await sock.sendMessage(
                    chatId,
                    {
                      text: "Pilih hari apa kamu biasa dikasih uang saku yaa. Contoh: *.uang hari minggu* atau *.uang hari senin*",
                    },
                    replyOptions,
                  );
                  continue;
                }
                db.setUserAllowanceDay(lifeUserId, day);
                const status = calculateDailyBudgetStatus(db, lifeUserId);
                broadcastFinance(status);
                await sock.sendMessage(
                  chatId,
                  {
                    text: `🗓️ Jadwal uang saku berhasil diatur setiap hari *${DAY_NAMES_ID[day]}*!\n\n` +
                      (status ? formatBudgetStatusForWhatsApp(status) : ""),
                  },
                  replyOptions,
                );
                continue;
              }
              if (sub === "masuk" || sub === "topup" || sub === "income") {
                const rest = args.slice(1).join(" ");
                const parts = rest.split("|").map((s) => s.trim());
                const amt = parseAmount(parts[0]);
                if (!amt || amt <= 0) {
                  await sock.sendMessage(
                    chatId,
                    {
                      text: "Contoh: *.uang masuk 650000* atau *.uang masuk 200rb | bonus kerjaan*",
                    },
                    replyOptions,
                  );
                  continue;
                }
                const desc = parts[1] || "Uang Saku / Pemasukan";
                db.addIncome(lifeUserId, amt, desc);
                const status = calculateDailyBudgetStatus(db, lifeUserId);
                broadcastFinance(status);
                const advicePart = status ? `\n\n💡 *Solusi Aiko:*\n${status.advice}` : "";
                await sock.sendMessage(
                  chatId,
                  {
                    text: `💵 *Pemasukan Dicatat: Rp${amt.toLocaleString("id-ID")}*\nKeterangan: ${desc}${advicePart}`,
                  },
                  replyOptions,
                );
                continue;
              }
              if (sub === "catat" || sub === "tambah" || sub === "beli") {
                const rest = args.slice(1).join(" ");
                const parts = rest.split("|").map((s) => s.trim());
                const amt = parseAmount(parts[0]);
                if (!amt || amt <= 0) {
                  await sock.sendMessage(
                    chatId,
                    {
                      text: "Contoh: *.uang catat 25000 | makan siang* atau *.uang catat 60rb | fotocopy mendadak*",
                    },
                    replyOptions,
                  );
                  continue;
                }
                const desc = parts[1] || "Pengeluaran";
                db.addExpense(lifeUserId, amt, desc);
                const status = calculateDailyBudgetStatus(db, lifeUserId);
                broadcastFinance(status);
                const advicePart = status ? `\n\n💡 *Solusi Aiko:*\n${status.advice}` : "";
                await sock.sendMessage(
                  chatId,
                  {
                    text: `💸 *Pengeluaran Dicatat: Rp${amt.toLocaleString("id-ID")}*\nKeterangan: ${desc}${advicePart}`,
                  },
                  replyOptions,
                );
                continue;
              }
              if (sub === "riwayat" || sub === "history") {
                const recent = db.getRecentExpenses(lifeUserId, 10);
                const recentIncomes = db.getRecentIncomes(lifeUserId, 5);
                if (!recent.length && !recentIncomes.length) {
                  await sock.sendMessage(
                    chatId,
                    { text: "Belum ada riwayat keuangan yang tercatat nih." },
                    replyOptions,
                  );
                  continue;
                }
                const expLines = recent.map(
                  (r) =>
                    `• [ID #${r.id}] ${r.date}: *Rp${r.amount.toLocaleString("id-ID")}* — ${r.description}`,
                );
                const incLines = recentIncomes.map(
                  (i) =>
                    `• [ID #${i.id}] ${i.date}: *+Rp${i.amount.toLocaleString("id-ID")}* — ${i.description}`,
                );
                let textOut = "";
                if (incLines.length) {
                  textOut += `💵 *Riwayat Pemasukan Terakhir:*\n${incLines.join("\n")}\n\n`;
                }
                if (expLines.length) {
                  textOut += `💸 *Riwayat Pengeluaran Terakhir:*\n${expLines.join("\n")}\n\n_Ketik '.uang hapus <ID>' untuk menghapus catatan._`;
                }
                await sock.sendMessage(
                  chatId,
                  { text: textOut.trim() },
                  replyOptions,
                );
                continue;
              }
              if (sub === "hapus" || sub === "del") {
                const id = Number(args[1]);
                if (!id || !Number.isInteger(id)) {
                  await sock.sendMessage(
                    chatId,
                    { text: "Contoh: *.uang hapus 1* (cek ID di *.uang riwayat*)." },
                    replyOptions,
                  );
                  continue;
                }
                const ok = db.deleteExpense(lifeUserId, id);
                const status = calculateDailyBudgetStatus(db, lifeUserId);
                broadcastFinance(status);
                await sock.sendMessage(
                  chatId,
                  {
                    text: ok
                      ? `Catatan pengeluaran ID #${id} berhasil dihapus.`
                      : `Catatan pengeluaran ID #${id} tidak ditemukan.`,
                  },
                  replyOptions,
                );
                continue;
              }
              if (sub === "koreksi" || sub === "ralat" || sub === "edit") {
                const rest = args.slice(1).join(" ");
                const parts = rest.split("|").map((s) => s.trim());
                let targetId: number | null = null;
                let targetQuery: string | undefined = undefined;
                let newAmt: number | null = null;

                if (parts.length >= 2) {
                  const maybeId = Number(parts[0]);
                  if (Number.isInteger(maybeId) && maybeId > 0) {
                    targetId = maybeId;
                  } else {
                    targetQuery = parts[0];
                  }
                  newAmt = parseAmount(parts[1]);
                } else if (parts.length === 1 && parts[0]) {
                  newAmt = parseAmount(parts[0]);
                  const nonAmt = parts[0]
                    .replace(/(?:rp\.?\s*)?\b\d+(?:[.,]\d+)?\s*(?:jt|juta|rb|ribu|k|r)\b/gi, "")
                    .replace(/(?:rp\.?\s*)?\b\d{1,3}(?:\.\d{3})+\b/gi, "")
                    .replace(/(?:rp\.?\s*)?\b\d+\b/gi, "")
                    .trim();
                  if (nonAmt.length >= 2) {
                    targetQuery = nonAmt;
                  }
                }

                if (!newAmt || newAmt <= 0) {
                  await sock.sendMessage(
                    chatId,
                    {
                      text: "Contoh: *.uang koreksi 15rb* (koreksi belanjaan terakhir) atau *.uang koreksi kupat tahu | 15rb*",
                    },
                    replyOptions,
                  );
                  continue;
                }

                const recent = db.getRecentExpenses(lifeUserId, 15);
                if (!recent.length) {
                  await sock.sendMessage(
                    chatId,
                    { text: "Belum ada catatan pengeluaran yang bisa dikoreksi nih." },
                    replyOptions,
                  );
                  continue;
                }

                let target = recent[0];
                if (targetId) {
                  const found = recent.find((e) => e.id === targetId);
                  if (found) target = found;
                } else if (targetQuery) {
                  const qWords = targetQuery.toLowerCase().split(/\s+/).filter((w) => w.length >= 2);
                  const found = recent.find((e) => qWords.some((w) => e.description.toLowerCase().includes(w)));
                  if (found) target = found;
                }

                const oldAmount = target.amount;
                db.updateExpense(lifeUserId, target.id, { amount: newAmt });
                const status = calculateDailyBudgetStatus(db, lifeUserId);
                broadcastFinance(status);
                await sock.sendMessage(
                  chatId,
                  {
                    text: status
                      ? formatNaturalCorrectionReply(status, target.description, oldAmount, newAmt)
                      : `Catatan pengeluaran *[${target.description}]* berhasil dikoreksi dari Rp${oldAmount.toLocaleString("id-ID")} jadi Rp${newAmt.toLocaleString("id-ID")}.`,
                  },
                  replyOptions,
                );
                continue;
              }
              const status = calculateDailyBudgetStatus(db, lifeUserId);
              if (!status) {
                await sock.sendMessage(
                  chatId,
                  {
                    text: `💰 *Manajemen Keuangan Aiko*\n\nKamu belum mengatur uang saku mingguanmu nih!\nAtur dulu yuk dengan ketik:\n*.uang set 650rb minggu*\n\nNanti Aiko bantu hitungin jatah harian ideal & kasih solusi kalau ada pengeluaran mendadak! ✨`,
                  },
                  replyOptions,
                );
                continue;
              }
              await sock.sendMessage(
                chatId,
                {
                  text: formatBudgetStatusForWhatsApp(status),
                },
                replyOptions,
              );
              continue;
            }

            // --- WISHLIST / CATATAN KEINGINAN (AIKO 3.5 LOTUS) ---
            case "wishlist":
            case "keinginan":
            case "todolist": {
              const sub = args[0]?.toLowerCase();
              if (sub === "tambah" || sub === "add") {
                const title = args.slice(1).join(" ").trim();
                if (!title) {
                  await sock.sendMessage(
                    chatId,
                    {
                      text: "Contoh: *.wishlist tambah Beli jaket baru* atau *.wishlist tambah Main game Genshin*",
                    },
                    replyOptions,
                  );
                  continue;
                }
                const id = db.addWishlist(lifeUserId, title);
                await sock.sendMessage(
                  chatId,
                  {
                    text: `🎯 *Wishlist Dicatat!* (ID: #${id})\n"${title}"\n\nSemoga segera kesampaian yaa! Nanti kalau udah kesampaian tinggal bilang aja ke aku, biar otomatis aku centang 💕`,
                  },
                  replyOptions,
                );
                continue;
              }
              if (sub === "centang" || sub === "selesai" || sub === "done") {
                const id = Number(args[1]);
                if (!id || !Number.isInteger(id)) {
                  await sock.sendMessage(
                    chatId,
                    { text: "Contoh: *.wishlist centang 1* (cek ID di *.wishlist*)." },
                    replyOptions,
                  );
                  continue;
                }
                const ok = db.completeWishlist(lifeUserId, id);
                await sock.sendMessage(
                  chatId,
                  {
                    text: ok
                      ? `🎉 Wishlist ID #${id} berhasil dicentang selesai! Yeay selamat yaa ✨`
                      : `Wishlist ID #${id} tidak ditemukan.`,
                  },
                  replyOptions,
                );
                continue;
              }
              if (sub === "hapus" || sub === "del") {
                const id = Number(args[1]);
                if (!id || !Number.isInteger(id)) {
                  await sock.sendMessage(
                    chatId,
                    { text: "Contoh: *.wishlist hapus 1*." },
                    replyOptions,
                  );
                  continue;
                }
                const ok = db.deleteWishlist(lifeUserId, id);
                await sock.sendMessage(
                  chatId,
                  {
                    text: ok
                      ? `Wishlist ID #${id} berhasil dihapus.`
                      : `Wishlist ID #${id} tidak ditemukan.`,
                  },
                  replyOptions,
                );
                continue;
              }
              const items = db.getWishlist(lifeUserId);
              await sock.sendMessage(
                chatId,
                {
                  text: formatWishlistForWhatsApp(items),
                },
                replyOptions,
              );
              continue;
            }

            // --- GROUP MANAGEMENT: WELCOME & ANTI-LINK ---
            case "welcome": {
              if (!isGroup) {
                await sock.sendMessage(
                  chatId,
                  { text: "Perintah ini dipakai di dalam grup ya." },
                  replyOptions,
                );
                continue;
              }
              await sock.sendMessage(
                chatId,
                {
                  text: `🌸 Kartu sambutan masuk & keluar grup sekarang *aktif otomatis* (tidak perlu on/off).\nKetik *.setwelcome <pesan>* untuk mengubah teks sambutannya.\n\nPesan sambutan saat ini:\n"${getWelcomeMessage(db, chatId)}"`,
                },
                replyOptions,
              );
              continue;
            }
            case "setwelcome": {
              if (!isGroup) {
                await sock.sendMessage(
                  chatId,
                  { text: "Perintah ini dipakai di dalam grup ya." },
                  replyOptions,
                );
                continue;
              }
              const newMsg = args.join(" ").trim();
              if (!newMsg) {
                await sock.sendMessage(
                  chatId,
                  {
                    text: "Contoh: *.setwelcome Halo @{name}, selamat datang di {group}!* (Gunakan {name} untuk nama/nomor dan {group} untuk nama grup).",
                  },
                  replyOptions,
                );
                continue;
              }
              setWelcomeMessage(db, chatId, newMsg);
              setWelcomeEnabled(db, chatId, true);
              await sock.sendMessage(
                chatId,
                {
                  text: `Teks sambutan member baru berhasil diubah & diaktifkan:\n"${newMsg}"`,
                },
                replyOptions,
              );
              continue;
            }
            case "antilink": {
              if (!isGroup) {
                await sock.sendMessage(
                  chatId,
                  { text: "Perintah ini dipakai di dalam grup ya." },
                  replyOptions,
                );
                continue;
              }
              const sub = args[0]?.toLowerCase();
              if (sub === "on") {
                setAntiLinkEnabled(db, chatId, true);
                await sock.sendMessage(
                  chatId,
                  {
                    text: "🛡️ Proteksi anti-link *diaktifkan*! Pengirim link non-admin akan ditindak. Ketik *.setantilink warn/delete/kick* untuk memilih tindakan.",
                  },
                  replyOptions,
                );
              } else if (sub === "off") {
                setAntiLinkEnabled(db, chatId, false);
                await sock.sendMessage(
                  chatId,
                  {
                    text: "Proteksi anti-link *dinonaktifkan* untuk grup ini.",
                  },
                  replyOptions,
                );
              } else {
                const current = isAntiLinkEnabled(db, chatId);
                const mode = getAntiLinkMode(db, chatId);
                await sock.sendMessage(
                  chatId,
                  {
                    text: `Status anti-link: *${current ? "AKTIF" : "NONAKTIF"}* (Mode: *${mode}*)\nKetik *.antilink on* atau *.antilink off*.\nUbah mode: *.setantilink warn* / *.setantilink delete* / *.setantilink kick*`,
                  },
                  replyOptions,
                );
              }
              continue;
            }
            case "setantilink": {
              if (!isGroup) {
                await sock.sendMessage(
                  chatId,
                  { text: "Perintah ini dipakai di dalam grup ya." },
                  replyOptions,
                );
                continue;
              }
              const mode = args[0]?.toLowerCase() as
                | "warn"
                | "delete"
                | "kick";
              if (!["warn", "delete", "kick"].includes(mode)) {
                await sock.sendMessage(
                  chatId,
                  {
                    text: "Pilih mode yang valid: *.setantilink warn*, *.setantilink delete*, atau *.setantilink kick*.",
                  },
                  replyOptions,
                );
                continue;
              }
              setAntiLinkMode(db, chatId, mode);
              setAntiLinkEnabled(db, chatId, true);
              await sock.sendMessage(
                chatId,
                {
                  text: `🛡️ Mode anti-link diubah ke *${mode.toUpperCase()}* & proteksi diaktifkan.`,
                },
                replyOptions,
              );
              continue;
            }
            case "antitoxic": {
              if (!isGroup) {
                await sock.sendMessage(
                  chatId,
                  { text: "Perintah ini dipakai di dalam grup ya." },
                  replyOptions,
                );
                continue;
              }
              const activeWaModel = getModelDefinition(getActiveWhatsAppModel(db));
              if (activeWaModel && activeWaModel.id !== "aiko-5-sakura") {
                await sock.sendMessage(
                  chatId,
                  {
                    text: `Fitur Anti-Toxic khusus tersedia di Aiko 5 Sakura. Model aktif sekarang: ${activeWaModel.name} ${activeWaModel.codename}. Ganti ke Aiko 5 Sakura.`,
                  },
                  replyOptions,
                );
                continue;
              }
              const { isSenderAdmin, isBotAdmin } = await checkAdminStatus(
                sock,
                chatId,
                senderId,
              );
              if (!isSenderAdmin) continue;
              const sub = args[0]?.toLowerCase();
              if (sub === "on") {
                setAntiToxicEnabled(db, chatId, true);
                const mode = getAntiToxicMode(db, chatId);
                await sock.sendMessage(
                  chatId,
                  {
                    text: `🛡️ Proteksi Anti-Toxic *diaktifkan* (Mode: *${mode.toUpperCase()}*)!${
                      isBotAdmin
                        ? mode === "warn"
                          ? " Pesan berkonten kasar dari member non-admin akan langsung dihapus dan diberi warn otomatis."
                          : " Pesan berkonten kasar dari member non-admin akan langsung dihapus otomatis."
                        : " Catatan: jadikan Aiko admin grup agar pesan bisa langsung dihapus otomatis."
                    }\nUbah mode: *.setantitoxic warn* / *.setantitoxic delete* / *.setantitoxic kick*\nKelola kata: *.addtoxic <kata>*, *.deltoxic <kata>*, *.listtoxic*`,
                  },
                  replyOptions,
                );
              } else if (sub === "off") {
                setAntiToxicEnabled(db, chatId, false);
                await sock.sendMessage(
                  chatId,
                  {
                    text: "Proteksi Anti-Toxic *dinonaktifkan* untuk grup ini.",
                  },
                  replyOptions,
                );
              } else {
                const current = isAntiToxicEnabled(db, chatId);
                const mode = getAntiToxicMode(db, chatId);
                const activeCount = getActiveToxicWords(db, chatId).length;
                await sock.sendMessage(
                  chatId,
                  {
                    text: `Status Anti-Toxic: *${current ? "AKTIF" : "NONAKTIF"}* (Mode: *${mode}* · ${activeCount} kata aktif)\nKetik *.antitoxic on* atau *.antitoxic off*.\nUbah mode: *.setantitoxic delete* / *.setantitoxic warn* / *.setantitoxic kick*\nKelola kata: *.addtoxic <kata>*, *.deltoxic <kata>*, *.listtoxic*`,
                  },
                  replyOptions,
                );
              }
              continue;
            }
            case "setantitoxic": {
              if (!isGroup) {
                await sock.sendMessage(
                  chatId,
                  { text: "Perintah ini dipakai di dalam grup ya." },
                  replyOptions,
                );
                continue;
              }
              const activeWaModel = getModelDefinition(getActiveWhatsAppModel(db));
              if (activeWaModel && activeWaModel.id !== "aiko-5-sakura") {
                await sock.sendMessage(
                  chatId,
                  {
                    text: `Fitur Anti-Toxic khusus tersedia di Aiko 5 Sakura. Ganti ke Aiko 5 Sakura.`,
                  },
                  replyOptions,
                );
                continue;
              }
              const mode = args[0]?.toLowerCase() as "delete" | "warn" | "kick";
              if (!["delete", "warn", "kick"].includes(mode)) {
                await sock.sendMessage(
                  chatId,
                  {
                    text: "Pilih mode yang valid: *.setantitoxic delete*, *.setantitoxic warn*, atau *.setantitoxic kick*.",
                  },
                  replyOptions,
                );
                continue;
              }
              setAntiToxicMode(db, chatId, mode);
              setAntiToxicEnabled(db, chatId, true);
              await sock.sendMessage(
                chatId,
                {
                  text: `🛡️ Mode Anti-Toxic diubah ke *${mode.toUpperCase()}* & proteksi diaktifkan.`,
                },
                replyOptions,
              );
              continue;
            }
            case "addtoxic": {
              if (!isGroup) {
                await sock.sendMessage(
                  chatId,
                  { text: "Perintah ini dipakai di dalam grup ya." },
                  replyOptions,
                );
                continue;
              }
              const activeWaModel = getModelDefinition(getActiveWhatsAppModel(db));
              if (activeWaModel && activeWaModel.id !== "aiko-5-sakura") {
                await sock.sendMessage(
                  chatId,
                  { text: "Fitur Anti-Toxic khusus tersedia di Aiko 5 Sakura." },
                  replyOptions,
                );
                continue;
              }
              const rawInput = args.join(" ").trim();
              if (!rawInput) {
                await sock.sendMessage(
                  chatId,
                  { text: "Contoh: `.addtoxic kata1, kata2` untuk menambahkan kata ke filter Anti-Toxic grup ini." },
                  replyOptions,
                );
                continue;
              }
              const candidates = rawInput.split(/[,|]+/).map((s) => s.trim()).filter(Boolean);
              const addedWords: string[] = [];
              const skippedNotes: string[] = [];
              for (const item of candidates) {
                const res = addCustomToxicWord(db, chatId, item);
                if (res.added) addedWords.push(maskToxicWord(res.word));
                else skippedNotes.push(`${maskToxicWord(res.word || item)} (${res.reason || "dilewati"})`);
              }
              const replyLines: string[] = [];
              if (addedWords.length > 0) {
                replyLines.push(`🛡️ Ditambahkan ke filter Anti-Toxic: ${addedWords.join(", ")}`);
              }
              if (skippedNotes.length > 0) {
                replyLines.push(`Dilewati: ${skippedNotes.join("; ")}`);
              }
              await sock.sendMessage(
                chatId,
                { text: replyLines.join("\n") || "Tidak ada kata valid yang ditambahkan." },
                replyOptions,
              );
              continue;
            }
            case "deltoxic": {
              if (!isGroup) {
                await sock.sendMessage(
                  chatId,
                  { text: "Perintah ini dipakai di dalam grup ya." },
                  replyOptions,
                );
                continue;
              }
              const activeWaModel = getModelDefinition(getActiveWhatsAppModel(db));
              if (activeWaModel && activeWaModel.id !== "aiko-5-sakura") {
                await sock.sendMessage(
                  chatId,
                  { text: "Fitur Anti-Toxic khusus tersedia di Aiko 5 Sakura." },
                  replyOptions,
                );
                continue;
              }
              const targetWord = args.join(" ").trim();
              if (!targetWord) {
                await sock.sendMessage(
                  chatId,
                  { text: "Contoh: `.deltoxic <kata>` untuk menghapus kata kustom atau mengecualikan kata bawaan." },
                  replyOptions,
                );
                continue;
              }
              const removed = removeToxicWord(db, chatId, targetWord);
              await sock.sendMessage(
                chatId,
                {
                  text: removed.removed
                    ? `Kata *${maskToxicWord(removed.word)}* berhasil ${
                        removed.source === "default" ? "dikecualikan dari daftar bawaan" : "dihapus dari daftar kustom"
                      } grup ini.`
                    : "Kata tersebut tidak ditemukan di daftar filter Anti-Toxic grup ini.",
                },
                replyOptions,
              );
              continue;
            }
            case "toxiclist":
            case "listtoxic": {
              if (!isGroup) {
                await sock.sendMessage(
                  chatId,
                  { text: "Perintah ini dipakai di dalam grup ya." },
                  replyOptions,
                );
                continue;
              }
              const activeWaModel = getModelDefinition(getActiveWhatsAppModel(db));
              if (activeWaModel && activeWaModel.id !== "aiko-5-sakura") {
                await sock.sendMessage(
                  chatId,
                  { text: "Fitur Anti-Toxic khusus tersedia di Aiko 5 Sakura." },
                  replyOptions,
                );
                continue;
              }
              const enabled = isAntiToxicEnabled(db, chatId);
              const mode = getAntiToxicMode(db, chatId);
              const custom = getCustomToxicWords(db, chatId);
              const ignored = getIgnoredToxicWords(db, chatId);
              const active = new Set(getActiveToxicWords(db, chatId));
              const ignoredSet = new Set(ignored);
              const listWord = (word: string) =>
                `- ${word}${ignoredSet.has(word) ? " (dikecualikan)" : ""}`;
              const lines = [
                "Filter Anti-Toxic Grup (Aiko 5 Sakura)",
                `Status ${enabled ? "AKTIF" : "NONAKTIF"} ? Mode ${mode.toUpperCase()}`,
                `Total ${active.size} kata aktif`,
                "",
                `Kata bawaan (${DEFAULT_TOXIC_WORDS.length})`,
                ...DEFAULT_TOXIC_WORDS.map(listWord),
                "",
                `Kata tambahan grup (${custom.length})`,
                ...(custom.length ? custom.map(listWord) : ["Belum ada. Gunakan .addtoxic <kata> untuk menambahkan."]),
                ...(ignored.length ? ["", "Kata bertanda (dikecualikan) tidak masuk filter aktif."] : []),
              ];
              await sock.sendMessage(chatId, { text: lines.join("\n") }, replyOptions);
              continue;
            }
            case "me": {
              if (!isGroup) {
                await sock.sendMessage(
                  chatId,
                  { text: "Perintah `.me` dipakai di dalam grup untuk melihat profil rank, streak, dan warn kamu." },
                  replyOptions,
                );
                continue;
              }
              const { isSenderAdmin } = await checkAdminStatus(sock, chatId, senderId);
              const profile = db.getUserProfile(memoryUserKey);
              const displayName = profile?.rememberedName || senderName || "Member";
              const profileInput = {
                groupId: chatId,
                userId: verifiedSender,
                warnUserId: senderId,
                displayName,
                isAdmin: isSenderAdmin,
                isOwner: isOwner(verifiedSender),
              };
              const snapshot = buildMemberProfileSnapshot(db, profileInput);
              try {
                const avatarBuf = isTestEnvironment()
                  ? null
                  : await fetchMemberAvatarBuffer(sock, [verifiedSender, senderId]);
                const cardPng = await renderRpgProfileCard(snapshot, avatarBuf);
                await sock.sendMessage(
                  chatId,
                  { image: cardPng, caption: formatMemberProfileCaption(snapshot) },
                  replyOptions,
                );
              } catch (cardErr: any) {
                console.warn("[Router] Failed to send .me RPG card, falling back to text:", cardErr?.message || cardErr);
                const profileText = formatMemberProfileMessage(db, profileInput);
                await sock.sendMessage(chatId, { text: profileText }, replyOptions);
              }
              continue;
            }
            case "global": {
              if (!isGroup) {
                await sock.sendMessage(chatId, { text: "Kirim .global di grup untuk melihat leaderboard seluruh grup Aiko." }, replyOptions);
                continue;
              }
              await sock.sendMessage(chatId, { text: formatGlobalLeaderboardMessage(db) }, replyOptions);
              continue;
            }
            case "rank": {
              if (!isGroup) {
                await sock.sendMessage(
                  chatId,
                  { text: "Perintah `.rank` dipakai di dalam grup untuk melihat klasemen MOTW, MOTM, dan rank member." },
                  replyOptions,
                );
                continue;
              }
              const { isSenderAdmin } = await checkAdminStatus(sock, chatId, senderId);
              const rawScope = (args[0] || "").toLowerCase();
              const scope: "overview" | "week" | "month" | "all" =
                rawScope === "week" || rawScope === "minggu" || rawScope === "motw"
                  ? "week"
                  : rawScope === "month" || rawScope === "bulan" || rawScope === "motm"
                    ? "month"
                    : rawScope === "all" || rawScope === "total"
                      ? "all"
                      : "overview";
              const board = formatGroupLeaderboardMessage(db, {
                groupId: chatId,
                requesterUserId: verifiedSender,
                requesterIsAdmin: isSenderAdmin,
                scope,
              });
              await sock.sendMessage(
                chatId,
                { text: board.text, mentions: board.mentions },
                replyOptions,
              );
              continue;
            }
            case "daget": {
              if (!isGroup) {
                await sock.sendMessage(
                  chatId,
                  { text: "Perintah `.daget` hanya bisa dipakai di dalam grup ya." },
                  replyOptions,
                );
                continue;
              }
              const profile = db.getUserProfile(memoryUserKey);
              const displayName = profile?.rememberedName || senderName || "Member";
              await handleDagetClaimCommand(sock, db, {
                chatId,
                senderId,
                verifiedSender,
                senderName: displayName,
                replyOptions,
              });
              continue;
            }
            case "setdagetsticker": {
              const isAllowedSetter = isOwner(verifiedSender) || (isGroup && (await checkAdminStatus(sock, chatId, senderId)).isSenderAdmin);
              if (!isAllowedSetter) {
                await sock.sendMessage(
                  chatId,
                  { text: "Hanya admin grup atau owner yang bisa mengatur stiker `.daget` ya." },
                  replyOptions,
                );
                continue;
              }
              const mediaTarget = quoted || msg;
              try {
                let rawBuf: Buffer | null = null;
                let alreadyWebp = false;
                if (mediaTarget?.stickerMessage) {
                  rawBuf = await downloadMedia(mediaTarget.stickerMessage, "sticker");
                  alreadyWebp = true;
                } else if (mediaTarget?.imageMessage) {
                  rawBuf = await downloadMedia(mediaTarget.imageMessage, "image");
                }
                if (!rawBuf) {
                  await sock.sendMessage(
                    chatId,
                    { text: "Balas (reply) stiker atau foto yang ingin dijadikan stiker `.daget`, lalu ketik `.setdagetsticker`." },
                    replyOptions,
                  );
                  continue;
                }
                await saveDagetStickerFromBuffer(db, rawBuf, alreadyWebp);
                await sock.sendMessage(
                  chatId,
                  { text: "Stiker `.daget` berhasil disimpan! Setiap klaim Dana Kaget di grup sekarang akan mengirim stiker ini." },
                  replyOptions,
                );
                const previewSticker = await loadDagetStickerBuffer(db);
                if (previewSticker) {
                  await sock.sendMessage(chatId, { sticker: previewSticker });
                }
              } catch (err) {
                await sock.sendMessage(
                  chatId,
                  { text: err instanceof Error ? err.message : "Gagal menyimpan stiker `.daget`." },
                  replyOptions,
                );
              }
              continue;
            }
            case "rankmode": {
              if (!isGroup) {
                await sock.sendMessage(chatId, { text: "Perintah ini dipakai di dalam grup ya." }, replyOptions);
                continue;
              }
              const sub = args[0]?.toLowerCase();
              if (sub === "on") {
                setActivityRankEnabled(db, chatId, true);
                await sock.sendMessage(chatId, { text: "Sistem Rank, Streak, dan MOTW/MOTM *diaktifkan* untuk grup ini." }, replyOptions);
              } else if (sub === "off") {
                setActivityRankEnabled(db, chatId, false);
                await sock.sendMessage(chatId, { text: "Sistem Rank, Streak, dan MOTW/MOTM *dinonaktifkan* untuk grup ini." }, replyOptions);
              } else {
                const active = isActivityRankEnabled(db, chatId);
                const tiers = getGroupRankTiers(db, chatId);
                await sock.sendMessage(
                  chatId,
                  {
                    text: `Status Sistem Rank: *${active ? "AKTIF" : "NONAKTIF"}*\nTier: ${tiers.map((t) => `${t.name} (${t.minPoints})`).join(" -> ")}\nKetik \`.rankmode on\` atau \`.rankmode off\`.`,
                  },
                  replyOptions,
                );
              }
              continue;
            }
            case "setranks": {
              if (!isGroup) {
                await sock.sendMessage(chatId, { text: "Perintah ini dipakai di dalam grup ya." }, replyOptions);
                continue;
              }
              const rawNames = args.join(" ").split("|").map((s) => s.trim()).filter(Boolean);
              if (rawNames.length < 2) {
                await sock.sendMessage(
                  chatId,
                  { text: "Contoh: `.setranks Rakyat Jelata | Prajurit | Ksatria | Bangsawan | Kaisar`" },
                  replyOptions,
                );
                continue;
              }
              const currentTiers = getGroupRankTiers(db, chatId);
              const defaultThresholds = [0, 75, 250, 600, 1200, 2200, 3500];
              const nextTiers = rawNames.slice(0, 20).map((name, idx) => ({
                name,
                minPoints: idx === 0 ? 0 : currentTiers[idx]?.minPoints ?? defaultThresholds[idx] ?? idx * 300,
              }));
              const saved = setGroupRankTiers(db, chatId, nextTiers);
              await sock.sendMessage(
                chatId,
                { text: `Daftar rank grup diperbarui:\n${saved.map((t, i) => `${i + 1}. *${t.name}* (${t.minPoints} poin)`).join("\n")}` },
                replyOptions,
              );
              continue;
            }
            case "announceweek":
            case "announcemonth": {
              if (!isGroup) {
                await sock.sendMessage(chatId, { text: "Perintah ini dipakai di dalam grup ya." }, replyOptions);
                continue;
              }
              const awardType = command === "announceweek" ? "motw" : "motm";
              const res = await announceGroupPeriodAward(sock, db, chatId, awardType, Date.now(), {
                forceManual: true,
              });
              if (!res.announced) {
                await sock.sendMessage(
                  chatId,
                  { text: "Belum ada aktivitas member non-admin yang tercatat untuk periode ini." },
                  replyOptions,
                );
              }
              continue;
            }
            case "resetrank": {
              if (!isGroup) {
                await sock.sendMessage(chatId, { text: "Perintah ini dipakai di dalam grup ya." }, replyOptions);
                continue;
              }
              const scopeArg = (args[0] || "").toLowerCase();
              if (!["week", "month", "all"].includes(scopeArg)) {
                await sock.sendMessage(
                  chatId,
                  { text: "Pilih cakupan reset: `.resetrank week`, `.resetrank month`, atau `.resetrank all`." },
                  replyOptions,
                );
                continue;
              }
              const affected = db.resetGroupActivity(chatId, scopeArg as "week" | "month" | "all");
              await sock.sendMessage(
                chatId,
                { text: `Data aktivitas grup (${scopeArg}) berhasil direset untuk ${affected} member.` },
                replyOptions,
              );
              continue;
            }
            case "quotamode": {
              if (!isGroup) {
                await sock.sendMessage(chatId, { text: "Perintah ini dipakai di dalam grup ya." }, replyOptions);
                continue;
              }
              const sub = args[0]?.toLowerCase();
              if (sub === "on") {
                setGroupQuotaEnabled(db, chatId, true);
                await sock.sendMessage(
                  chatId,
                  { text: "Batas kuota harian grup *diaktifkan* (AI: Admin 5x/hari, Member 1x/hari; Media sesuai rank +2 per tier; MOTW bonus 5x berlaku 7 hari)." },
                  replyOptions,
                );
              } else if (sub === "off") {
                setGroupQuotaEnabled(db, chatId, false);
                await sock.sendMessage(
                  chatId,
                  { text: "Batas kuota harian grup *dinonaktifkan* untuk grup ini." },
                  replyOptions,
                );
              } else {
                const active = isGroupQuotaEnabled(db, chatId);
                await sock.sendMessage(
                  chatId,
                  { text: `Status Kuota Grup: *${active ? "AKTIF" : "NONAKTIF"}*\nKetik \`.quotamode on\` atau \`.quotamode off\`.` },
                  replyOptions,
                );
              }
              continue;
            }
            case "allowlink":
            case "izinkanlink":
            case "passlink": {
              if (!isGroup) {
                await sock.sendMessage(
                  chatId,
                  { text: "Perintah ini hanya berlaku di dalam grup ya!" },
                  replyOptions,
                );
                continue;
              }

              const targetUser =
                contextInfo?.participant ||
                (contextInfo?.mentionedJid && contextInfo.mentionedJid[0]) ||
                (args[0]?.includes("@")
                  ? args[0].replace(/^@/, "") + "@s.whatsapp.net"
                  : args[0] && /^\d+$/.test(args[0])
                    ? args[0] + "@s.whatsapp.net"
                    : undefined);

              if (!targetUser) {
                await sock.sendMessage(
                  chatId,
                  {
                    text: "Harap tag atau reply pesan member yang ingin diberi izin!\nContoh: *.allowlink @member*",
                  },
                  replyOptions,
                );
                continue;
              }

              const targetAdmin = await checkAdminStatus(
                sock,
                chatId,
                targetUser,
              );
              if (targetAdmin.isSenderAdmin) {
                await sock.sendMessage(
                  chatId,
                  {
                    text: "Member tersebut adalah Admin grup, jadi sudah bebas mengirim tautan tanpa perlu izin.",
                  },
                  replyOptions,
                );
                continue;
              }

              const passes = grantLinkPass(db, chatId, targetUser, 1);
              const cleanTarget = targetUser.split("@")[0];
              await sock.sendMessage(
                chatId,
                {
                  text: `🌸 *Izin Kirim Tautan Diberikan!* 🪷\n@${cleanTarget} diberikan izin untuk mengirim tautan sebanyak *1x* di grup ini.`,
                  mentions: [targetUser],
                },
                replyOptions,
              );
              continue;
            }
            case "revokelink":
            case "batallink": {
              if (!isGroup) {
                await sock.sendMessage(
                  chatId,
                  { text: "Perintah ini hanya berlaku di dalam grup ya!" },
                  replyOptions,
                );
                continue;
              }

              const targetUser =
                contextInfo?.participant ||
                (contextInfo?.mentionedJid && contextInfo.mentionedJid[0]) ||
                (args[0]?.includes("@")
                  ? args[0].replace(/^@/, "") + "@s.whatsapp.net"
                  : args[0] && /^\d+$/.test(args[0])
                    ? args[0] + "@s.whatsapp.net"
                    : undefined);

              if (!targetUser) {
                await sock.sendMessage(
                  chatId,
                  {
                    text: "Harap tag atau reply pesan member yang ingin dicabut izinnya!\nContoh: *.revokelink @member*",
                  },
                  replyOptions,
                );
                continue;
              }

              revokeLinkPass(db, chatId, targetUser);
              const cleanTarget = targetUser.split("@")[0];
              await sock.sendMessage(
                chatId,
                {
                  text: `🌸 Kesempatan izin kirim tautan untuk @${cleanTarget} telah dibatalkan.`,
                  mentions: [targetUser],
                },
                replyOptions,
              );
              continue;
            }

            // --- STICKER COMMAND ---
            case "s":
            case "sticker":
            case "stiker": {
              try {
                if (
                  !globalFeatures.sticker ||
                  (isGroup && groupSettings && !groupSettings.stickerEnabled)
                ) {
                  await sock.sendMessage(
                    chatId,
                    {
                      text: "Fitur stiker dinonaktifkan di grup ini oleh admin.",
                    },
                    replyOptions,
                  );
                  continue;
                }

                const albumId = contextInfo?.stanzaId || m.key.id;
                let album = albums.resolve(chatId, albumId, quoted?.albumMessage);
                const isAlbum = Boolean(album || quoted?.albumMessage);
                if (isAlbum) album = await albums.waitFor(chatId, albumId, quoted?.albumMessage);
                if (isAlbum && (!album?.media.length || (album.expected > album.media.length))) {
                  console.info(`[Sticker] Album incomplete: received=${album?.media.length || 0}, expected=${album?.expected || 0}, quotedHeader=${Boolean(quoted?.albumMessage)}`);
                  await sock.sendMessage(chatId, { text: "Foto albumnya belum lengkap atau sudah tidak tersimpan. Kirim ulang album, tunggu semua foto terkirim, lalu balas albumnya dengan .s ya." }, replyOptions);
                  continue;
                }
                const media =
                  album?.media ||
                  (directImage || directVideo || directStickerDoc
                    ? [msg]
                    : quotedImage || quotedVideo || quotedStickerDoc
                      ? [quoted!]
                      : []);
                if (!media.length) {
                  await sock.sendMessage(chatId, { text: "Kirim foto/GIF/video (maks. 15 detik) dengan caption .s, atau balas foto/GIF/album dengan .s. Untuk album, tunggu semua foto terkirim dulu ya." }, replyOptions);
                  continue;
                }
                if (media.length > 30) {
                  await sock.sendMessage(chatId, { text: "Maksimal 30 stiker sekali proses ya. Bagi jadi beberapa album dulu." }, replyOptions);
                  continue;
                }
                if (stickerRequests.has(chatId) || stickerRequests.size >= 2) {
                  await sock.sendMessage(chatId, { text: "Sebentar ya, aku masih bikin stiker. Coba lagi setelah selesai." }, replyOptions);
                  continue;
                }
                const stickerQuota = await consumeGroupQuotaOrDeny("media");
                if (stickerQuota === false) continue;
                stickerRequests.add(chatId);
                const stickerTask = convertTasks.register(chatId, verifiedSender, ".s");
                try {
                  if (media.length > 1) await sock.sendMessage(chatId, { text: `Aku bikin ${media.length} stiker dulu ya.` }, replyOptions);
                  else if (media[0].videoMessage || isGifDocument(media[0].documentMessage) || media[0].imageMessage?.mimetype === "image/gif") {
                    await sock.sendMessage(chatId, {text:"Aku proses animasinya jadi stiker dulu ya. Ketik .cancel untuk membatalkan."}, replyOptions);
                  }
                  let succeeded = 0;
                  for (const item of media) {
                    if (stickerTask.controller.signal.aborted) break;
                    try {
                      const sticker = await makeSticker(item, stickerTask.controller.signal);
                      if (stickerTask.controller.signal.aborted) break;
                      await sock.sendMessage(
                        chatId,
                        isAnimatedWebpBuffer(sticker) ? { sticker, isAnimated: true } : { sticker },
                        replyOptions,
                      );
                      succeeded++;
                    } catch (error) {
                      console.error("[Sticker] Item failed:", error instanceof Error ? error.message : "Unknown error");
                    }
                  }
                  if (succeeded === 0 && stickerQuota) {
                    refundGroupFeatureQuota(db, stickerQuota, {
                      groupId: chatId,
                      userId: verifiedSender,
                      kind: "media",
                    });
                  }
                  if (!stickerTask.controller.signal.aborted && succeeded < media.length) {
                    await sock.sendMessage(chatId, { text: `${succeeded}/${media.length} stiker berhasil. Sisanya gagal diproses; coba kirim ulang fotonya. Video maksimal 15 detik ya.` }, replyOptions);
                  }
                } finally {
                  convertTasks.unregister(stickerTask.id);
                  stickerRequests.delete(chatId);
                }
              } catch (err) {
                console.error("[Router] Sticker generation error:", err);
                await sock.sendMessage(
                  chatId,
                  {
                    text: "Uwahh! Gagal membuat stiker. Pastikan format gambar/video didukung ya!",
                  },
                  replyOptions,
                );
              }
              continue;
            }

            // --- AUDIO STICKER COMMAND (.sa) ---
            case "sa":
            case "stickeraudio":
            case "stikeraudio":
            case "audiosticker": {
              try {
                if (
                  !globalFeatures.sticker ||
                  (isGroup && groupSettings && !groupSettings.stickerEnabled)
                ) {
                  await sock.sendMessage(
                    chatId,
                    { text: "Fitur stiker dinonaktifkan di grup ini oleh admin." },
                    replyOptions,
                  );
                  continue;
                }

                // Owner/admin diagnostic mode switch: `.sa mode wrap` (tag 134) / `.sa mode direct` (tag 26)
                if (args[0]?.toLowerCase() === "mode") {
                  const isAllowedModeSwitch =
                    isOwner(verifiedSender) ||
                    (isGroup && (await checkAdminStatus(sock, chatId, senderId)).isSenderAdmin);
                  if (!isAllowedModeSwitch) {
                    await sock.sendMessage(
                      chatId,
                      { text: "Hanya owner atau admin grup yang bisa mengubah mode protokol stiker audio." },
                      replyOptions,
                    );
                    continue;
                  }
                  const sub = args[1]?.toLowerCase();
                  if (sub === "wrap" || sub === "134") {
                    const prof = setAudioStickerWireMode(db, true);
                    await sock.sendMessage(
                      chatId,
                      { text: `Mode stiker audio diubah ke *wrapped134* (audioStickerMessage #134, ptt=${prof.ptt}).` },
                      replyOptions,
                    );
                  } else if (sub === "direct" || sub === "26") {
                    const prof = setAudioStickerWireMode(db, false);
                    await sock.sendMessage(
                      chatId,
                      { text: `Mode stiker audio diubah ke *direct26* (stickerMessage.audioMessage #26, ptt=${prof.ptt}).` },
                      replyOptions,
                    );
                  } else {
                    const prof = getAudioStickerWireProfile(db);
                    await sock.sendMessage(
                      chatId,
                      {
                        text: `Mode protokol *.sa* saat ini: *${prof.wrapped134 ? "wrapped134" : "direct26"}* (terkalibrasi otomatis: ${prof.learnedFromIncoming ? "ya" : "belum"}).\nGunakan *.sa mode wrap* atau *.sa mode direct*.`,
                      },
                      replyOptions,
                    );
                  }
                  continue;
                }

                const pendingKey = `${chatId}:${verifiedSender}`;
                const nowMs = Date.now();
                const quotedAudio = quoted?.audioMessage || msg.audioMessage;
                const videoTarget = directVideo || quotedVideo;
                const imageTarget = directImage || quotedImage;
                const stickerTarget = quotedSticker || directSticker;
                const spokenPrompt = args.join(" ").trim();

                // Flow 3 Step 1: Reply to a voice note / audio with `.sa` to stage audio clip (<=15s)
                if (quotedAudio && !videoTarget && !imageTarget && !stickerTarget) {
                  if (stickerRequests.has(chatId) || stickerRequests.size >= 2) {
                    await sock.sendMessage(
                      chatId,
                      { text: "Sebentar ya, aku masih memproses stiker. Coba lagi setelah selesai." },
                      replyOptions,
                    );
                    continue;
                  }
                  stickerRequests.add(chatId);
                  const saAudioTask = convertTasks.register(chatId, verifiedSender, ".sa");
                  try {
                    const rawAudio = await downloadMediaBuffer(quotedAudio, "audio", MAX_MEDIA_BYTES, saAudioTask.controller.signal);
                    const preparedAudio = await transcodeToStickerOpus(
                      rawAudio,
                      AUDIO_STICKER_STATIC_MAX_SECONDS,
                      "ogg",
                      "Audio tersebut tidak bisa dibaca. Coba kirim ulang VN atau file audionya ya.",
                      0,
                      saAudioTask.controller.signal,
                    );
                    throwIfAborted(saAudioTask.controller.signal, ".sa");
                    if (pendingAudioStickerClips.size >= 50) {
                      const oldestKey = pendingAudioStickerClips.keys().next().value;
                      if (oldestKey) pendingAudioStickerClips.delete(oldestKey);
                    }
                    pendingAudioStickerClips.set(pendingKey, {
                      audio: preparedAudio,
                      expiresAt: nowMs + 10 * 60 * 1000,
                    });
                    await sock.sendMessage(
                      chatId,
                      {
                        text: `Audio tersimpan (${preparedAudio.seconds} detik)! Sekarang balas foto atau stiker yang mau ditempeli suara ini dengan *.sa* ya.`,
                      },
                      replyOptions,
                    );
                  } finally {
                    convertTasks.unregister(saAudioTask.id);
                    stickerRequests.delete(chatId);
                  }
                  continue;
                }

                // Video clips use up to 15 seconds; explicit ranges select a segment of the source.
                if (videoTarget) {
                  if ((videoTarget.seconds || 0) > 60) {
                    await sock.sendMessage(
                      chatId,
                      {
                        text: "Videonya kepanjangan (maks. 60 detik). Kamu bisa potong sampai 15 detik, misalnya *.sa 15* atau *.sa 5-13* ya.",
                      },
                      replyOptions,
                    );
                    continue;
                  }
                  if (stickerRequests.has(chatId) || stickerRequests.size >= 2) {
                    await sock.sendMessage(
                      chatId,
                      { text: "Sebentar ya, aku masih memproses stiker. Coba lagi setelah selesai." },
                      replyOptions,
                    );
                    continue;
                  }
                  const saQuota = await consumeGroupQuotaOrDeny("media");
                  if (saQuota === false) continue;
                  stickerRequests.add(chatId);
                  const saVidTask = convertTasks.register(chatId, verifiedSender, ".sa");
                  try {
                    await sock.sendMessage(chatId, {text: "Aku proses video jadi stiker audio dulu ya. Ketik .cancel untuk membatalkan."}, replyOptions);
                    const clipOpts = parseAudioStickerVideoClipArg(spokenPrompt) || undefined;
                    const rawVideo = await downloadMediaBuffer(videoTarget, "video", MAX_MEDIA_BYTES, saVidTask.controller.signal);
                    const payload = await videoToAudioStickerAssets(
                      rawVideo,
                      "Aiko",
                      "Stiker Audio Aiko",
                      clipOpts,
                      saVidTask.controller.signal,
                    );
                    throwIfAborted(saVidTask.controller.signal, ".sa");
                    await deliverAudioSticker(chatId, payload, replyOptions);
                  } catch (saErr) {
                    if (saQuota) {
                      refundGroupFeatureQuota(db, saQuota, {
                        groupId: chatId,
                        userId: verifiedSender,
                        kind: "media",
                      });
                    }
                    if (saVidTask.controller.signal.aborted || saErr instanceof CancelledError) {
                      continue;
                    }
                    throw saErr;
                  } finally {
                    convertTasks.unregister(saVidTask.id);
                    stickerRequests.delete(chatId);
                  }
                  continue;
                }

                // Flow 2 (Image/Sticker + spoken text) OR Flow 3 Step 2 (Image/Sticker + staged VN/audio)
                if (imageTarget || stickerTarget) {
                  const staged = pendingAudioStickerClips.get(pendingKey);
                  const validStaged = staged && staged.expiresAt > nowMs ? staged.audio : null;
                  if (staged && !validStaged) pendingAudioStickerClips.delete(pendingKey);

                  if (!validStaged) {
                    await sock.sendMessage(
                      chatId,
                      {
                        text: "Untuk menempelkan suara ke foto atau stiker, pakai salah satu cara ini:\n1. Balas VN/audio dengan *.sa* dulu, lalu balas foto/stiker dengan *.sa*\n3. Kirim atau balas video pendek dengan *.sa*",
                      },
                      replyOptions,
                    );
                    continue;
                  }
                  if (stickerRequests.has(chatId) || stickerRequests.size >= 2) {
                    await sock.sendMessage(
                      chatId,
                      { text: "Sebentar ya, aku masih memproses stiker. Coba lagi setelah selesai." },
                      replyOptions,
                    );
                    continue;
                  }

                  const saQuota = await consumeGroupQuotaOrDeny("media");
                  if (saQuota === false) continue;
                  stickerRequests.add(chatId);
                  const saVisTask = convertTasks.register(chatId, verifiedSender, ".sa");
                  try {
                    const visualBuf = imageTarget
                      ? await downloadMediaBuffer(imageTarget, "image", MAX_MEDIA_BYTES, saVisTask.controller.signal)
                      : await downloadMediaBuffer(stickerTarget!, "sticker", MAX_MEDIA_BYTES, saVisTask.controller.signal);

                    const preparedAudio = validStaged;
                    pendingAudioStickerClips.delete(pendingKey);

                    throwIfAborted(saVisTask.controller.signal, ".sa");
                    const payload = await visualAndAudioToStickerAssets(
                      visualBuf,
                      Boolean(!imageTarget && stickerTarget),
                      preparedAudio,
                      "Aiko",
                      "Stiker Audio Aiko",
                    );
                    throwIfAborted(saVisTask.controller.signal, ".sa");
                    await deliverAudioSticker(chatId, payload, replyOptions);
                  } catch (saErr) {
                    if (saQuota) {
                      refundGroupFeatureQuota(db, saQuota, {
                        groupId: chatId,
                        userId: verifiedSender,
                        kind: "media",
                      });
                    }
                    if (validStaged) {
                      pendingAudioStickerClips.set(pendingKey, {
                        audio: validStaged,
                        expiresAt: Date.now() + 10 * 60 * 1000,
                      });
                    }
                    if (saVisTask.controller.signal.aborted || saErr instanceof CancelledError) {
                      continue;
                    }
                    throw saErr;
                  } finally {
                    convertTasks.unregister(saVisTask.id);
                    stickerRequests.delete(chatId);
                  }
                  continue;
                }

                await sock.sendMessage(
                  chatId,
                  {
                    text: "Cara bikin stiker audio pakai *.sa*:\n1. Kirim/balas video dengan *.sa* (hingga 15 detik 512x512 <500KB + suaranya; pakai *.sa max* untuk prioritas FPS tertinggi 18-30fps ~3 detik, atau potong `.sa 5` / `.sa 5-15`)\n2. Balas pesan VN/audio dengan *.sa* dulu, lalu balas foto atau stiker dengan *.sa*",
                  },
                  replyOptions,
                );
              } catch (err) {
                if (isAbortError(err)) continue;
                console.error("[Router] Audio sticker (.sa) error:", err);
                const msgText =
                  err instanceof Error &&
                  /nggak ada suaranya|tidak bisa dibaca|Media maksimal|belum siap|Konversi stiker terlalu lama|Proses stiker berhenti|500 KB/i.test(err.message)
                    ? err.message
                    : "Uwahh! Gagal membuat stiker audio. Pastikan video punya suara atau format media didukung ya!";
                await sock.sendMessage(chatId, { text: msgText }, replyOptions);
              }
              continue;
            }

            // --- STICKER TO PNG IMAGE COMMAND ---
            case "toimg":
            case "toimage":
            case "topng": {
              try {
                if (
                  !globalFeatures.sticker ||
                  (isGroup && groupSettings && !groupSettings.stickerEnabled)
                ) {
                  await sock.sendMessage(
                    chatId,
                    {
                      text: "Fitur stiker dinonaktifkan di grup ini oleh admin.",
                    },
                    replyOptions,
                  );
                  continue;
                }

                const targetSticker = quotedSticker || directSticker;
                if (!targetSticker) {
                  await sock.sendMessage(
                    chatId,
                    {
                      text: "Balas (reply) stiker yang ingin diubah ke gambar PNG dengan *.toimg* ya!",
                    },
                    replyOptions,
                  );
                  continue;
                }

                if (stickerRequests.has(chatId) || stickerRequests.size >= 2) {
                  await sock.sendMessage(
                    chatId,
                    {
                      text: "Sebentar ya, aku masih memproses stiker. Coba lagi setelah selesai.",
                    },
                    replyOptions,
                  );
                  continue;
                }

                const toImgQuota = await consumeGroupQuotaOrDeny("media");
                if (toImgQuota === false) continue;

                stickerRequests.add(chatId);
                const toImgTask = convertTasks.register(chatId, verifiedSender, ".toimg");
                try {
                  const pngBuffer = await makeStickerToPng({ stickerMessage: targetSticker });
                  throwIfAborted(toImgTask.controller.signal, ".toimg");
                  await sock.sendMessage(
                    chatId,
                    {
                      image: pngBuffer,
                      mimetype: "image/png",
                      ...(targetSticker.isAnimated
                        ? { caption: "Ini gambar PNG dari frame pertama stikernya ya!" }
                        : {}),
                    },
                    replyOptions,
                  );
                } catch (toImgErr) {
                  if (toImgQuota) {
                    refundGroupFeatureQuota(db, toImgQuota, {
                      groupId: chatId,
                      userId: verifiedSender,
                      kind: "media",
                    });
                  }
                  if (toImgTask.controller.signal.aborted || toImgErr instanceof CancelledError) {
                    continue;
                  }
                  throw toImgErr;
                } finally {
                  convertTasks.unregister(toImgTask.id);
                  stickerRequests.delete(chatId);
                }
              } catch (err) {
                console.error("[Router] Sticker to PNG error:", err);
                await sock.sendMessage(
                  chatId,
                  {
                    text: "Uwahh! Gagal mengubah stiker ke gambar PNG. Pastikan stiker valid dan coba lagi ya!",
                  },
                  replyOptions,
                );
              }
              continue;
            }

            // --- 1:1 SQUARE RATIO CONVERTER COMMAND (.rr [crop|blur|fit|putih|stretch]) ---
            case "rr":
            case "ratio":
            case "square":
            case "1:1": {
              try {
                const rrImage = directImage || quotedImage;
                const rrVideo = directVideo || quotedVideo;

                if (!rrImage && !rrVideo) {
                  await sock.sendMessage(
                    chatId,
                    {
                      text: "Kirim atau balas foto/video dengan *.rr* untuk mengubah rasionya menjadi *1:1*.\n\nMode opsional:\n• *.rr* (default: potong tengah 1:1)\n• *.rr blur* (utuh dengan latar blur)\n• *.rr fit* / *.rr hitam* (utuh dengan latar hitam)\n• *.rr putih* (utuh dengan latar putih)\n• *.rr stretch* (tarik penuh 1:1)",
                    },
                    replyOptions,
                  );
                  continue;
                }

                if (rrVideo && (rrVideo.seconds || 0) > RATIO_MAX_VIDEO_SECONDS) {
                  await sock.sendMessage(
                    chatId,
                    {
                      text: `Videonya kepanjangan untuk diubah ke 1:1 (maksimal ${RATIO_MAX_VIDEO_SECONDS} detik ya).`,
                    },
                    replyOptions,
                  );
                  continue;
                }

                if (stickerRequests.has(chatId) || stickerRequests.size >= 2) {
                  await sock.sendMessage(
                    chatId,
                    {
                      text: "Sebentar ya, aku masih memproses media sebelumnya. Coba lagi setelah selesai.",
                    },
                    replyOptions,
                  );
                  continue;
                }

                const rrQuota = await consumeGroupQuotaOrDeny("media");
                if (rrQuota === false) continue;

                const rrMode = parseRatioSquareMode(args.join(" "));
                stickerRequests.add(chatId);
                const rrTask = convertTasks.register(chatId, verifiedSender, ".rr");
                try {
                  if (rrVideo) {
                    const rawVideo = await downloadMediaBuffer(rrVideo, "video", MAX_MEDIA_BYTES, rrTask.controller.signal);
                    const squared = await videoToSquare(rawVideo, rrMode, { signal: rrTask.controller.signal });
                    throwIfAborted(rrTask.controller.signal, ".rr");
                    await sock.sendMessage(
                      chatId,
                      {
                        video: squared.buffer,
                        mimetype: "video/mp4",
                      },
                      replyOptions,
                    );
                  } else if (rrImage) {
                    const rawImage = await downloadMediaBuffer(rrImage, "image", MAX_MEDIA_BYTES, rrTask.controller.signal);
                    const squared = await imageToSquare(rawImage, rrMode);
                    throwIfAborted(rrTask.controller.signal, ".rr");
                    await sock.sendMessage(
                      chatId,
                      {
                        image: squared.buffer,
                        mimetype: squared.mimetype,
                      },
                      replyOptions,
                    );
                  }
                } catch (rrErr) {
                  if (rrQuota) {
                    refundGroupFeatureQuota(db, rrQuota, {
                      groupId: chatId,
                      userId: verifiedSender,
                      kind: "media",
                    });
                  }
                  if (rrTask.controller.signal.aborted || rrErr instanceof CancelledError) {
                    continue;
                  }
                  throw rrErr;
                } finally {
                  convertTasks.unregister(rrTask.id);
                  stickerRequests.delete(chatId);
                }
              } catch (err) {
                console.error("[Router] Ratio 1:1 (.rr) error:", err);
                const msgText =
                  err instanceof Error &&
                  /Media maksimal|Hasil video melebihi|tidak bisa dibaca/i.test(err.message)
                    ? err.message
                    : "Uwahh! Gagal mengubah rasio foto/video ke 1:1. Pastikan file valid dan coba lagi ya!";
                await sock.sendMessage(chatId, { text: msgText }, replyOptions);
              }
              continue;
            }

            // --- STICKER WATERMARK / TAKE COMMAND (.wm <nama>) ---
            case "wm":
            case "watermark":
            case "take":
            case "swm": {
              try {
                if (
                  !globalFeatures.sticker ||
                  (isGroup && groupSettings && !groupSettings.stickerEnabled)
                ) {
                  await sock.sendMessage(
                    chatId,
                    {
                      text: "Fitur stiker dinonaktifkan di grup ini oleh admin.",
                    },
                    replyOptions,
                  );
                  continue;
                }

                const wmSpec = parseStickerWatermark(args.join(" "));
                if (!wmSpec) {
                  await sock.sendMessage(
                    chatId,
                    {
                      text: "Masukkan nama watermark stikernya ya!\nContoh:\n• Balas stiker/foto dengan *.wm kira* (hasil: `kira`)\n• Atau custom pack & author: *.wm Nama Pack | Author*",
                    },
                    replyOptions,
                  );
                  continue;
                }

                const targetContent: proto.IMessage | null = quotedSticker
                  ? { stickerMessage: quotedSticker }
                  : directSticker
                    ? { stickerMessage: directSticker }
                    : directImage
                      ? { imageMessage: directImage }
                      : directVideo
                        ? { videoMessage: directVideo }
                        : directStickerDoc
                          ? { documentMessage: directStickerDoc }
                          : quotedImage
                            ? { imageMessage: quotedImage }
                            : quotedVideo
                              ? { videoMessage: quotedVideo }
                              : quotedStickerDoc
                                ? { documentMessage: quotedStickerDoc }
                                : null;

                if (!targetContent) {
                  await sock.sendMessage(
                    chatId,
                    {
                      text: "Balas (reply) stiker, foto, GIF, atau video (maks. 6 detik) dengan *.wm <nama>*, atau kirim foto/GIF dengan caption *.wm <nama>* ya!",
                    },
                    replyOptions,
                  );
                  continue;
                }

                if (stickerRequests.has(chatId) || stickerRequests.size >= 2) {
                  await sock.sendMessage(
                    chatId,
                    {
                      text: "Sebentar ya, aku masih memproses stiker. Coba lagi setelah selesai.",
                    },
                    replyOptions,
                  );
                  continue;
                }

                const wmQuota = await consumeGroupQuotaOrDeny("media");
                if (wmQuota === false) continue;

                stickerRequests.add(chatId);
                const wmTask = convertTasks.register(chatId, verifiedSender, ".wm");
                try {
                  const sticker = await makeWatermarkSticker(
                    targetContent,
                    wmSpec.packName,
                    wmSpec.author,
                  );
                  throwIfAborted(wmTask.controller.signal, ".wm");
                  const sourceSticker = targetContent.stickerMessage as ExtendedStickerMessage | undefined;
                  if (sourceSticker?.audioMessage) {
                    const sourceAudio = sourceSticker.audioMessage;
                    const ogg = await downloadMediaBuffer(sourceAudio, "audio", MAX_MEDIA_BYTES, wmTask.controller.signal);
                    throwIfAborted(wmTask.controller.signal, ".wm");
                    await deliverAudioSticker(chatId, {
                      webp: sticker,
                      isAnimated: isAnimatedWebpBuffer(sticker),
                      watermark: wmSpec,
                      audio: {
                        ogg,
                        seconds: sourceAudio.seconds ?? 1,
                        waveform: sourceAudio.waveform ?? new Uint8Array(),
                      },
                    }, replyOptions);
                  } else {
                    await sock.sendMessage(
                      chatId,
                      isAnimatedWebpBuffer(sticker) ? { sticker, isAnimated: true } : { sticker },
                      replyOptions,
                    );
                  }
                } catch (wmErr) {
                  if (wmQuota) {
                    refundGroupFeatureQuota(db, wmQuota, {
                      groupId: chatId,
                      userId: verifiedSender,
                      kind: "media",
                    });
                  }
                  if (wmTask.controller.signal.aborted || wmErr instanceof CancelledError) {
                    continue;
                  }
                  throw wmErr;
                } finally {
                  convertTasks.unregister(wmTask.id);
                  stickerRequests.delete(chatId);
                }
              } catch (err) {
                console.error("[Router] Sticker watermark error:", err);
                const msgErr =
                  err instanceof Error && /maksimal 6 detik/i.test(err.message)
                    ? "Videonya maksimal 6 detik ya!"
                    : "Uwahh! Gagal mengganti watermark stiker. Pastikan stiker/medianya valid dan coba lagi ya!";
                await sock.sendMessage(chatId, { text: msgErr }, replyOptions);
              }
              continue;
            }

            // --- CAPTION STICKER (MEME STICKER) COMMAND ---
            case "caption":
            case "smeme":
            case "scaption":
            case "stickercaption": {
              try {
                if (
                  !globalFeatures.sticker ||
                  (isGroup && groupSettings && !groupSettings.stickerEnabled)
                ) {
                  await sock.sendMessage(
                    chatId,
                    {
                      text: "Fitur stiker dinonaktifkan di grup ini oleh admin.",
                    },
                    replyOptions,
                  );
                  continue;
                }

                const captionText = args.join(" ").trim();
                if (!captionText) {
                  await sock.sendMessage(
                    chatId,
                    {
                      text: "Harap masukkan teks caption stikernya ya!\nContoh:\n• Kirim/balas foto dengan: *.caption DI BACA DONGO*\n• Format teks atas & bawah: *.caption teks atas | teks bawah*",
                    },
                    replyOptions,
                  );
                  continue;
                }

                const targetMedia =
                  directImage ||
                  quotedImage ||
                  msg.stickerMessage ||
                  quoted?.stickerMessage;

                if (!targetMedia) {
                  await sock.sendMessage(
                    chatId,
                    {
                      text: "Kirim foto dengan caption *.caption <teks>*, atau balas (reply) foto/stiker yang ingin diberi caption ya!",
                    },
                    replyOptions,
                  );
                  continue;
                }

                if (stickerRequests.has(chatId) || stickerRequests.size >= 2) {
                  await sock.sendMessage(
                    chatId,
                    {
                      text: "Sebentar ya, aku masih memproses stiker. Coba lagi setelah selesai.",
                    },
                    replyOptions,
                  );
                  continue;
                }

                const captionQuota = await consumeGroupQuotaOrDeny("media");
                if (captionQuota === false) continue;

                stickerRequests.add(chatId);
                const capTask = convertTasks.register(chatId, verifiedSender, ".caption");
                try {
                  const mediaType = (directImage || quotedImage) ? "image" : "sticker";
                  const imageBuf = await downloadMediaBuffer(targetMedia, mediaType, MAX_MEDIA_BYTES, capTask.controller.signal);
                  const sticker = await makeCaptionSticker(imageBuf, captionText);
                  throwIfAborted(capTask.controller.signal, ".caption");
                  await sock.sendMessage(chatId, { sticker }, replyOptions);
                } catch (capErr) {
                  if (captionQuota) {
                    refundGroupFeatureQuota(db, captionQuota, {
                      groupId: chatId,
                      userId: verifiedSender,
                      kind: "media",
                    });
                  }
                  if (capTask.controller.signal.aborted || capErr instanceof CancelledError) {
                    continue;
                  }
                  throw capErr;
                } finally {
                  convertTasks.unregister(capTask.id);
                  stickerRequests.delete(chatId);
                }
              } catch (err) {
                console.error("[Router] Caption sticker generation error:", err);
                await sock.sendMessage(
                  chatId,
                  {
                    text: "Uwahh! Gagal membuat stiker caption. Pastikan fotonya jelas dan coba lagi ya!",
                  },
                  replyOptions,
                );
              }
              continue;
            }

            // --- DELETE MESSAGE COMMAND ---
            case "del":
            case "delete":
            case "hapus": {
              const targetId = contextInfo?.stanzaId?.trim();
              if (!targetId) {
                await sock.sendMessage(
                  chatId,
                  { text: "Balas pesan yang ingin dihapus dengan *.del* ya." },
                  replyOptions,
                );
                continue;
              }

              if (
                contextInfo?.remoteJid &&
                jidNormalizedUser(contextInfo.remoteJid) !== jidNormalizedUser(chatId)
              ) {
                await sock.sendMessage(
                  chatId,
                  {
                    text: "Pesan itu berasal dari obrolan lain sehingga tidak bisa dihapus dari sini ya.",
                  },
                  replyOptions,
                );
                continue;
              }

              const targetParticipant = contextInfo?.participant?.trim() || undefined;
              const normalizedTarget = targetParticipant
                ? jidNormalizedUser(targetParticipant)
                : "";

              if (isGroup) {
                const { isSenderAdmin, isBotAdmin } = await checkAdminStatus(
                  sock,
                  chatId,
                  senderId,
                );
                if (!isSenderAdmin && !isOwner(verifiedSender)) continue;

                const groupBotIds = await botAddresses(
                  sock,
                  chatId,
                  targetParticipant ? [targetParticipant] : [],
                );
                const isQuotedFromBot = Boolean(
                  normalizedTarget && groupBotIds.has(normalizedTarget),
                );

                if (!isQuotedFromBot && !targetParticipant) {
                  await sock.sendMessage(
                    chatId,
                    {
                      text: "Tidak bisa mengenali pengirim pesan yang dibalas. Coba balas ulang pesan target dengan *.del* ya.",
                    },
                    replyOptions,
                  );
                  continue;
                }

                if (!isQuotedFromBot && !isBotAdmin) {
                  await sock.sendMessage(
                    chatId,
                    {
                      text: "Jadikan Aiko admin grup dulu ya supaya bisa menghapus pesan anggota lain.",
                    },
                    replyOptions,
                  );
                  continue;
                }

                const deleteKey = isQuotedFromBot
                  ? { remoteJid: chatId, fromMe: true, id: targetId }
                  : {
                      remoteJid: chatId,
                      fromMe: false,
                      id: targetId,
                      participant: targetParticipant,
                    };

                try {
                  await sock.sendMessage(chatId, { delete: deleteKey });
                  if (isBotAdmin && m.key?.id) {
                    await sock.sendMessage(chatId, { delete: m.key }).catch(() => {});
                  }
                } catch (err) {
                  console.error("[Router] Failed to delete group message:", err);
                  await sock.sendMessage(
                    chatId,
                    {
                      text: "Gagal menghapus pesan. Pastikan pesan belum terlalu lama atau Aiko masih menjadi admin grup ya.",
                    },
                    replyOptions,
                  );
                }
                continue;
              }

              // Private chat (DM): WhatsApp only allows revoking the bot's own messages
              const dmBotIds = new Set([
                ...contactAddresses(sock.user),
                ...contactAddresses(sock.authState?.creds?.me),
              ]);
              const senderIds = new Set(
                [senderId, verifiedSender, chatId]
                  .filter(Boolean)
                  .map((id) => jidNormalizedUser(id)),
              );
              const isQuotedFromSender = Boolean(
                normalizedTarget && senderIds.has(normalizedTarget),
              );
              const isQuotedFromBot =
                Boolean(normalizedTarget && dmBotIds.has(normalizedTarget)) ||
                !isQuotedFromSender;

              if (!isQuotedFromBot) {
                await sock.sendMessage(
                  chatId,
                  {
                    text: "Di chat pribadi, WhatsApp hanya mengizinkan aku menghapus pesanku sendiri ya.",
                  },
                  replyOptions,
                );
                continue;
              }

              try {
                await sock.sendMessage(chatId, {
                  delete: { remoteJid: chatId, fromMe: true, id: targetId },
                });
              } catch (err) {
                console.error("[Router] Failed to delete DM message:", err);
                await sock.sendMessage(
                  chatId,
                  { text: "Gagal menghapus pesan tersebut. Coba lagi sebentar ya." },
                  replyOptions,
                );
              }
              continue;
            }

            // --- GROUP UNMUTE COMMAND ---
            case "buka": {
              if (!isGroup) {
                await sock.sendMessage(
                  chatId,
                  { text: "Perintah ini hanya berlaku di dalam grup!" },
                  replyOptions,
                );
                continue;
              }

              const { isSenderAdmin, isBotAdmin } = await checkAdminStatus(
                sock,
                chatId,
                senderId,
              );
              if (!isSenderAdmin) continue;

              if (!isBotAdmin) {
                await sock.sendMessage(
                  chatId,
                  {
                    text: "jadiin aku admin dulu ya, baru bisa bantu ngatur grup",
                  },
                  replyOptions,
                );
                continue;
              }

              try {
                await sock.groupSettingUpdate(chatId, "not_announcement");
                await sock.sendMessage(
                  chatId,
                  {
                    text: "🔓 *Pemberitahuan*: Grup telah dibuka! Semua anggota sekarang bebas mengobrol kembali~",
                  },
                  replyOptions,
                );
              } catch (err) {
                console.error("[Router] Failed to open group:", err);
                await sock.sendMessage(
                  chatId,
                  { text: "Gagal membuka grup. Ada kesalahan teknis!" },
                  replyOptions,
                );
              }
              continue;
            }

            // --- GROUP MUTE COMMAND ---
            case "tutup": {
              if (!isGroup) {
                await sock.sendMessage(
                  chatId,
                  { text: "Perintah ini hanya berlaku di dalam grup!" },
                  replyOptions,
                );
                continue;
              }

              const { isSenderAdmin, isBotAdmin } = await checkAdminStatus(
                sock,
                chatId,
                senderId,
              );
              if (!isSenderAdmin) continue;

              if (!isBotAdmin) {
                await sock.sendMessage(
                  chatId,
                  {
                    text: "Aiko belum dijadikan Admin grup ini! Tolong beri Aiko wewenang admin dulu.",
                  },
                  replyOptions,
                );
                continue;
              }

              try {
                await sock.groupSettingUpdate(chatId, "announcement");
                await sock.sendMessage(
                  chatId,
                  {
                    text: "🔒 *Pemberitahuan*: Grup telah ditutup! Sementara hanya admin yang dapat mengirim pesan.",
                  },
                  replyOptions,
                );
              } catch (err) {
                console.error("[Router] Failed to close group:", err);
                await sock.sendMessage(
                  chatId,
                  { text: "Gagal menutup grup. Terjadi kendala teknis!" },
                  replyOptions,
                );
              }
              continue;
            }

            // --- WARN MODERATION COMMAND ---
            case "warn": {
              if (!isGroup) {
                await sock.sendMessage(
                  chatId,
                  {
                    text: "Perintah .warn hanya bisa digunakan di dalam grup!",
                  },
                  replyOptions,
                );
                continue;
              }

              const { isSenderAdmin, isBotAdmin } = await checkAdminStatus(
                sock,
                chatId,
                senderId,
              );
              if (!isSenderAdmin) continue;

              // Identify target user (from quoted message or mentions)
              const targetUser =
                contextInfo?.participant ||
                (contextInfo?.mentionedJid && contextInfo.mentionedJid[0]);

              if (!targetUser) {
                await sock.sendMessage(
                  chatId,
                  {
                    text: "Harap reply pesan member yang ingin diperingatkan atau tag orangnya!\nContoh: *.warn* (sambil mereply)",
                  },
                  replyOptions,
                );
                continue;
              }

              // Prevent warning admins
              const targetAdminCheck = await checkAdminStatus(
                sock,
                chatId,
                targetUser,
              );
              if (targetAdminCheck.isSenderAdmin) {
                await sock.sendMessage(
                  chatId,
                  {
                    text: "Tidak bisa memberikan peringatan kepada sesama Admin / Owner!",
                  },
                  replyOptions,
                );
                continue;
              }

              const newWarnCount = db.incrementWarn(targetUser, chatId);
              const warnLimit = maxWarnings(db, chatId);
              const userTag = `@${targetUser.replace(/@.+/, "")}`;
              const penalizedTargetId = await senderPhone(sock, targetUser, chatId, undefined, db);
              const wibNow = getWibCalendarParts(msgTime);
              db.penalizeGroupMemberPoints(chatId, penalizedTargetId, WARN_EXP_PENALTY, wibNow.weekKey, wibNow.monthKey);
              if (penalizedTargetId !== targetUser && !db.getGroupMemberActivity(chatId, penalizedTargetId)) {
                db.penalizeGroupMemberPoints(chatId, targetUser, WARN_EXP_PENALTY, wibNow.weekKey, wibNow.monthKey);
              }

              if (newWarnCount >= warnLimit) {
                if (isBotAdmin) {
                  try {
                    await suspendWarnMember(sock, db, chatId, targetUser);
                    await sock.sendMessage(chatId, {
                      text: `🚨 ${userTag} telah mencapai *${newWarnCount}/${warnLimit}* peringatan dan telah dikeluarkan dari grup.`,
                      mentions: [targetUser],
                    });
                  } catch (kickErr) {
                    console.error("[Router] Kick user failed:", kickErr);
                    await sock.sendMessage(chatId, {
                      text: `🚨 ${userTag} sudah mengumpulkan ${newWarnCount}/${warnLimit} peringatan! Mohon Admin manual mengeluarkan user ini (bot gagal kick).`,
                      mentions: [targetUser],
                    });
                  }
                } else {
                  await sock.sendMessage(chatId, {
                    text: `🚨 ${userTag} telah mencapai *${newWarnCount}/${warnLimit}* peringatan! Jadikan Aiko admin jika ingin auto-kick.`,
                    mentions: [targetUser],
                  });
                }
              } else {
                await sock.sendMessage(
                  chatId,
                  {
                    text: `⚠️ *Peringatan Moderasi!* ⚠️\nUser: ${userTag}\nJumlah Peringatan: *${newWarnCount}/${warnLimit}*\n\nJangan melanggar aturan grup lagi ya!`,
                    mentions: [targetUser],
                  },
                  replyOptions,
                );
              }
              continue;
            }

            case "cekwarn": {
              if (!isGroup) {
                await sock.sendMessage(
                  chatId,
                  { text: "Perintah .cekwarn hanya bisa digunakan di dalam grup!" },
                  replyOptions,
                );
                continue;
              }

              const targetUser =
                contextInfo?.participant ||
                (contextInfo?.mentionedJid && contextInfo.mentionedJid[0]) ||
                senderId;
              const currentCount = db.getWarnCount(targetUser, chatId);
              const warnLimit = maxWarnings(db, chatId);
              const userTag = `@${targetUser.replace(/@.+/, "")}`;
              const statusText =
                currentCount === 0
                  ? `✅ ${userTag} belum memiliki peringatan (*0/${warnLimit}*).`
                  : `📋 *Status Peringatan*\nUser: ${userTag}\nJumlah Peringatan: *${currentCount}/${warnLimit}*`;
              await sock.sendMessage(
                chatId,
                { text: statusText, mentions: [targetUser] },
                replyOptions,
              );
              continue;
            }

            case "delwarn":
            case "hapuswarn": {
              if (!isGroup) {
                await sock.sendMessage(
                  chatId,
                  { text: "Perintah .delwarn hanya bisa digunakan di dalam grup!" },
                  replyOptions,
                );
                continue;
              }


              const targetUser =
                contextInfo?.participant ||
                (contextInfo?.mentionedJid && contextInfo.mentionedJid[0]);
              if (!targetUser) {
                await sock.sendMessage(
                  chatId,
                  {
                    text: "Harap reply pesan member atau tag orangnya!\nContoh:\n• *.delwarn* (hapus semua warn)\n• *.delwarn 1* (hapus 1 warn)",
                  },
                  replyOptions,
                );
                continue;
              }

              const warnLimit = maxWarnings(db, chatId);
              const userTag = `@${targetUser.replace(/@.+/, "")}`;
              const beforeCount = db.getWarnCount(targetUser, chatId);
              const nonMentionArgs = args.filter((a) => !a.startsWith("@"));

              if (nonMentionArgs.length === 0) {
                db.resetWarn(targetUser, chatId);
                await sock.sendMessage(
                  chatId,
                  {
                    text:
                      beforeCount > 0
                        ? `✅ Semua peringatan ${userTag} (*${beforeCount}/${warnLimit}*) telah dihapus. Sisa peringatan: *0/${warnLimit}*.`
                        : `ℹ️ ${userTag} memang belum memiliki peringatan (*0/${warnLimit}*).`,
                    mentions: [targetUser],
                  },
                  replyOptions,
                );
                continue;
              }

              if (nonMentionArgs.length !== 1 || !/^\d+$/.test(nonMentionArgs[0])) {
                await sock.sendMessage(
                  chatId,
                  {
                    text: "Format tidak valid. Gunakan *.delwarn* untuk menghapus semua warn, atau *.delwarn <angka>* (contoh: *.delwarn 1*) untuk mengurangi jumlah tertentu.",
                  },
                  replyOptions,
                );
                continue;
              }

              const removeAmount = Number(nonMentionArgs[0]);
              if (!Number.isInteger(removeAmount) || removeAmount < 1 || removeAmount > 100) {
                await sock.sendMessage(
                  chatId,
                  { text: "Jumlah pengurangan warn harus bilangan bulat minimal 1 (contoh: *.delwarn 1*)." },
                  replyOptions,
                );
                continue;
              }

              const afterCount = db.decrementWarn(targetUser, chatId, removeAmount);
              const actuallyRemoved = Math.max(0, beforeCount - afterCount);
              await sock.sendMessage(
                chatId,
                {
                  text:
                    beforeCount === 0
                      ? `ℹ️ ${userTag} belum memiliki peringatan (*0/${warnLimit}*).`
                      : `✅ *${actuallyRemoved}* peringatan ${userTag} telah dihapus. Sisa peringatan: *${afterCount}/${warnLimit}*.`,
                  mentions: [targetUser],
                },
                replyOptions,
              );
              continue;
            }

            case "cancel":
            case "batal": {
              const cancelAllRequested =
                args.length === 1 && ["all", "semua"].includes(args[0].toLowerCase());
              const isOwnerSender = isOwner(verifiedSender);
              if (cancelAllRequested && !isOwnerSender) {
                await sock.sendMessage(
                  chatId,
                  { text: "Hanya owner yang bisa membatalkan proses di semua chat dengan `.cancel all`." },
                  replyOptions,
                );
                continue;
              }
              const isGroupAdminSender =
                isGroup &&
                (cachedAdminStatus?.isSenderAdmin ??
                  (typeof sock.groupMetadata === "function"
                    ? (await checkAdminStatus(sock, chatId, senderId)).isSenderAdmin
                    : false));
              const canCancelOthers = !isGroup || isOwnerSender || isGroupAdminSender;
              const hadAnyInChat = convertTasks.hasAnyInChat(chatId);
              const cancelled = convertTasks.cancelFor(chatId, verifiedSender, {
                canCancelOthers,
                cancelAllChats: cancelAllRequested && isOwnerSender,
              });
              if (cancelled.length === 0) {
                const text =
                  isGroup && hadAnyInChat && !canCancelOthers
                    ? "Tidak ada proses milikmu yang sedang berjalan. Hanya pemilik proses, admin grup, atau owner yang bisa membatalkan proses orang lain."
                    : "Tidak ada proses unduh atau konversi yang sedang berjalan saat ini.";
                await sock.sendMessage(chatId, { text }, replyOptions);
                continue;
              }
              const uniqueLabels = [...new Set(cancelled.map((t) => t.command))].join(", ");
              const scopeNote = cancelAllRequested ? " di semua chat" : "";
              const pluralNote = cancelled.length > 1 ? ` (${cancelled.length} proses)` : "";
              await sock.sendMessage(
                chatId,
                { text: `Proses ${uniqueLabels}${pluralNote}${scopeNote} berhasil dibatalkan.` },
                replyOptions,
              );
              continue;
            }

            case "report": {
              const parsed = extractSupportedMediaUrlFromArgs(args);
              const quotedDocName = quoted?.documentMessage?.fileName || undefined;
              if (parsed.note.length > 2000) {
                await sock.sendMessage(chatId, { text: "Deskripsi laporan maksimal 2000 karakter." }, replyOptions);
                continue;
              }
              const generalReport = Boolean(parsed.note && !parsed.url && !quotedVideo && !quotedDocName);
              const ctx = generalReport ? null : resolveHdReportContext(db, {
                chatId,
                senderId: verifiedSender,
                quotedMessageId: contextInfo?.stanzaId,
                quotedFileName: quotedDocName,
              });
              if (!ctx && !parsed.url && !parsed.note) {
                await sock.sendMessage(
                  chatId,
                  {
                    text:
                      "Tulis masalah yang ingin dilaporkan, misalnya `.report stiker audio tidak bisa difavoritkan`.\n" +
                      "Balas video hasil `.sw` / `.hd status` dengan `.report`, atau kirim `.report <link tiktok/ig> <keterangan opsional>`.",
                  },
                  replyOptions,
                );
                continue;
              }

              const sourceUrl = parsed.url || ctx?.sourceUrl;
              const platform =
                parsed.platform ||
                ctx?.platform ||
                (sourceUrl ? (tiktokLink(sourceUrl) ? "tiktok" : "instagram") : "upload");
              const chatLabel = isGroup ? (groupSettings?.name || chatId) : "Chat Pribadi";

              const saved = saveHdQualityReport(db, {
                reporterId: verifiedSender,
                reporterName: senderName || "User",
                chatId,
                chatLabel,
                command: generalReport ? ".report" : ctx?.command || (parsed.url ? ".sw" : ".hd status"),
                platform,
                sourceUrl,
                fileName: ctx?.fileName || quotedDocName,
                rawBytes: ctx?.rawBytes,
                optBytes: ctx?.optBytes,
                width: ctx?.width,
                height: ctx?.height,
                fps: ctx?.fps,
                durationSec: ctx?.durationSec,
                note: parsed.note || undefined,
                bypassCooldown: isOwner(verifiedSender),
              });

              if (saved.status === "duplicate") {
                await sock.sendMessage(
                  chatId,
                  {
                    text: `Laporan ini sudah tercatat (*#RPT-${saved.existing.id}*) dan diteruskan ke owner. Terima kasih ya!`,
                  },
                  replyOptions,
                );
                continue;
              }

              const targetOwner = ownerJid() || ownerLid();
              const isOwnerPrivateDm = !isGroup && isOwner(verifiedSender);
              const ownerNotice = formatOwnerReportNotification(saved.report);
              broadcastWs?.("hd_reports_update", { count: listHdQualityReports(db).length });
              if (targetOwner && !isOwnerPrivateDm) {
                await sock.sendMessage(targetOwner, { text: ownerNotice }).catch((err) => {
                  console.warn("[Router] Failed to forward .report to owner:", err?.message || err);
                });
                await sock.sendMessage(
                  chatId,
                  {
                    text:
                      `Terima kasih! Laporan *#RPT-${saved.report.id}* sudah diteruskan ke owner (vlio) untuk ditinjau.` +
                      (saved.report.sourceUrl ? `\nLink tercatat: ${saved.report.sourceUrl}` : ""),
                  },
                  replyOptions,
                );
              } else if (isOwnerPrivateDm) {
                await sock.sendMessage(chatId, { text: ownerNotice }, replyOptions);
              } else {
                await sock.sendMessage(
                  chatId,
                  {
                    text: `Laporan *#RPT-${saved.report.id}* sudah dicatat (OWNER_NUMBER belum diisi; owner bisa pantau lewat \`.reports\`).`,
                  },
                  replyOptions,
                );
              }
              continue;
            }

            case "reports":
            case "listreport":
            case "cekreport": {
              if (!isOwner(verifiedSender)) {
                await sock.sendMessage(
                  chatId,
                  { text: "Perintah `.reports` khusus untuk owner (vlio)." },
                  replyOptions,
                );
                continue;
              }
              const sub = args[0]?.toLowerCase();
              if (sub === "clear" || sub === "hapussemua") {
                const cleared = removeHdQualityReport(db);
                broadcastWs?.("hd_reports_update", { count: 0 });
                await sock.sendMessage(
                  chatId,
                  { text: `Berhasil membersihkan ${cleared} laporan.` },
                  replyOptions,
                );
                continue;
              }
              if (sub === "done" || sub === "del" || sub === "hapus") {
                const rawId = (args[1] || "").replace(/^#?rpt-/i, "");
                const numId = Number(rawId);
                if (!Number.isInteger(numId) || numId <= 0) {
                  await sock.sendMessage(
                    chatId,
                    { text: "Format: `.reports done <id>` (contoh: `.reports done 1`)." },
                    replyOptions,
                  );
                  continue;
                }
                if (sub === "done") {
                  let result: Awaited<ReturnType<typeof completeHdQualityReport>>;
                  try {
                    result = await completeHdQualityReport(db, numId, async report => {
                      if (!/^[^@\s]+@(s\.whatsapp\.net|lid)$/.test(report.reporterId)) {
                        throw new Error("Alamat chat pribadi pelapor tidak valid.");
                      }
                      await sock.sendMessage(report.reporterId, {
                        text: `Laporan #RPT-${report.id} sudah ditandai selesai oleh owner.\n${report.note ? `Laporan kamu: ${report.note}\n` : ""}Terima kasih sudah melaporkan masalah ini. Kalau masih terjadi, kirim .report dengan deskripsi terbarunya.`,
                      });
                    });
                  } catch (error) {
                    console.warn("[Reports] Completion notification failed:", error instanceof Error ? error.message : error);
                    await sock.sendMessage(chatId, {
                      text: `Pemberitahuan laporan #RPT-${numId} gagal dikirim. Laporan tetap tersimpan. Coba lagi dengan .reports done ${numId}.`,
                    }, replyOptions);
                    continue;
                  }
                  broadcastWs?.("hd_reports_update", { count: listHdQualityReports(db).length });
                  const text = result === "completed"
                    ? `Laporan #RPT-${numId} selesai. Pemberitahuan sudah dikirim ke chat pribadi pelapor.`
                    : result === "in_progress"
                      ? `Pemberitahuan laporan #RPT-${numId} sedang dikirim.`
                      : `Laporan #RPT-${numId} tidak ditemukan.`;
                  await sock.sendMessage(chatId, { text }, replyOptions);
                  continue;
                }
                const removed = removeHdQualityReport(db, numId);
                if (removed > 0) {
                  broadcastWs?.("hd_reports_update", { count: listHdQualityReports(db).length });
                }
                await sock.sendMessage(
                  chatId,
                  {
                    text: removed > 0
                      ? `Laporan *#RPT-${numId}* dihapus dari daftar.`
                      : `Laporan *#RPT-${numId}* tidak ditemukan.`,
                  },
                  replyOptions,
                );
                continue;
              }
              await sock.sendMessage(
                chatId,
                { text: formatOwnerReportList(listHdQualityReports(db)) },
                replyOptions,
              );
              continue;
            }

            case "tt":
            case "tiktok": {
              const activeWaModel = getModelDefinition(getActiveWhatsAppModel(db));
              if (activeWaModel && !activeWaModel.features.media_stickers_tiktok) {
                await sock.sendMessage(
                  chatId,
                  {
                    text: `Fitur .tt tidak tersedia pada model ${activeWaModel.name} ${activeWaModel.codename}. Ganti model WhatsApp ke Aiko 5 Sakura atau Aiko 4.0 Peony.`,
                  },
                  replyOptions,
                );
                continue;
              }
              const link = args.length === 1 && tiktokLink(args[0]);
              if (!link) {
                await sock.sendMessage(chatId, { text: "Kirim .tt diikuti satu tautan video TikTok. Salin tautannya dari menu Bagikan di TikTok." }, replyOptions);
                continue;
              }
              const ttQuota = await consumeGroupQuotaOrDeny("media");
              if (ttQuota === false) continue;
              const ttTask = convertTasks.register(chatId, verifiedSender, ".tt");
              await sock.sendMessage(chatId, { text: "Sebentar, aku ambil videonya dari TikTok." }, replyOptions);
              try {
                const { buffer, fileName } = await downloadTikTok(link, {
                  optimizeForWhatsApp: true,
                  signal: ttTask.controller.signal,
                  onLargeFileDetected: async ({ sizeMb, estimatedSeconds }) => {
                    if (ttTask.controller.signal.aborted) return;
                    await sock.sendMessage(
                      chatId,
                      {
                        text: `File videonya lumayan gede (${sizeMb.toFixed(1)} MB), jadi mungkin akan memakan waktu. Estimasi selesai sekitar ${formatDownloadEta(estimatedSeconds)} lagi ya.`,
                      },
                      replyOptions,
                    ).catch(() => {});
                  },
                });
                throwIfAborted(ttTask.controller.signal, ".tt");
                const sentTtMsg = await sock.sendMessage(chatId, {
                  document: buffer, mimetype: "video/mp4", fileName,
                  caption:
                    "Kalau burik pas di-post ke status, balas video ini dengan `.hd status`.\n\n" +
                    "✨ *Update Fitur Baru: `.sw <link>`*\n" +
                    "Sekarang kamu bisa langsung kirim `.sw <link tiktok/ig>` untuk menggabungkan unduh (`.tt`/`.ig`) + siapkan HD Status (`.hd status`) dalam satu perintah — kualitas tetap tajam sesuai resolusi & FPS sumber saat di-post ke Status WA!",
                }, replyOptions);
                rememberMediaSource(db, {
                  chatId,
                  senderId: verifiedSender,
                  messageId: sentTtMsg?.key?.id || undefined,
                  sourceUrl: link.href,
                  platform: "tiktok",
                  fileName,
                });
              } catch (err: any) {
                if (ttQuota) {
                  refundGroupFeatureQuota(db, ttQuota, {
                    groupId: chatId,
                    userId: verifiedSender,
                    kind: "media",
                  });
                }
                if (ttTask.controller.signal.aborted || err instanceof CancelledError) {
                  console.log("[Router] .tt download cancelled by user.");
                } else {
                  console.warn("[Router] .tt download failed:", err?.message || err);
                  await sock.sendMessage(chatId, { text: "Video belum berhasil diambil atau dikirim. Pastikan tautannya publik, lalu coba lagi." }, replyOptions);
                }
              } finally {
                convertTasks.unregister(ttTask.id);
              }
              continue;
            }

            case "sw":
            case "hd": {
              // Combined `.sw <link>` flow: download TikTok/Instagram link + auto-optimize with Wink-style HD Status in one command.
              // Preserves owner DM reply-based `.sw` (0 args) for Status publishing.
              const isSwDownloader = command === "sw" && (args.length >= 1 || isGroup || !isOwner(verifiedSender));
              if (isSwDownloader) {
                const rawUrl = args.length === 1 ? args[0] : "";
                const ttLink = rawUrl ? tiktokLink(rawUrl) : undefined;
                const igLink = !ttLink && rawUrl ? instagramLink(rawUrl) : undefined;
                if (!ttLink && !igLink) {
                  // Preserve personal Status session handling when OWNER_STATUS_ENABLED is active and non-URL audience args are passed
                  if (process.env.OWNER_STATUS_ENABLED === "true" && !isGroup && isOwner(verifiedSender)) {
                    continue;
                  }
                  await sock.sendMessage(
                    chatId,
                    {
                      text:
                        "Kirim `.sw <link tiktok/instagram>` untuk langsung unduh dan optimalkan video menjadi HD siap Status WA.\n" +
                        "Contoh:\n• `.sw https://vt.tiktok.com/...`\n• `.sw https://www.instagram.com/reel/...`",
                    },
                    replyOptions,
                  );
                  continue;
                }

                const activeWaModel = getModelDefinition(getActiveWhatsAppModel(db));
                if (ttLink && activeWaModel && !activeWaModel.features.media_stickers_tiktok) {
                  await sock.sendMessage(
                    chatId,
                    {
                      text: `Fitur .sw (TikTok HD Status) tidak tersedia pada model ${activeWaModel.name} ${activeWaModel.codename}. Ganti ke Aiko 5 Sakura atau Aiko 4.0 Peony.`,
                    },
                    replyOptions,
                  );
                  continue;
                }
                if (igLink && activeWaModel && !activeWaModel.features.media_ttm_ig) {
                  await sock.sendMessage(
                    chatId,
                    {
                      text: `Fitur .sw (Instagram HD Status) khusus tersedia di Aiko 5 Sakura. Model aktif sekarang: ${activeWaModel.name} ${activeWaModel.codename}. Ganti ke Aiko 5 Sakura.`,
                    },
                    replyOptions,
                  );
                  continue;
                }

                if (isStatusVideoBusy()) {
                  await sock.sendMessage(chatId, { text: "Aiko sedang menyiapkan video HD lain. Coba lagi sebentar ya." }, replyOptions);
                  continue;
                }

                const swQuota = await consumeGroupQuotaOrDeny("media");
                if (swQuota === false) continue;

                const swTask = convertTasks.register(chatId, verifiedSender, ".sw");
                activeStatusVideoTaskId = swTask.id;
                let swStage: "download" | "optimize" = "download";
                const sendOptimizedStatusVideo = async (
                  optimized: Buffer,
                  caption: string,
                  fileName: string,
                ): Promise<string | undefined> => {
                  throwIfAborted(swTask.controller.signal, ".sw");
                  if (optimized.length > 48 * 1024 * 1024) {
                    const sent = await sock.sendMessage(
                      chatId,
                      {
                        document: optimized,
                        mimetype: "video/mp4",
                        fileName,
                        caption,
                      },
                      replyOptions,
                    );
                    return sent?.key?.id || undefined;
                  } else {
                    const sent = await sock.sendMessage(
                      chatId,
                      {
                        video: optimized,
                        mimetype: "video/mp4",
                        caption,
                      },
                      replyOptions,
                    );
                    return sent?.key?.id || undefined;
                  }
                };
                try {
                  if (ttLink) {
                    await sock.sendMessage(
                      chatId,
                      { text: "Sebentar ya, aku ambil video TikTok-nya lalu langsung optimalkan jadi HD Status..." },
                      replyOptions,
                    );
                    const { buffer: rawBuf, fileName } = await downloadTikTok(ttLink, {
                      signal: swTask.controller.signal,
                      onLargeFileDetected: async ({ sizeMb, estimatedSeconds }) => {
                        if (swTask.controller.signal.aborted) return;
                        await sock.sendMessage(
                          chatId,
                          {
                            text: `File videonya lumayan gede (${sizeMb.toFixed(1)} MB), jadi mungkin akan memakan waktu. Estimasi selesai unduh sekitar ${formatDownloadEta(estimatedSeconds)} lagi ya.`,
                          },
                          replyOptions,
                        ).catch(() => {});
                      },
                    });
                    throwIfAborted(swTask.controller.signal, ".sw");
                    swStage = "optimize";
                    let ttPlan: HdStatusVideoPlan | null = null;
                    const optimized = await enhanceVideoForHdStatus(rawBuf, {
                      signal: swTask.controller.signal,
                      onPlanReady: async (plan) => {
                        ttPlan = plan;
                        if (swTask.controller.signal.aborted) return;
                        await sock.sendMessage(
                          chatId,
                          {
                            text: `Video terunduh (${(rawBuf.length / (1024 * 1024)).toFixed(1)} MB). Lagi menyiapkan HD Status sesuai kualitas sumber (${plan.width}x${plan.height} ${plan.fps}fps, estimasi ${formatDownloadEta(plan.estimatedSeconds)})...`,
                          },
                          replyOptions,
                        ).catch(() => {});
                      },
                    });
                    const rawMb = (rawBuf.length / (1024 * 1024)).toFixed(1);
                    const optMb = (optimized.length / (1024 * 1024)).toFixed(1);
                    const sentSwId = await sendOptimizedStatusVideo(
                      optimized,
                      `Video HD Status siap di-post! (${rawMb} MB -> ${optMb} MB)\n\n${HD_STATUS_BETA_WARNING}`,
                      fileName,
                    );
                    const ttPlanInfo = ttPlan as HdStatusVideoPlan | null;
                    rememberHdStatusResult(db, {
                      chatId,
                      senderId: verifiedSender,
                      messageId: sentSwId,
                      command: ".sw",
                      sourceUrl: ttLink.href,
                      platform: "tiktok",
                      fileName,
                      rawBytes: rawBuf.length,
                      optBytes: optimized.length,
                      width: ttPlanInfo?.width,
                      height: ttPlanInfo?.height,
                      fps: ttPlanInfo?.fps,
                      durationSec: ttPlanInfo?.durationSec,
                    });
                  } else if (igLink) {
                    await sock.sendMessage(
                      chatId,
                      { text: "Sebentar ya, aku ambil media Instagram-nya lalu langsung optimalkan jadi HD Status..." },
                      replyOptions,
                    );
                    const items = await downloadInstagram(igLink, { signal: swTask.controller.signal });
                    for (let idx = 0; idx < items.length; idx++) {
                      throwIfAborted(swTask.controller.signal, ".sw");
                      const item = items[idx];
                      const prefix = items.length > 1 ? `(${idx + 1}/${items.length}) ` : "";
                      if (item.kind === "video") {
                        swStage = "optimize";
                        let igPlan: HdStatusVideoPlan | null = null;
                        const optimized = await enhanceVideoForHdStatus(item.buffer, {
                          signal: swTask.controller.signal,
                          onPlanReady: async (plan) => {
                            igPlan = plan;
                            if (swTask.controller.signal.aborted) return;
                            await sock.sendMessage(
                              chatId,
                              {
                                text: `Video Instagram terunduh (${(item.buffer.length / (1024 * 1024)).toFixed(1)} MB). Lagi menyiapkan HD Status sesuai kualitas sumber (${plan.width}x${plan.height} ${plan.fps}fps, estimasi ${formatDownloadEta(plan.estimatedSeconds)})...`,
                              },
                              replyOptions,
                            ).catch(() => {});
                          },
                        });
                        const rawMb = (item.buffer.length / (1024 * 1024)).toFixed(1);
                        const optMb = (optimized.length / (1024 * 1024)).toFixed(1);
                        const sentSwId = await sendOptimizedStatusVideo(
                          optimized,
                          `${prefix}Video HD Status siap di-post! (${rawMb} MB -> ${optMb} MB)\n\n${HD_STATUS_BETA_WARNING}`,
                          item.fileName,
                        );
                        const igPlanInfo = igPlan as HdStatusVideoPlan | null;
                        rememberHdStatusResult(db, {
                          chatId,
                          senderId: verifiedSender,
                          messageId: sentSwId,
                          command: ".sw",
                          sourceUrl: igLink.href,
                          platform: "instagram",
                          fileName: item.fileName,
                          rawBytes: item.buffer.length,
                          optBytes: optimized.length,
                          width: igPlanInfo?.width,
                          height: igPlanInfo?.height,
                          fps: igPlanInfo?.fps,
                          durationSec: igPlanInfo?.durationSec,
                        });
                      } else {
                        throwIfAborted(swTask.controller.signal, ".sw");
                        await sock.sendMessage(
                          chatId,
                          {
                            image: item.buffer,
                            mimetype: "image/jpeg",
                            caption: `${prefix}Foto Instagram HD siap di-post ke Status!`,
                          },
                          replyOptions,
                        );
                      }
                    }
                  }
                } catch (err: any) {
                  if (swQuota) {
                    refundGroupFeatureQuota(db, swQuota, {
                      groupId: chatId,
                      userId: verifiedSender,
                      kind: "media",
                    });
                  }
                  if (swTask.controller.signal.aborted || err instanceof CancelledError) {
                    console.log("[Router] .sw <link> cancelled by user.");
                  } else {
                    console.warn("[Router] .sw <link> failed:", err?.message || err);
                    const rawErr = typeof err?.message === "string" ? err.message.trim() : "";
                    const isSafeUserMsg =
                      swStage === "download" &&
                      Boolean(igLink) &&
                      rawErr.length > 0 &&
                      rawErr.length <= 180 &&
                      !/[\\/]|Command failed|ENOENT|ECONN|ETIMEDOUT|fetch failed|ERR_|http/i.test(rawErr);
                    const errMsg =
                      swStage === "optimize"
                        ? "Video berhasil diunduh, tapi belum berhasil dioptimalkan ke HD Status. Coba lagi sebentar ya."
                        : isSafeUserMsg
                          ? rawErr
                          : ttLink
                            ? "Video TikTok belum berhasil diambil. Pastikan tautannya publik, lalu coba lagi."
                            : "Media Instagram belum berhasil diambil. Pastikan postingan bersifat publik, lalu coba lagi.";
                    await sock.sendMessage(chatId, { text: errMsg }, replyOptions);
                  }
                } finally {
                  convertTasks.unregister(swTask.id);
                  if (activeStatusVideoTaskId === swTask.id) activeStatusVideoTaskId = null;
                }
                continue;
              }

              const publishStatus = command === "sw";
              if (publishStatus && args.length) continue; // The sender's personal Status session handles explicit audiences.
              if (publishStatus && (isGroup || !isOwner(verifiedSender))) continue;
              if (publishStatus && process.env.OWNER_STATUS_ENABLED === "true") {
                await sock.sendMessage(chatId, { text: "Sesi Status pribadi sedang disiapkan. Tautkan nomor owner lewat QR di laptop, lalu tentukan nomor penonton sebelum unggahan pertama." });
                continue;
              }
              const viewer = ownerJid();
              if (publishStatus && !viewer) {
                await sock.sendMessage(chatId, { text: "Isi OWNER_NUMBER dulu supaya Aiko tahu siapa yang boleh melihat Status." });
                continue;
              }
              const target = msg.documentMessage || msg.videoMessage ? msg : quoted;
              const video = target?.videoMessage;
              const document = target?.documentMessage;
              const mp4Document = document && (document.mimetype?.toLowerCase() === "video/mp4" || /\.mp4$/i.test(document.fileName || ""));
              if (!video && !mp4Document) {
                const text = publishStatus ? "Balas dokumen MP4 dengan .sw untuk memasangnya di Status Aiko. Penontonnya hanya owner." : "Kirim file MP4 sebagai Dokumen dengan caption .hd, atau balas dokumen MP4 dengan .hd.";
                await sock.sendMessage(chatId, { text }, replyOptions);
                continue;
              }
              if (isStatusVideoBusy()) {
                await sock.sendMessage(chatId, { text: "Aiko sedang menyiapkan video lain. Coba lagi sebentar." }, replyOptions);
                continue;
              }
              const isHdStatus = command === "hd" && args.length === 1 && args[0].toLowerCase() === "status";
              const hdTaskLabel = isHdStatus ? ".hd status" : publishStatus ? ".sw" : ".hd";
              const hdTask = convertTasks.register(chatId, verifiedSender, hdTaskLabel);
              activeStatusVideoTaskId = hdTask.id;
              let quota: Awaited<ReturnType<typeof consumeGroupQuotaOrDeny>> = null;
              try {
                quota = await consumeGroupQuotaOrDeny("media");
                if (quota === false) continue;
                const buffer = video
                  ? await downloadMediaBuffer(video, "video", TIKTOK_MP4_MAX_BYTES, hdTask.controller.signal)
                  : await downloadMediaBuffer(document!, "document", TIKTOK_MP4_MAX_BYTES, hdTask.controller.signal);
                throwIfAborted(hdTask.controller.signal, hdTaskLabel);
                const isStatusMode = publishStatus || isHdStatus;
                let hdPlan: HdStatusVideoPlan | null = null;
                const optimized = isStatusMode
                  ? await enhanceVideoForHdStatus(buffer, {
                      signal: hdTask.controller.signal,
                      onPlanReady: isHdStatus
                        ? async (plan) => {
                            hdPlan = plan;
                            if (hdTask.controller.signal.aborted) return;
                            await sock.sendMessage(
                              chatId,
                              {
                                text: `Sebentar ya, sedang menyiapkan video HD Status sesuai kualitas sumber (${plan.width}x${plan.height} ${plan.fps}fps, estimasi ${formatDownloadEta(plan.estimatedSeconds)})...`,
                              },
                              replyOptions,
                            ).catch(() => {});
                          }
                        : undefined,
                    })
                  : await normalizeVideoForWhatsApp(buffer, { signal: hdTask.controller.signal });
                throwIfAborted(hdTask.controller.signal, hdTaskLabel);
                if (isHdStatus) {
                  const rawMb = (buffer.length / (1024 * 1024)).toFixed(1);
                  const optMb = (optimized.length / (1024 * 1024)).toFixed(1);
                  const hdCaption = `Video HD Status siap di-post! (${rawMb} MB -> ${optMb} MB)\n\n${HD_STATUS_BETA_WARNING}`;
                  const sentHdMsg =
                    optimized.length > 48 * 1024 * 1024
                      ? await sock.sendMessage(
                          chatId,
                          {
                            document: optimized,
                            mimetype: "video/mp4",
                            fileName: document?.fileName || "Aiko-HD-Status.mp4",
                            caption: hdCaption,
                          },
                          replyOptions,
                        )
                      : await sock.sendMessage(
                          chatId,
                          {
                            video: optimized,
                            mimetype: "video/mp4",
                            caption: hdCaption,
                          },
                          replyOptions,
                        );
                  const matchedSource = findMediaSource(db, {
                    chatId,
                    senderId: verifiedSender,
                    quotedMessageId: contextInfo?.stanzaId,
                    quotedFileName: document?.fileName || undefined,
                  });
                  const hdPlanInfo = hdPlan as HdStatusVideoPlan | null;
                  rememberHdStatusResult(db, {
                    chatId,
                    senderId: verifiedSender,
                    messageId: sentHdMsg?.key?.id || undefined,
                    command: ".hd status",
                    sourceUrl: matchedSource?.sourceUrl,
                    platform: matchedSource?.platform || "upload",
                    fileName: document?.fileName || matchedSource?.fileName || undefined,
                    rawBytes: buffer.length,
                    optBytes: optimized.length,
                    width: hdPlanInfo?.width,
                    height: hdPlanInfo?.height,
                    fps: hdPlanInfo?.fps,
                    durationSec: hdPlanInfo?.durationSec,
                  });
                  continue;
                }
                if (publishStatus && viewer) {
                  await sock.sendMessage("status@broadcast", { video: optimized, mimetype: "video/mp4" }, { broadcast: true, statusJidList: [viewer] });
                  await sock.sendMessage(chatId, { text: "Terkirim ke Status Aiko. Penonton: owner saja." }).catch(() => {});
                  continue;
                }
                await sock.sendMessage(chatId, {
                  document: optimized,
                  mimetype: "video/mp4",
                  fileName: "Aiko-Status.mp4",
                  caption: !isGroup && isOwner(verifiedSender)
                    ? "Balas dokumen ini dengan .sw untuk memasangnya di Status Aiko. Penontonnya hanya owner."
                    : "Simpan MP4 ini dan unggah dari galeri. WhatsApp masih bisa mengompres video saat diunggah ke Status.",
                }, replyOptions);
              } catch (err) {
                if (quota) refundGroupFeatureQuota(db, quota, { groupId: chatId, userId: verifiedSender, kind: "media" });
                if (hdTask.controller.signal.aborted || err instanceof CancelledError) {
                  console.log(`[Router] ${hdTaskLabel} cancelled by user.`);
                } else {
                  await sock.sendMessage(chatId, { text: "Video belum bisa diproses. Coba balas file MP4 yang bisa diputar." }, replyOptions);
                }
              } finally {
                convertTasks.unregister(hdTask.id);
                if (activeStatusVideoTaskId === hdTask.id) activeStatusVideoTaskId = null;
              }
              continue;
            }

            case "igm":
            case "rvo":
            case "mp3":
            case "yt":
            case "ytm":
            case "pin":
            case "fb":
            case "fbm": {
              let request;
              try {
                request = prepareMediaRequest(command as MediaCommand, args, msg, command === "rvo"
                  ? mediaReferences.resolve(chatId,contextInfo?.stanzaId,quoted) : quoted);
              } catch (error: any) {
                await sock.sendMessage(chatId, {text: error.message}, replyOptions);
                continue;
              }
              const quota = await consumeGroupQuotaOrDeny("media");
              if (quota === false) continue;
              const task = convertTasks.register(chatId, verifiedSender, "." + command);
              let delivered = 0;
              try {
                await sock.sendMessage(chatId, {text: "Sebentar ya, aku proses medianya. Ketik .cancel untuk membatalkan."}, replyOptions);
                await runMediaRequest(request, media, async content => {
                  throwIfAborted(task.controller.signal);
                  await sock.sendMessage(chatId, content as any, replyOptions);
                  delivered++;
                }, task.controller.signal);
              } catch (error: any) {
                if (quota && delivered === 0) refundGroupFeatureQuota(db, quota, {
                  groupId: chatId, userId: verifiedSender, kind: "media",
                });
                if (!task.controller.signal.aborted && !isAbortError(error)) {
                  console.warn(`[Router] .${command} failed:`, error?.message || error);
                  await sock.sendMessage(chatId, {text: error instanceof MediaCommandError ? error.message : command === "rvo"
                    ? "Media sekali lihat sudah tidak tersedia atau gagal diunduh. Bot hanya bisa mengirim ulang media yang masih bisa diakses."
                    : "Media belum berhasil diproses. Batas ukuran 128 MB; konversi MP3 membutuhkan video dengan audio. Unduhan membutuhkan tautan publik yang dapat diakses tanpa login. Jika masih gagal, kirim .report beserta deskripsinya."}, replyOptions);
                }
              } finally {
                convertTasks.unregister(task.id);
              }
              continue;
            }

            case "ttm": {
              const activeWaModel = getModelDefinition(getActiveWhatsAppModel(db));
              if (activeWaModel && !activeWaModel.features.media_ttm_ig) {
                await sock.sendMessage(
                  chatId,
                  {
                    text: `Fitur .ttm (ubah TikTok jadi MP3) khusus tersedia di Aiko 5 Sakura. Model aktif sekarang: ${activeWaModel.name} ${activeWaModel.codename}. Ganti ke Aiko 5 Sakura.`,
                  },
                  replyOptions,
                );
                continue;
              }
              const link = args.length === 1 && tiktokLink(args[0]);
              if (!link) {
                await sock.sendMessage(chatId, { text: "Kirim .ttm diikuti satu tautan video TikTok untuk diubah menjadi file audio MP3." }, replyOptions);
                continue;
              }
              const ttmQuota = await consumeGroupQuotaOrDeny("media");
              if (ttmQuota === false) continue;
              const ttmTask = convertTasks.register(chatId, verifiedSender, ".ttm");
              await sock.sendMessage(chatId, { text: "Sebentar ya, aku unduh video TikTok-nya lalu ubah jadi MP3..." }, replyOptions);
              try {
                const { buffer, fileName } = await downloadTikTokAudio(link, undefined, undefined, {
                  signal: ttmTask.controller.signal,
                });
                throwIfAborted(ttmTask.controller.signal, ".ttm");
                await sock.sendMessage(chatId, {
                  audio: buffer,
                  mimetype: "audio/mpeg",
                  fileName,
                  ptt: false,
                }, replyOptions);
              } catch (err: any) {
                if (ttmQuota) {
                  refundGroupFeatureQuota(db, ttmQuota, {
                    groupId: chatId,
                    userId: verifiedSender,
                    kind: "media",
                  });
                }
                if (ttmTask.controller.signal.aborted || err instanceof CancelledError) {
                  console.log("[Router] .ttm cancelled by user.");
                } else {
                  console.warn("[Router] .ttm failed:", err?.message || err);
                  await sock.sendMessage(chatId, { text: "Audio MP3 dari TikTok belum berhasil diproses. Pastikan tautan video publik lalu coba lagi." }, replyOptions);
                }
              } finally {
                convertTasks.unregister(ttmTask.id);
              }
              continue;
            }

            case "ig": {
              const activeWaModel = getModelDefinition(getActiveWhatsAppModel(db));
              if (activeWaModel && !activeWaModel.features.media_ttm_ig) {
                await sock.sendMessage(
                  chatId,
                  {
                    text: `Fitur .ig (unduh foto/video Instagram) khusus tersedia di Aiko 5 Sakura. Model aktif sekarang: ${activeWaModel.name} ${activeWaModel.codename}. Ganti ke Aiko 5 Sakura.`,
                  },
                  replyOptions,
                );
                continue;
              }
              const link = args.length === 1 && instagramLink(args[0]);
              if (!link) {
                await sock.sendMessage(chatId, { text: "Kirim .ig diikuti satu tautan postingan atau reel Instagram publik (contoh: .ig https://www.instagram.com/reel/...)." }, replyOptions);
                continue;
              }
              const igQuota = await consumeGroupQuotaOrDeny("media");
              if (igQuota === false) continue;
              const igTask = convertTasks.register(chatId, verifiedSender, ".ig");
              await sock.sendMessage(chatId, { text: "Sebentar ya, aku ambil foto/video dari Instagram..." }, replyOptions);
              try {
                const items = await downloadInstagram(link, { signal: igTask.controller.signal });
                for (let idx = 0; idx < items.length; idx++) {
                  throwIfAborted(igTask.controller.signal, ".ig");
                  const item = items[idx];
                  const isLast = idx === items.length - 1;
                  const swPromo =
                    "\n\n✨ *Update Fitur Baru: `.sw <link>`*\n" +
                    "Sekarang kamu bisa langsung kirim `.sw <link ig/tiktok>` untuk gabungkan unduh (`.ig`/`.tt`) + siapkan HD Status (`.hd status`) sekaligus — kualitas tetap tajam sesuai resolusi & FPS sumber saat di-post ke Status WA!";
                  const baseCaption = items.length > 1
                    ? `Instagram (${idx + 1}/${items.length})`
                    : "Ini media Instagram yang kamu minta.";
                  const caption = isLast ? `${baseCaption}${swPromo}` : baseCaption;
                  if (item.kind === "video") {
                    // Send large videos (>48 MB) as MP4 document so WhatsApp never rejects inline video size
                    const sentIgMsg =
                      item.buffer.length > 48 * 1024 * 1024
                        ? await sock.sendMessage(chatId, {
                            document: item.buffer,
                            mimetype: "video/mp4",
                            fileName: item.fileName,
                            caption,
                          }, replyOptions)
                        : await sock.sendMessage(chatId, {
                            video: item.buffer,
                            mimetype: "video/mp4",
                            caption,
                          }, replyOptions);
                    rememberMediaSource(db, {
                      chatId,
                      senderId: verifiedSender,
                      messageId: sentIgMsg?.key?.id || undefined,
                      sourceUrl: link.href,
                      platform: "instagram",
                      fileName: item.fileName,
                    });
                  } else {
                    await sock.sendMessage(chatId, {
                      image: item.buffer,
                      mimetype: "image/jpeg",
                      caption,
                    }, replyOptions);
                  }
                }
              } catch (err: any) {
                if (igQuota) {
                  refundGroupFeatureQuota(db, igQuota, {
                    groupId: chatId,
                    userId: verifiedSender,
                    kind: "media",
                  });
                }
                if (igTask.controller.signal.aborted || err instanceof CancelledError) {
                  console.log("[Router] .ig cancelled by user.");
                } else {
                  const msg = err?.message || "Media Instagram belum berhasil diambil. Pastikan postingan bersifat publik.";
                  await sock.sendMessage(chatId, { text: msg }, replyOptions);
                }
              } finally {
                convertTasks.unregister(igTask.id);
              }
              continue;
            }

            // --- MENU & HELP COMMAND ---
            case "mode": {
              const scopeKey = studyModeKey(chatId, verifiedSender, isGroup);
              const parsedMode = parseModeCommand(args);
              const aiAvailableHere =
                globalFeatures.aiChat &&
                (!isGroup
                  ? globalFeatures.privateChat
                  : (groupSettings ? groupSettings.aiChatEnabled : true));

              if (parsedMode.action === "status") {
                await sock.sendMessage(
                  chatId,
                  { text: formatStudyModeGuide(isStudyModeActive(db, scopeKey)) },
                  replyOptions,
                );
                continue;
              }
              if (parsedMode.action === "deactivate") {
                const wasActive = deactivateStudyMode(db, scopeKey);
                await sock.sendMessage(
                  chatId,
                  {
                    text: wasActive
                      ? "✅ *Mode Tugas dinonaktifkan.* Aiko kembali ke mode obrolan normal ya~ 🌸"
                      : "Aiko sudah berada di *Mode Normal* kok.",
                  },
                  replyOptions,
                );
                continue;
              }
              if (parsedMode.action === "reset") {
                if (!isStudyModeActive(db, scopeKey)) {
                  await sock.sendMessage(
                    chatId,
                    { text: "Mode Tugas belum aktif. Kirim `.mode tugas` dulu untuk mengaktifkannya ya." },
                    replyOptions,
                  );
                  continue;
                }
                resetStudyMode(db, scopeKey);
                await sock.sendMessage(
                  chatId,
                  { text: "🔄 Konteks soal di *Mode Tugas* sudah dibersihkan. Silakan kirim soal barunya ya!" },
                  replyOptions,
                );
                continue;
              }
              if (parsedMode.action === "unknown") {
                await sock.sendMessage(
                  chatId,
                  {
                    text: `Mode \`${parsedMode.raw}\` belum dikenali.\n\n${formatStudyModeGuide(isStudyModeActive(db, scopeKey))}`,
                  },
                  replyOptions,
                );
                continue;
              }

              // parsedMode.action === "activate"
              if (!aiAvailableHere) {
                await sock.sendMessage(
                  chatId,
                  {
                    text: isGroup
                      ? "Chat AI di grup ini sedang nonaktif. Minta admin mengaktifkan dengan `.aichat on` dulu ya."
                      : "Fitur chat AI pribadi sedang dinonaktifkan.",
                  },
                  replyOptions,
                );
                continue;
              }

              if (!isGroup) {
                db.deleteSetting("wa-roleplay:" + verifiedSender);
              }
              activateStudyMode(db, scopeKey);

              const inlineVisualMedia =
                visualMedia && visualKind !== "sticker" ? visualMedia : undefined;
              if (!parsedMode.inlineQuestion && !inlineVisualMedia) {
                await sock.sendMessage(
                  chatId,
                  {
                    text: [
                      "🎓 *Mode Tugas AKTIF!*",
                      "Aiko sekarang memakai *penalaran mendalam* dan *pencarian web/Google otomatis* untuk menjawab soal secara akurat dan terverifikasi.",
                      "",
                      "• Kirim soal teks atau foto soal langsung di sini" +
                        (isGroup ? " (mention atau balas pesan Aiko di grup)." : "."),
                      "• Kirim `.mode tugas reset` untuk memulai topik soal baru.",
                      "• Kirim `.mode normal` atau `.mode off` untuk kembali ke obrolan biasa.",
                    ].join("\n"),
                  },
                  replyOptions,
                );
                continue;
              }

              // Activate + immediately solve inline question / attached photo
              const qDecision = await consumeGroupQuotaOrDeny("ai");
              if (qDecision === false) continue;
              let keepAlive: NodeJS.Timeout | undefined;
              try {
                let visual: VisualInput | undefined;
                if (inlineVisualMedia) {
                  if (
                    !globalFeatures.mediaUnderstanding ||
                    (isGroup && !db.getSetting("media-replies:" + chatId, true))
                  ) {
                    if (qDecision) {
                      refundGroupFeatureQuota(db, qDecision, {
                        groupId: chatId,
                        userId: verifiedSender,
                        kind: "ai",
                      });
                    }
                    await sock.sendMessage(
                      chatId,
                      { text: "Fitur baca foto sedang dimatikan. Ketik isi soalnya dulu ya biar aku kerjakan di Mode Tugas." },
                      replyOptions,
                    );
                    continue;
                  }
                  if (!visionConfigured()) {
                    if (qDecision) {
                      refundGroupFeatureQuota(db, qDecision, {
                        groupId: chatId,
                        userId: verifiedSender,
                        kind: "ai",
                      });
                    }
                    await sock.sendMessage(
                      chatId,
                      { text: "Fitur baca foto soal belum diaktifkan di server. Ketik isi soalnya dulu ya." },
                      replyOptions,
                    );
                    continue;
                  }
                  visual = await loadVisual(inlineVisualMedia, visualKind);
                }

                await sock.sendPresenceUpdate?.("composing", chatId)?.catch(() => {});
                keepAlive = setInterval(() => {
                  sock.sendPresenceUpdate?.("composing", chatId)?.catch(() => {});
                }, 10_000);

                const result = await solveStudy(db, {
                  scopeKey,
                  question: parsedMode.inlineQuestion || "",
                  senderName,
                  userId: verifiedSender,
                  groupId: isGroup ? chatId : undefined,
                  visual,
                });
                if (result.busy && qDecision) {
                  refundGroupFeatureQuota(db, qDecision, {
                    groupId: chatId,
                    userId: verifiedSender,
                    kind: "ai",
                  });
                }
                for (let i = 0; i < result.chunks.length; i++) {
                  await sock.sendMessage(
                    chatId,
                    { text: result.chunks[i] },
                    i === 0 ? replyOptions : undefined,
                  );
                }
                await sock.sendPresenceUpdate?.("available", chatId)?.catch(() => {});
                if (broadcastWs) {
                  broadcastWs("token_usage", { totalUsed: db.getTotalTokensUsed() });
                }
              } catch (studyErr) {
                if (qDecision) {
                  refundGroupFeatureQuota(db, qDecision, {
                    groupId: chatId,
                    userId: verifiedSender,
                    kind: "ai",
                  });
                }
                console.error("[Router] Study mode error:", studyErr);
                await sock.sendMessage(
                  chatId,
                  {
                    text:
                      studyErr instanceof Error &&
                      /DEEPSEEK_API_KEY|Pertanyaan terlalu panjang|Fitur baca foto|Jawaban mode tugas|belum berhasil membaca|Kirim pertanyaan/.test(
                        studyErr.message,
                      )
                        ? studyErr.message
                        : "Mode Tugas sedang kesulitan memproses soal ini. Coba kirim ulang sebentar ya.",
                  },
                  replyOptions,
                );
              } finally {
                if (keepAlive) clearInterval(keepAlive);
              }
              continue;
            }
            case "rp":
              await sock.sendMessage(chatId, { text: "Kirim .rp di chat pribadi Aiko untuk mulai cerita." }, replyOptions);
              continue;
            case "upd":
              await sock.sendMessage(chatId, { text: updateHistory() }, replyOptions);
              continue;
            case "allcom":
            case "allcmd": {
              await sock.sendMessage(chatId, { text: aikoAllCommands(db) }, replyOptions);
              continue;
            }
            case "aiko":
            case "menu":
            case "help": {
              const groupId = isGroup ? chatId : undefined;
              if (args.length) {
                const text = aikoMenuTopic(db, args.join(" "), groupId);
                await sock.sendMessage(chatId, { text }, replyOptions);
                continue;
              }
              const delay = calculateDelayMs(m.messageTimestamp, messageReceivedAt);
              const caption = aikoMenu(db, groupId, delay);
              try {
                const cover = resolve(__dirname, "../../assets/aiko-menu.jpg");
                await sock.sendMessage(chatId, { image: { url: cover }, caption }, replyOptions);
              } catch (err) {
                console.warn("[Router] Menu cover unavailable, sending text:", err);
                await sock.sendMessage(chatId, { text: caption }, replyOptions);
              }
              continue;
            }

            // --- PING / SPEED COMMAND ---
            case "ping":
            case "speed":
            case "delay": {
              const delay = calculateDelayMs(m.messageTimestamp, messageReceivedAt);
              await sock.sendMessage(
                chatId,
                {
                  text: `🏓 *Pong!*\n⚡ Kecepatan respon: *${delay} ms* 🌸\n⏳ Runtime: *${formatRuntime()}*\n📶 Status: Sangat Baik & Siap Melayani~`,
                },
                replyOptions,
              );
              continue;
            }

            case "runtime":
            case "uptime": {
              const runtime = formatRuntime();
              await sock.sendMessage(
                chatId,
                {
                  text: `⏳ *Runtime Aiko*\n\nAiko sudah aktif dan berjalan selama *${runtime}* tanpa henti ✨`,
                },
                replyOptions,
              );
              continue;
            }

            // --- ABOUT AIKO COMMAND ---
            case "about":
            case "tentang":
            case "info": {
              await sock.sendMessage(chatId, {
                text: aikoAbout(undefined, db),
              }, replyOptions);
              continue;
            }

            default:
              // Unknown command - pass through or let AI answer if in DM
              if (!isGroup) {
                // In DM, continue to AI
                break;
              }
              continue;
          }
        }

        // --- AI CONVERSATION ROUTING ---
        let shouldTriggerAI = false;

        if (!isGroup) {
          // In DM: Always trigger AI
          shouldTriggerAI = globalFeatures.aiChat && globalFeatures.privateChat;
        } else {
          const aiEnabledInGroup = groupSettings
            ? groupSettings.aiChatEnabled
            : true;

          if (
            globalFeatures.aiChat &&
            aiEnabledInGroup &&
            addressedToBot
          ) {
            shouldTriggerAI = true;
          }
        }

        const activeStudyScopeKey = studyModeKey(chatId, verifiedSender, isGroup);
        const studyVisualMedia =
          visualMedia && visualKind !== "sticker" ? visualMedia : undefined;
        if (
          shouldTriggerAI &&
          isStudyModeActive(db, activeStudyScopeKey) &&
          (messageText.length > 0 || studyVisualMedia)
        ) {
          let studyQuotaDecision: ReturnType<typeof consumeGroupFeatureQuota> | null = null;
          let keepAlive: NodeJS.Timeout | undefined;
          try {
            let visual: VisualInput | undefined;
            if (studyVisualMedia) {
              if (
                !globalFeatures.mediaUnderstanding ||
                (isGroup && !db.getSetting("media-replies:" + chatId, true))
              ) {
                await sock.sendMessage(
                  chatId,
                  { text: "Fitur baca foto sedang dimatikan. Ketik isi soalnya dulu ya biar aku kerjakan di Mode Tugas." },
                  replyOptions,
                );
                continue;
              }
              if (!visionConfigured()) {
                await sock.sendMessage(
                  chatId,
                  { text: "Fitur baca foto soal belum diaktifkan di server. Ketik isi soalnya dulu ya." },
                  replyOptions,
                );
                continue;
              }
              visual = await loadVisual(studyVisualMedia, visualKind);
            }

            const qDecision = await consumeGroupQuotaOrDeny("ai");
            if (qDecision === false) continue;
            studyQuotaDecision = qDecision;

            await sock.sendPresenceUpdate?.("composing", chatId)?.catch(() => {});
            keepAlive = setInterval(() => {
              sock.sendPresenceUpdate?.("composing", chatId)?.catch(() => {});
            }, 10_000);

            const result = await solveStudy(db, {
              scopeKey: activeStudyScopeKey,
              question: messageText,
              senderName,
              userId: verifiedSender,
              groupId: isGroup ? chatId : undefined,
              visual,
            });
            if (result.busy && studyQuotaDecision) {
              refundGroupFeatureQuota(db, studyQuotaDecision, {
                groupId: chatId,
                userId: verifiedSender,
                kind: "ai",
              });
            }
            for (let i = 0; i < result.chunks.length; i++) {
              await sock.sendMessage(
                chatId,
                { text: result.chunks[i] },
                i === 0 ? replyOptions : undefined,
              );
            }
            await sock.sendPresenceUpdate?.("available", chatId)?.catch(() => {});
            if (broadcastWs) {
              broadcastWs("token_usage", { totalUsed: db.getTotalTokensUsed() });
            }
          } catch (studyErr) {
            if (studyQuotaDecision) {
              refundGroupFeatureQuota(db, studyQuotaDecision, {
                groupId: chatId,
                userId: verifiedSender,
                kind: "ai",
              });
            }
            console.error("[Router] Study mode error:", studyErr);
            await sock.sendMessage(
              chatId,
              {
                text:
                  studyErr instanceof Error &&
                  /DEEPSEEK_API_KEY|Pertanyaan terlalu panjang|Fitur baca foto|Jawaban mode tugas|belum berhasil membaca|Kirim pertanyaan/.test(
                    studyErr.message,
                  )
                    ? studyErr.message
                    : "Mode Tugas sedang kesulitan memproses soal ini. Coba kirim ulang sebentar ya.",
              },
              replyOptions,
            );
          } finally {
            if (keepAlive) clearInterval(keepAlive);
          }
          continue;
        }

        if (shouldTriggerAI && messageText && !visualMedia) {
          // Sena dramatic glitch easter egg (1-day cooldown per chat; falls through to normal sister lore when on cooldown)
          if (detectSenaEasterEggTrigger(messageText)) {
            const fired = await runSenaEasterEggSequence(sock, db, chatId, replyOptions);
            if (fired) {
              continue;
            }
          }

          const naturalReminder = parseNaturalReminder(messageText, new Date());
          if (naturalReminder) {
            const remId = db.createReminder(
              verifiedSender,
              chatId,
              naturalReminder.message,
              naturalReminder.dueTime,
              naturalReminder.dueDateStr,
            );
            await sock.sendMessage(
              chatId,
              {
                text: `Siap! Nanti pada *${naturalReminder.dueDateStr}*, Aiko ingatkan: "${naturalReminder.message}" ya ⏰🌸`,
              },
              replyOptions,
            );
            continue;
          }

          const memIntent = detectMemoryIntent(messageText);
          if (memIntent.isSave && memIntent.fact) {
            saveUserMemory(db, memoryUserKey, memIntent.fact, memIntent.category);
            await sock.sendMessage(
              chatId,
              {
                text: `Udah aku simpan di memoriku ya: "${memIntent.fact}"! Aku bakal ingat terus~ 🧠🌸`,
              },
              replyOptions,
            );
            continue;
          }

          const curhatIntent = detectCurhatOrMoodIntent(messageText);
          if (curhatIntent.isCurhat) {
            db.addUserMood(
              verifiedSender,
              curhatIntent.moodLabel,
              curhatIntent.moodScore,
              curhatIntent.note,
            );
          }

          // Wishlist completion detection
          const pendingWishlist = db.getWishlist(lifeUserId, "pending");
          const completedWish = detectWishlistCompleteIntent(messageText, pendingWishlist);
          if (completedWish) {
            db.completeWishlist(lifeUserId, completedWish.id);
            await sock.sendMessage(
              chatId,
              {
                text: "Yeay! Item di wishlist kamu: *" + completedWish.title + "* udah otomatis aku centang selesai yaa 🎉🌸 Seneng banget dengernya~",
              },
              replyOptions,
            );
            continue;
          }

          // Homework completion detection
          const pendingHw = db.getHomeworkList(lifeUserId, "pending");
          const completedHw = detectHomeworkCompletionIntent(messageText, pendingHw);
          if (completedHw) {
            db.completeHomework(lifeUserId, completedHw.id);
            await sock.sendMessage(
              chatId,
              {
                text: "Keren banget! Tugas *[" + completedHw.subject + "] " + completedHw.title + "* udah otomatis aku tandai selesai yaa 👏✨ Selamat istirahat~",
              },
              replyOptions,
            );
            continue;
          }

          // Expense table image request ("bikinin tabel pengeluaran minggu ini / bulan ini", "buatkan gambar pengeluaran...")
          const reportIntent = detectExpenseReportIntent(messageText);
          if (reportIntent) {
            const sentTexts: string[] = [];
            try {
              for (const period of reportIntent.periods) {
                const report = buildExpenseReport(
                  db,
                  lifeUserId,
                  period,
                  new Date(),
                  reportIntent.customRange,
                );
                if (report.count === 0) {
                  const emptyText = `Belum ada pengeluaran yang tercatat di ${report.title.toLowerCase().replace("pengeluaran ", "")} sayang, jadi belum ada tabel yang bisa aku bikin 🥺`;
                  sentTexts.push(emptyText);
                  await sock.sendMessage(chatId, { text: emptyText }, replyOptions);
                  continue;
                }
                const images = await renderExpenseReportImages(report);
                for (let i = 0; i < images.length; i++) {
                  const caption =
                    i === 0
                      ? formatReportCaption(report, images.length)
                      : `Lanjutan ${report.title.toLowerCase()} (${i + 1}/${images.length})`;
                  if (i === 0) sentTexts.push(caption);
                  await sock.sendMessage(
                    chatId,
                    { image: images[i], caption },
                    replyOptions,
                  );
                }
              }
            } catch (err) {
              console.error("[Finance] Failed to build expense report:", err);
              const failText = "Maaf sayang, tabelnya gagal aku bikin barusan 🥺 Coba minta lagi sebentar ya";
              sentTexts.push(failText);
              await sock.sendMessage(chatId, { text: failText }, replyOptions);
            }
            db.saveConversation(
              chatId,
              senderName ? `${senderName}: ${messageText}` : messageText,
              sentTexts.join("\n\n"),
            );
            continue;
          }

          // Expense / Budget detection
          const expenseIntent = detectExpenseIntent(messageText);
          if (expenseIntent) {
            const broadcastFinance = (st: any) => {
              if (broadcastWs) {
                broadcastWs("finance_update", {
                  budget: db.getUserBudget(lifeUserId),
                  status: st,
                  expenses: db.getRecentExpenses(lifeUserId, 30),
                  incomes: db.getRecentIncomes(lifeUserId, 30),
                });
              }
            };

            if (expenseIntent.type === "move_expense_date" && expenseIntent.date) {
              const recent = db.getRecentExpenses(lifeUserId, 20);
              const queries =
                expenseIntent.targetQueries && expenseIntent.targetQueries.length > 0
                  ? expenseIntent.targetQueries
                  : expenseIntent.targetQuery
                    ? [expenseIntent.targetQuery]
                    : [];

              const matchedItems: Array<{ id: number; description: string; amount: number }> = [];
              const matchedIds = new Set<number>();

              for (const q of queries) {
                const qWords = q
                  .toLowerCase()
                  .split(/\s+/)
                  .filter((w) => w.length >= 2);
                if (qWords.length === 0) continue;
                const found = recent.find(
                  (e) =>
                    !matchedIds.has(e.id) &&
                    qWords.some((w) => e.description.toLowerCase().includes(w)),
                );
                if (found) {
                  matchedIds.add(found.id);
                  matchedItems.push({
                    id: found.id,
                    description: found.description,
                    amount: found.amount,
                  });
                }
              }

              if (matchedItems.length > 0) {
                for (const item of matchedItems) {
                  db.updateExpense(lifeUserId, item.id, {
                    date: expenseIntent.date,
                  });
                }
                const status = calculateDailyBudgetStatus(db, lifeUserId);
                broadcastFinance(status);
                const replyText = status
                  ? formatNaturalDateCorrectionReply(
                      status,
                      matchedItems,
                      expenseIntent.date,
                    )
                  : `Siap sayang! Catatan pengeluaran ${matchedItems.map((i) => `*${i.description}*`).join(" dan ")} udah aku pindahin ke tanggal *${expenseIntent.date}* yaa 🗓️✨`;
                db.saveConversation(
                  chatId,
                  senderName ? `${senderName}: ${messageText}` : messageText,
                  replyText,
                );
                await sock.sendMessage(
                  chatId,
                  { text: replyText },
                  replyOptions,
                );
                continue;
              }
            }

            if (expenseIntent.type === "correct_expense" && expenseIntent.amount) {
              const recent = db.getRecentExpenses(lifeUserId, 15);
              if (!recent.length) {
                await sock.sendMessage(
                  chatId,
                  {
                    text: "Belum ada catatan pengeluaran yang bisa dikoreksi nih sayang 🥺 Mau catat pengeluaran baru?",
                  },
                  replyOptions,
                );
                continue;
              }

              let target = recent[0];
              if (expenseIntent.targetQuery) {
                const qWords = expenseIntent.targetQuery
                  .toLowerCase()
                  .split(/\s+/)
                  .filter((w) => w.length >= 2);
                const found = recent.find((e) =>
                  qWords.some((w) => e.description.toLowerCase().includes(w)),
                );
                if (found) {
                  target = found;
                }
              }

              const oldAmount = target.amount;
              const newAmount = expenseIntent.amount;
              const cleanDesc = target.description
                .replace(/(?:rp\.?\s*)?\b\d+(?:[.,]\d+)?\s*(?:jt|juta|rb|ribu|k|r)\b/gi, "")
                .replace(/(?:rp\.?\s*)?\b\d{1,3}(?:\.\d{3})+\b/gi, "")
                .replace(/(?:rp\.?\s*)?\b\d+\b/gi, "")
                .replace(/^[-•*#\d.]+\s*/, "")
                .replace(/\s+/g, " ")
                .trim();
              const finalDesc = cleanDesc.length >= 2 ? cleanDesc : target.description;

              db.updateExpense(lifeUserId, target.id, {
                amount: newAmount,
                description: finalDesc,
              });

              const status = calculateDailyBudgetStatus(db, lifeUserId);
              broadcastFinance(status);
              const replyText = status
                ? formatNaturalCorrectionReply(
                    status,
                    finalDesc,
                    oldAmount,
                    newAmount,
                  )
                : `Siap sayang, pengeluaran *[${finalDesc}]* udah aku koreksi jadi *Rp${newAmount.toLocaleString("id-ID")}* yaa ✏️✨`;
              db.saveConversation(
                chatId,
                senderName ? `${senderName}: ${messageText}` : messageText,
                replyText,
              );
              await sock.sendMessage(
                chatId,
                { text: replyText },
                replyOptions,
              );
              continue;
            }

            if (expenseIntent.type === "convert_expense_to_income") {
              const recent = db.getRecentExpenses(lifeUserId, 15);
              const target =
                recent.find((e) => /uang\s*masuk/i.test(e.description)) || recent[0];
              if (!target) {
                await sock.sendMessage(
                  chatId,
                  {
                    text: "Belum ada catatan pengeluaran terakhir yang bisa diubah jadi uang masuk nih sayang 🥺",
                  },
                  replyOptions,
                );
                continue;
              }
              const amt = expenseIntent.amount || target.amount;
              db.deleteExpense(lifeUserId, target.id);
              db.addIncome(lifeUserId, amt, "Uang Masuk", target.date || msgDateStr);
              const status = calculateDailyBudgetStatus(db, lifeUserId);
              broadcastFinance(status);
              const replyText =
                `Yaampun maaf banget yaa sayang! 🥺 Tadi sempat salah catat jadi pengeluaran.\n\n` +
                `Sekarang catatan pengeluaran *Rp${amt.toLocaleString("id-ID")}* udah aku hapus dan resmi dicatat sebagai *Uang Masuk* yaa! ✨\n` +
                (status
                  ? `Sisa uang kamu sekarang bertambah jadi *${formatRp(status.remainingWeeklyBudget)}* 💕`
                  : "");
              db.saveConversation(
                chatId,
                senderName ? `${senderName}: ${messageText}` : messageText,
                replyText,
              );
              await sock.sendMessage(
                chatId,
                { text: replyText },
                replyOptions,
              );
              continue;
            }

            if (expenseIntent.type === "adjust_balance" && expenseIntent.amount) {
              const status = adjustRemainingBalance(db, lifeUserId, expenseIntent.amount);
              broadcastFinance(status);
              const replyText = formatNaturalBalanceUpdate(status, expenseIntent.amount);
              db.saveConversation(
                chatId,
                senderName ? `${senderName}: ${messageText}` : messageText,
                replyText,
              );
              await sock.sendMessage(
                chatId,
                { text: replyText },
                replyOptions,
              );
              continue;
            }
            if (expenseIntent.type === "set_budget" && expenseIntent.amount) {
              const { weekStartDate } = getWeekBoundaries(new Date(), expenseIntent.allowanceDay ?? 0);
              db.setUserWeeklyBudget(
                lifeUserId,
                expenseIntent.amount,
                weekStartDate,
                expenseIntent.allowanceDay,
              );
              const status = calculateDailyBudgetStatus(db, lifeUserId);
              broadcastFinance(status);
              const replyText = status
                ? formatNaturalSetBudgetReply(status, expenseIntent.amount, expenseIntent.allowanceDay)
                : `Siap sayang! Uang saku mingguanmu udah aku atur sebesar *Rp${expenseIntent.amount.toLocaleString("id-ID")}* yaa 💰✨`;
              db.saveConversation(
                chatId,
                senderName ? `${senderName}: ${messageText}` : messageText,
                replyText,
              );
              await sock.sendMessage(
                chatId,
                { text: replyText },
                replyOptions,
              );
              continue;
            }
            if (expenseIntent.type === "set_allowance_day" && expenseIntent.allowanceDay !== undefined) {
              db.setUserAllowanceDay(lifeUserId, expenseIntent.allowanceDay);
              const status = calculateDailyBudgetStatus(db, lifeUserId);
              broadcastFinance(status);
              const replyText = status
                ? formatNaturalAllowanceDayReply(status, expenseIntent.allowanceDay)
                : `Oke sayang, jadwal uang saku kamu udah aku atur setiap hari *${DAY_NAMES_ID[expenseIntent.allowanceDay]}* yaa 🗓️✨`;
              db.saveConversation(
                chatId,
                senderName ? `${senderName}: ${messageText}` : messageText,
                replyText,
              );
              await sock.sendMessage(
                chatId,
                { text: replyText },
                replyOptions,
              );
              continue;
            }
            if (expenseIntent.type === "log_income" && expenseIntent.amount) {
              db.addIncome(
                lifeUserId,
                expenseIntent.amount,
                expenseIntent.description || "Uang Saku / Pemasukan",
              );
              const status = calculateDailyBudgetStatus(db, lifeUserId);
              broadcastFinance(status);
              const replyText = status
                ? formatNaturalIncomeReply(status, expenseIntent.amount)
                : `Alhamdulillah! Pemasukan sebesar *Rp${expenseIntent.amount.toLocaleString("id-ID")}* udah aku catat yaa sayang 💵✨`;
              db.saveConversation(
                chatId,
                senderName ? `${senderName}: ${messageText}` : messageText,
                replyText,
              );
              await sock.sendMessage(
                chatId,
                { text: replyText },
                replyOptions,
              );
              continue;
            }
            if (expenseIntent.type === "log_expense" && expenseIntent.amount) {
              // If this message was an edit of a previously processed message, update the matching recent expense
              if (m._editedTargetId) {
                const recent = db.getRecentExpenses(lifeUserId, 15);
                const descLower = (expenseIntent.description || "").toLowerCase();
                const qWords = descLower.split(/\s+/).filter((w) => w.length >= 2);
                const matched =
                  recent.find((e) =>
                    qWords.some((w) => e.description.toLowerCase().includes(w)),
                  ) || recent[0];
                if (matched) {
                  const oldAmount = matched.amount;
                  const finalDesc = expenseIntent.description || matched.description;
                  db.updateExpense(lifeUserId, matched.id, {
                    amount: expenseIntent.amount,
                    description: finalDesc,
                  });
                  const status = calculateDailyBudgetStatus(db, lifeUserId);
                  broadcastFinance(status);
                  const replyText = status
                    ? formatNaturalCorrectionReply(
                        status,
                        finalDesc,
                        oldAmount,
                        expenseIntent.amount,
                      )
                    : `Siap sayang, pengeluaran *[${finalDesc}]* udah aku perbarui jadi *Rp${expenseIntent.amount.toLocaleString("id-ID")}* yaa ✏️✨`;
                  db.saveConversation(
                    chatId,
                    senderName ? `${senderName}: ${messageText}` : messageText,
                    replyText,
                  );
                  await sock.sendMessage(
                    chatId,
                    { text: replyText },
                    replyOptions,
                  );
                  continue;
                }
              }

              const currentItems: ParsedExpenseItem[] =
                expenseIntent.items && expenseIntent.items.length > 1
                  ? expenseIntent.items
                  : [
                      {
                        amount: expenseIntent.amount,
                        description: expenseIntent.description || "Pengeluaran",
                        category: expenseIntent.category || "jajan",
                        date: expenseIntent.date,
                      },
                    ];

              for (const item of currentItems) {
                db.addExpense(
                  lifeUserId,
                  item.amount,
                  item.description || "Pengeluaran",
                  item.category || "jajan",
                  item.date || expenseIntent.date || msgDateStr,
                );
              }

              const expIndices = expenseIndicesByChat.get(chatId) || [];
              if (expIndices.length > 1) {
                const acc = batchExpensesByChat.get(chatId) || {
                  totalAmount: 0,
                  items: [],
                };
                acc.totalAmount += expenseIntent.amount;
                acc.items.push(...currentItems);
                batchExpensesByChat.set(chatId, acc);

                const lastExpIdx = expIndices[expIndices.length - 1];
                if (msgIdx !== lastExpIdx) {
                  continue;
                }

                const status = calculateDailyBudgetStatus(db, lifeUserId);
                broadcastFinance(status);
                const replyText = status
                  ? formatNaturalExpenseReply(
                      status,
                      acc.totalAmount,
                      undefined,
                      acc.items,
                    )
                  : `Udah aku catat yaa sayang~ Total pengeluaran *Rp${acc.totalAmount.toLocaleString("id-ID")}* udah tersimpan 💕`;
                db.saveConversation(
                  chatId,
                  senderName ? `${senderName}: ${messageText}` : messageText,
                  replyText,
                );
                await sock.sendMessage(
                  chatId,
                  { text: replyText },
                  replyOptions,
                );
                continue;
              }

              const status = calculateDailyBudgetStatus(db, lifeUserId);
              broadcastFinance(status);
              const replyText = status
                ? formatNaturalExpenseReply(
                    status,
                    expenseIntent.amount,
                    expenseIntent.description,
                    expenseIntent.items,
                  )
                : `Udah aku catat yaa sayang~ Pengeluaran *Rp${expenseIntent.amount.toLocaleString("id-ID")}* udah tersimpan 💕`;
              db.saveConversation(
                chatId,
                senderName ? `${senderName}: ${messageText}` : messageText,
                replyText,
              );
              await sock.sendMessage(
                chatId,
                { text: replyText },
                replyOptions,
              );
              continue;
            }
            if (expenseIntent.type === "check_budget") {
              const status = calculateDailyBudgetStatus(
                db,
                lifeUserId,
                new Date(),
                expenseIntent.amount,
              );
              if (status) {
                const replyText = formatNaturalBudgetCheck(status, expenseIntent.amount);
                db.saveConversation(
                  chatId,
                  senderName ? `${senderName}: ${messageText}` : messageText,
                  replyText,
                );
                await sock.sendMessage(
                  chatId,
                  { text: replyText },
                  replyOptions,
                );
                continue;
              } else {
                const replyText =
                  "Kamu belum ngasih tahu uang saku atau saldo awalmu nih sayang~ 🥺💰\n\nCoba kasih tahu aku dulu yaa, misal: *\"uang sakuku 650rb\"* atau *\"dikirimin uang 650rb\"*, nanti langsung aku catat dan hitungkan jatah belanja harianmu yaa! 💕";
                db.saveConversation(
                  chatId,
                  senderName ? `${senderName}: ${messageText}` : messageText,
                  replyText,
                );
                await sock.sendMessage(
                  chatId,
                  { text: replyText },
                  replyOptions,
                );
                continue;
              }
            }
          }

          // Wishlist add detection
          const wishAdd = detectWishlistAddIntent(messageText);
          if (wishAdd) {
            const wid = db.addWishlist(lifeUserId, wishAdd.title, wishAdd.category);
            await sock.sendMessage(
              chatId,
              {
                text: `Catatan keinginan baru udah aku simpan yaa sayang: *${wishAdd.title}* ✨ Semoga segera kesampaian! Nanti kalau udah kesampaian tinggal bilang aja ke aku, biar otomatis aku centang 💕`,
              },
              replyOptions,
            );
            continue;
          }

          // Homework add detection
          const hwAdd = detectHomeworkIntent(messageText);
          if (hwAdd) {
            const hid = db.addHomework(
              lifeUserId,
              hwAdd.title,
              hwAdd.subject,
              null,
              hwAdd.deadlineStr,
            );
            await sock.sendMessage(
              chatId,
              {
                text: `Siap sayang! PR *[${hwAdd.subject}] ${hwAdd.title}* udah aku catat di daftar tugas kamu yaa 📝${hwAdd.deadlineStr ? ` Deadline: *${hwAdd.deadlineStr}*` : ""} Semangat ngerjainnya nanti 💕`,
              },
              replyOptions,
            );
            continue;
          }
        }

        if (shouldTriggerAI && (messageText.length > 0 || visualMedia)) {
          // If reading multiple incoming or offline normal chat messages in a batch, combine earlier ones
          // and respond once on the final message so Aiko replies naturally without spamming.
          let combinedOfflineChatText: string | undefined;
          if (!visualMedia && messageText) {
            const chatIndices = chatIndicesByChat.get(chatId) || [];
            if (chatIndices.length > 1) {
              const list = pendingChatTextsByChat.get(chatId) || [];
              list.push(messageText);
              pendingChatTextsByChat.set(chatId, list);
              if (msgIdx !== chatIndices[chatIndices.length - 1]) {
                continue;
              }
              combinedOfflineChatText = list.join("\n");
            }
          }
          let aiQuotaDecision: ReturnType<typeof consumeGroupFeatureQuota> | null = null;
          try {
            let visual: VisualInput | undefined;
            if (
              visualMedia &&
              globalFeatures.mediaUnderstanding &&
              (!isGroup || db.getSetting("media-replies:" + chatId, true))
            ) {
              if (!visionConfigured()) {
                await sock.sendMessage(
                  chatId,
                  {
                    text: "aku udah terima medianya, tapi belum bisa lihat isinya. fitur lihat gambar belum diaktifkan.",
                  },
                  replyOptions,
                );
                continue;
              }
              visual = await loadVisual(visualMedia, visualKind);
            } else if (visualMedia && !messageText) continue;

            // Enforce daily group AI chat quota (Owner unlimited, Admin 5x/day, Member 1x/day + 7-day MOTW 5x bonus)
            const qDecision = await consumeGroupQuotaOrDeny("ai");
            if (qDecision === false) continue;
            aiQuotaDecision = qDecision;

            // Show typing presence
            await sock.sendPresenceUpdate("composing", chatId).catch(() => {});

            const defaultMediaPrompt =
              visualKind === "sticker"
                ? "[Pengguna mengirim stiker reaksi/meme. Berikan respon reaksi santai alami, boleh pakai emoji atau kaomoji imut seperti >_< / >///< / 😭 / wkwk. DILARANG mendeskripsikan gambar/aksesoris stiker!]"
                : visualKind === "image"
                  ? "[Mengirim foto]"
                  : visualKind === "video"
                    ? "[Mengirim video]"
                    : "[Mengirim media]";
            const promptText =
              combinedOfflineChatText ||
              messageText ||
              (visualMedia && !visual
                ? "[Lampiran media tidak dianalisis karena fitur pemahaman media dimatikan. Jangan mengaku melihat isinya.]"
                : defaultMediaPrompt);

            const aiResponse = await respond(
              promptText,
              senderName,
              db,
              chatId,
              isGroup ? chatId : undefined,
              verifiedSender,
              visual,
            );

            let bubbles = splitIntoChatBubbles(
              aiResponse.reply,
              aiResponse.replies,
            );

            // Balance multi-bubble frequency (~25-33% max) so Aiko does not spam 2 bubbles back-to-back
            const remainingMultiCooldown = multiBubbleCooldown.get(chatId) ?? 0;
            if (bubbles.length > 1) {
              const combinedLen = bubbles.reduce((sum, b) => sum + b.length, 0);
              if (remainingMultiCooldown > 0 && combinedLen <= 240) {
                bubbles = [mergeChatBubbles(bubbles)];
                multiBubbleCooldown.set(chatId, Math.max(0, remainingMultiCooldown - 1));
              } else {
                multiBubbleCooldown.set(chatId, 2);
              }
            } else if (remainingMultiCooldown > 0) {
              multiBubbleCooldown.set(chatId, remainingMultiCooldown - 1);
            }

            const activityDelay = getActivityTypingDelay(db);
            if (activityDelay > 0) {
              await sock.sendPresenceUpdate("composing", chatId).catch(() => {});
              await new Promise((resolve) => setTimeout(resolve, activityDelay));
            }

            for (let i = 0; i < bubbles.length; i++) {
              const bubble = bubbles[i];
              const delay = calculateTypingDelay(bubble);
              if (delay > 0) {
                await sock.sendPresenceUpdate("composing", chatId).catch(() => {});
                await new Promise((resolve) => setTimeout(resolve, delay));
              }
              await sock.sendMessage(
                chatId,
                { text: bubble },
                i === 0 ? replyOptions : undefined,
              );
            }

            await sock.sendPresenceUpdate("available", chatId).catch(() => {});

            // If owner said goodnight and told Aiko to sleep together, Aiko now sleeps until 06:00 WIB
            if (!isGroup && isOwner(verifiedSender) && detectSleepTogetherIntent(messageText)) {
              putAikoToSleep(db, Date.now());
            }

            // Broadcast updated mood state to dashboard
            if (broadcastWs) {
              broadcastWs("mood_update", db.getMoodState());
              broadcastWs("token_usage", {
                totalUsed: db.getTotalTokensUsed(),
              });
            }
          } catch (aiErr) {
            if (aiQuotaDecision) {
              refundGroupFeatureQuota(db, aiQuotaDecision, {
                groupId: chatId,
                userId: verifiedSender,
                kind: "ai",
              });
            }
            console.error("[Router] AI processing error:", aiErr);
            await sock.sendMessage(
              chatId,
              {
                text:
                  aiErr instanceof Error &&
                  /anggaran|dinonaktifkan|DEEPSEEK_API_KEY|Balasan AI belum lengkap|Media maksimal|Video belum bisa|Medianya belum bisa/.test(
                    aiErr.message,
                  )
                    ? aiErr.message
                    : "koneksiku lagi bermasalah, coba lagi sebentar ya",
              },
              replyOptions,
            );
          }
        }
      } catch (error) {
        console.error(
          "[Router] Message failed:",
          error instanceof Error ? error.message : error,
        );
      }
    }
  };

  sock.ev.on("messages.upsert", async ({ messages, type }) => {
    // Register the whole batch before awaiting AI/downloads or handling a quoted album.
    for (const message of messages) albums.remember(message);
    if (type !== "notify" && type !== "append") return;

    // When Aiko turns on after being offline, Baileys' offlineNodeProcessor emits
    // one 'append' upsert per queued message. Coalesce them into a single batch.
    if (type === "append" && !isTestEnvironment() && messages.length === 1) {
      pendingAppendMessages.push(...messages);
      if (appendTimer) clearTimeout(appendTimer);
      appendTimer = setTimeout(() => {
        appendTimer = null;
        const batch = pendingAppendMessages.splice(0, pendingAppendMessages.length);
        if (batch.length > 0) {
          void processUpsertBatch(batch, "append");
        }
      }, 600);
      return;
    }

    await processUpsertBatch(messages, type);
  });

  console.log("\x1b[35m[Router]\x1b[0m Message router initialized successfully.");
}
