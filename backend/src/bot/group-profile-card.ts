import sharp from "sharp";
import type { WASocket } from "@whiskeysockets/baileys";
import type { MemberProfileSnapshot } from "./group-activity";
import {
  escapeXml,
  pixelBottomClouds,
  pixelCardFrame,
  pixelFloatingPetal,
  pixelSakuraBlossom,
  pixelSidebarCastle,
  pixelSkyCloud,
  pixelSparkle,
  pixelSteppedRectPath,
  pixelTopHeaderPath,
  sakuraBranchBottomRight,
  sakuraBranchTopLeft,
  truncateText,
} from "./sakura-pixel-art";

const CARD_W = 1040;
const CARD_H = 620;
const AVATAR_SIZE = 128;
const MAX_AVATAR_BYTES = 5 * 1024 * 1024;
const AVATAR_TIMEOUT_MS = 6_000;

function pad2(n: number): string {
  return String(Math.max(0, Math.floor(n))).padStart(2, "0");
}

function extractInitials(name: string): string {
  const parts = name
    .replace(/[^a-zA-Z0-9\s]/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return "M";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

function isAllowedAvatarUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    const host = parsed.hostname.toLowerCase();
    // Guard against SSRF to localhost or private RFC1918 ranges
    if (
      host === "localhost" ||
      host.endsWith(".local") ||
      /^127\./.test(host) ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
      /^169\.254\./.test(host) ||
      host === "::1"
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function describeAvatarError(err: unknown): string {
  if (!err) return "empty";
  if (typeof err === "object") {
    const anyErr = err as { output?: { statusCode?: number }; data?: number; message?: string };
    const status = anyErr.output?.statusCode ?? anyErr.data;
    const msg = anyErr.message || "";
    if (status && msg) return `${status} ${msg}`;
    if (status) return `status ${status}`;
    if (msg) return msg;
  }
  return String(err);
}

async function downloadAvatarUrl(avatarUrl: string, timeoutMs: number): Promise<Buffer | null> {
  const res = await fetch(avatarUrl, {
    signal: AbortSignal.timeout(timeoutMs),
    redirect: "follow",
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      Accept: "image/*,*/*;q=0.8",
    },
  });
  if (!res.ok) return null;
  const contentLen = Number(res.headers.get("content-length") || 0);
  if (contentLen > MAX_AVATAR_BYTES) return null;
  const arrayBuf = await res.arrayBuffer();
  if (arrayBuf.byteLength === 0 || arrayBuf.byteLength > MAX_AVATAR_BYTES) return null;
  return Buffer.from(arrayBuf);
}

/**
 * Fetches the WhatsApp profile picture for the sender via Baileys with strict timeout
 * and size bounds. Always falls back from high-res "image" to "preview" (even when "image"
 * resolves to undefined without throwing) and prioritizes phone JIDs over @lid JIDs.
 * Returns null when unavailable/private so the Sakura fallback crest renders.
 */
export async function fetchMemberAvatarBuffer(
  sock: WASocket | null | undefined,
  candidateJids: readonly string[],
  timeoutMs = AVATAR_TIMEOUT_MS,
): Promise<Buffer | null> {
  if (!sock || typeof sock.profilePictureUrl !== "function") return null;

  const normalizedJids = Array.from(
    new Set(
      candidateJids
        .map((j) => (j || "").trim().replace(/:.*@/, "@"))
        .filter((j) => j.includes("@")),
    ),
  );
  // Prefer @s.whatsapp.net phone JIDs before @lid JIDs for maximum WhatsApp compatibility
  const uniqueJids = [
    ...normalizedJids.filter((j) => j.endsWith("@s.whatsapp.net")),
    ...normalizedJids.filter((j) => !j.endsWith("@s.whatsapp.net")),
  ];
  if (uniqueJids.length === 0) return null;

  const triedUrls = new Set<string>();
  let lastReason = "no-url";

  for (const jid of uniqueJids) {
    for (const picType of ["image", "preview"] as const) {
      let url: string | undefined;
      try {
        url = await sock.profilePictureUrl(jid, picType, timeoutMs);
      } catch (err) {
        lastReason = describeAvatarError(err);
        continue;
      }

      if (!url) {
        lastReason = `${picType}:empty-url`;
        continue;
      }
      if (!isAllowedAvatarUrl(url) || triedUrls.has(url)) continue;
      triedUrls.add(url);

      try {
        const buf = await downloadAvatarUrl(url, timeoutMs);
        if (buf && buf.length > 0) return buf;
        lastReason = `${picType}:download-empty`;
      } catch (err) {
        lastReason = `${picType}:fetch-${describeAvatarError(err)}`;
      }
    }
  }

  if (process.env.NODE_ENV !== "test" && !process.env.NODE_TEST_CONTEXT) {
    console.info(`[Avatar] Profile picture unavailable for ${uniqueJids[0]} (${lastReason})`);
  }
  return null;
}

async function preparePortraitBuffer(
  avatarBuffer: Buffer | null | undefined,
  displayName: string,
): Promise<Buffer> {
  const maskPath = pixelSteppedRectPath(0, 0, AVATAR_SIZE, AVATAR_SIZE, 4);
  if (avatarBuffer && avatarBuffer.length > 0) {
    try {
      const pixelMask = Buffer.from(
        `<svg width="${AVATAR_SIZE}" height="${AVATAR_SIZE}" xmlns="http://www.w3.org/2000/svg"><path d="${maskPath}" fill="#ffffff"/></svg>`,
      );
      return await sharp(avatarBuffer)
        .rotate()
        .resize(AVATAR_SIZE, AVATAR_SIZE, { fit: "cover", position: "attention" })
        .ensureAlpha()
        .composite([{ input: pixelMask, blend: "dest-in" }])
        .png()
        .toBuffer();
    } catch {
      // Corrupt or unsupported image bytes -> fall through to Sakura crest portrait
    }
  }

  const initials = escapeXml(extractInitials(displayName));
  const fallbackSvg = `
    <svg width="${AVATAR_SIZE}" height="${AVATAR_SIZE}" viewBox="0 0 ${AVATAR_SIZE} ${AVATAR_SIZE}" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <radialGradient id="sakuraCrestBg" cx="50%" cy="35%" r="72%">
          <stop offset="0%" stop-color="#ff99c8"/>
          <stop offset="55%" stop-color="#d64a8a"/>
          <stop offset="100%" stop-color="#7c204e"/>
        </radialGradient>
      </defs>
      <path d="${maskPath}" fill="url(#sakuraCrestBg)"/>
      ${pixelSakuraBlossom(24, 24, 0.55, -12)}
      ${pixelSakuraBlossom(104, 104, 0.52, 22)}
      <circle cx="64" cy="64" r="42" fill="#581739" fill-opacity="0.34" stroke="#ffe4f2" stroke-width="2"/>
      <text x="64" y="80" text-anchor="middle" fill="#ffffff" font-family="Segoe UI, Arial, sans-serif" font-size="44" font-weight="900">${initials}</text>
    </svg>`;
  return sharp(Buffer.from(fallbackSvg)).png().toBuffer();
}

const BRAND_GUILD_NAME = "Lincoln Family S4";
const PATCH_WATERMARK = "Patch Desember 2026";

/**
 * Renders the Sakura Pixel-Art RPG Status Card (1040x620 PNG) for `.me`:
 * - Clean labels without 3-letter RPG abbreviations (`Streak`, `Rekor Streak`, `Poin Mingguan`, etc.)
 * - Trophy & Info panel showing MOTW & MOTM championship counts, warn record, and role.
 * - Zero LLM token usage.
 */
export async function renderRpgProfileCard(
  s: MemberProfileSnapshot,
  avatarBuffer?: Buffer | null,
): Promise<Buffer> {
  const safeName = truncateText(s.displayName || "Member", 15);
  const nameFontSize = safeName.length > 12 ? 28 : safeName.length > 9 ? 33 : 38;
  const safeRank = truncateText(s.rankName || "Rakyat Jelata", 16);
  const safeNextRank = s.nextRankName ? truncateText(s.nextRankName, 14) : null;
  const safeGroup = BRAND_GUILD_NAME;
  const lvLabel = pad2(s.tierIndex + 1);

  // HP Bar = Reputasi (Warn Health)
  const warnMax = Math.max(1, s.warnMax);
  const hpCur = Math.max(0, warnMax - s.warnCount);
  const hpRatio = Math.max(0, Math.min(1, hpCur / warnMax));
  const barTrackW = 266;
  const hpFillW = Math.round(barTrackW * hpRatio);
  const hpStatusText =
    s.warnCount === 0 ? "Bersih" : hpRatio > 0.5 ? "Waspada" : "Bahaya";
  const hpBarColors =
    s.warnCount === 0
      ? ["#16a34a", "#4ade80"]
      : hpRatio > 0.5
        ? ["#d97706", "#facc15"]
        : ["#dc2626", "#f87171"];
  const hpTextLabel = `${hpCur} / ${warnMax} (${hpStatusText})`;

  // MP Bar = Kuota Harian (AI + Media)
  const aiUnlimited = !Number.isFinite(s.aiDailyLimit);
  const mediaUnlimited = !Number.isFinite(s.mediaDailyLimit);
  const aiRem = aiUnlimited ? Infinity : Math.max(0, s.aiDailyLimit - s.aiUsed);
  const mediaRem = mediaUnlimited ? Infinity : Math.max(0, s.mediaDailyLimit - s.mediaUsed);

  let mpRatio = 1;
  let mpTextLabel = "Unlimited";
  if (aiUnlimited && mediaUnlimited) {
    mpRatio = 1;
    mpTextLabel = `Unlimited (${truncateText(s.roleShortLabel, 11)})`;
  } else if (!aiUnlimited && mediaUnlimited) {
    mpRatio = s.aiDailyLimit > 0 ? aiRem / s.aiDailyLimit : 0;
    mpTextLabel = `AI ${aiRem}/${s.aiDailyLimit} · Media Unlim`;
  } else {
    const denom = Math.max(1, s.aiDailyLimit + s.mediaDailyLimit);
    mpRatio = (aiRem + mediaRem) / denom;
    mpTextLabel = `AI ${aiRem}/${s.aiDailyLimit} · Media ${mediaRem}/${s.mediaDailyLimit}`;
  }
  const mpFillW = Math.round(barTrackW * Math.max(0, Math.min(1, mpRatio)));

  // XP Bar = Rank Progress
  const xpRatio = s.nextRankName ? Math.max(0, Math.min(1, s.progressPct / 100)) : 1;
  const xpFillW = Math.round(barTrackW * xpRatio);
  const xpTextLabel = safeNextRank
    ? `${s.progressPct}% → ${safeNextRank}`
    : `MAX RANK · ${s.totalPoints} pt`;

  // Parameters rows (clean plain Indonesian labels — NO cryptic 3-letter prefixes like STR/BST/WKP)
  const aiParamVal = aiUnlimited ? "Unlimited" : `${aiRem} / ${s.aiDailyLimit}`;
  const mediaParamVal = mediaUnlimited ? "Unlimited" : `${mediaRem} / ${s.mediaDailyLimit}`;
  const motwParamVal =
    s.motwBonusRemaining > 0
      ? `${s.motwBonusRemaining}x Aktif`
      : s.isOwner
        ? "Owner"
        : "0x";

  const params: Array<{ label: string; val: string; icon: string }> = [
    {
      label: "Streak",
      val: `${s.activeStreak} Hari`,
      icon: `<path d="M11 2 C15 6 18 9.5 18 14 C18 18.2 14.9 21 11 21 C7.1 21 4 18.2 4 14 C4 11 5.6 8.4 7.4 6.8 C7.3 9 8.5 10.2 9.4 10.4 C8.8 7.5 9.6 4.2 11 2 Z" fill="#f43f5e" stroke="#581739" stroke-width="1.5" stroke-linejoin="round"/><path d="M11 10.5 C13 12.6 14 14.2 14 16 C14 17.8 12.6 19 11 19 C9.4 19 8 17.8 8 16 C8 14.2 9.2 12.5 11 10.5 Z" fill="#fde047"/>`,
    },
    {
      label: "Rekor Streak",
      val: `${s.bestStreak} Hari`,
      icon: `<path d="M5 17 L16 6 L19 5 L18 8 L7 19 Z" fill="#fb7185" stroke="#581739" stroke-width="1.4"/><path d="M17 17 L6 6 L3 5 L4 8 L15 19 Z" fill="#f43f5e" stroke="#581739" stroke-width="1.4"/><circle cx="11" cy="11" r="2.2" fill="#fde047" stroke="#581739" stroke-width="1.1"/>`,
    },
    {
      label: "Poin Mingguan",
      val: `${s.weekPoints} pt${s.weekPos ? ` (#${s.weekPos})` : ""}`,
      icon: `<rect x="3" y="5" width="16" height="15" rx="2.5" fill="#ffe4ef" stroke="#581739" stroke-width="1.6"/><rect x="3" y="5" width="16" height="5" rx="1.5" fill="#ec4899" stroke="#581739" stroke-width="1.5"/><rect x="6.5" y="2.5" width="2.2" height="4.5" rx="1" fill="#581739"/><rect x="13.3" y="2.5" width="2.2" height="4.5" rx="1" fill="#581739"/><rect x="6.5" y="12.5" width="3" height="3" fill="#db2777"/><rect x="11.5" y="12.5" width="3" height="3" fill="#f472b6"/>`,
    },
    {
      label: "Poin Bulanan",
      val: `${s.monthPoints} pt${s.monthPos ? ` (#${s.monthPos})` : ""}`,
      icon: `<rect x="3" y="5" width="16" height="15" rx="2.5" fill="#ffe4ef" stroke="#581739" stroke-width="1.6"/><rect x="3" y="5" width="16" height="5" rx="1.5" fill="#db2777" stroke="#581739" stroke-width="1.5"/><rect x="6.5" y="2.5" width="2.2" height="4.5" rx="1" fill="#581739"/><rect x="13.3" y="2.5" width="2.2" height="4.5" rx="1" fill="#581739"/><path d="M6.5 14 L10 17 L15.5 12" fill="none" stroke="#be185d" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`,
    },
    {
      label: "Total Chat",
      val: `${s.totalMessages}`,
      icon: `<path d="M3 6.5 C3 4.8 4.6 3.5 6.8 3.5 H15.2 C17.4 3.5 19 4.8 19 6.5 V13.5 C19 15.2 17.4 16.5 15.2 16.5 H9.5 L5.2 19.5 V16.5 C3.9 16.2 3 15 3 13.5 Z" fill="#f43f8e" stroke="#581739" stroke-width="1.5" stroke-linejoin="round"/><circle cx="7.5" cy="10" r="1.3" fill="#ffffff"/><circle cx="11" cy="10" r="1.3" fill="#ffffff"/><circle cx="14.5" cy="10" r="1.3" fill="#ffffff"/>`,
    },
    {
      label: "Kuota Chat AI",
      val: aiParamVal,
      icon: `<rect x="4" y="6" width="14" height="12" rx="3" fill="#fda4af" stroke="#581739" stroke-width="1.5"/><line x1="11" y1="2.5" x2="11" y2="6" stroke="#581739" stroke-width="1.8"/><circle cx="11" cy="2.5" r="1.6" fill="#ec4899" stroke="#581739" stroke-width="1.1"/><circle cx="8.2" cy="11.2" r="1.5" fill="#581739"/><circle cx="13.8" cy="11.2" r="1.5" fill="#581739"/><path d="M8.5 14.8 H13.5" stroke="#581739" stroke-width="1.6" stroke-linecap="round"/>`,
    },
    {
      label: "Kuota Media",
      val: mediaParamVal,
      icon: `<circle cx="11" cy="11.5" r="8" fill="#fb7185" stroke="#581739" stroke-width="1.5"/><circle cx="8.2" cy="9.5" r="1.4" fill="#581739"/><circle cx="13.8" cy="9.5" r="1.4" fill="#581739"/><path d="M7.6 13.3 Q11 16.2 14.4 13.3" fill="none" stroke="#581739" stroke-width="1.6" stroke-linecap="round"/>`,
    },
    {
      label: "Bonus MOTW",
      val: motwParamVal,
      icon: `<polygon points="11,2.5 13.7,8.1 19.8,8.9 15.3,13.1 16.4,19.2 11,16.2 5.6,19.2 6.7,13.1 2.2,8.9 8.3,8.1" fill="#f43f8e" stroke="#581739" stroke-width="1.5" stroke-linejoin="round"/>`,
    },
  ];

  const paramSvg = params
    .map((p, idx) => {
      const rowTop = 250 + idx * 36.5;
      const textY = rowTop + 21;
      const sepY = rowTop + 33;
      const pillW = Math.min(136, Math.max(88, p.val.length * 10.2 + 24));
      const pillX = 556 - pillW;
      return `
        <g>
          ${idx < params.length - 1 ? `<line x1="230" y1="${sepY}" x2="556" y2="${sepY}" stroke="#f3c6da" stroke-width="1.1"/>` : ""}
          <g transform="translate(232, ${rowTop + 4})">${p.icon}</g>
          <text x="264" y="${textY}" fill="#4d1433" font-family="Segoe UI, Arial, sans-serif" font-size="16.5" font-weight="700">${escapeXml(p.label)}</text>
          <rect x="${pillX}" y="${rowTop + 4}" width="${pillW}" height="24" rx="12" fill="#fff0f6" stroke="#d991b3" stroke-width="1.4"/>
          <text x="${pillX + pillW / 2}" y="${rowTop + 20.5}" text-anchor="middle" fill="#4d1433" font-family="Segoe UI, Consolas, sans-serif" font-size="14.5" font-weight="800">${escapeXml(p.val)}</text>
        </g>`;
    })
    .join("");

  // Trophy & Info panel rows (replaces old Equipment & Titles)
  const warnBadgeColor =
    s.warnCount === 0 ? "#15803d" : hpRatio > 0.5 ? "#b45309" : "#be123c";
  const warnBadgeBg =
    s.warnCount === 0 ? "#ecfdf5" : hpRatio > 0.5 ? "#fffbeb" : "#fff1f2";
  const warnBadgeBorder =
    s.warnCount === 0 ? "#86efac" : hpRatio > 0.5 ? "#fcd34d" : "#fda4af";
  const roleDisplay = truncateText(`${s.roleShortLabel} · ${safeGroup}`, 34);

  const trophyRows: Array<{
    label: string;
    badge: string;
    badgeColor: string;
    badgeBg: string;
    badgeBorder: string;
    icon: string;
  }> = [
    {
      label: "Trophy MOTW",
      badge: `${s.motwWins}x Juara`,
      badgeColor: s.motwWins > 0 ? "#b45309" : "#7b2250",
      badgeBg: s.motwWins > 0 ? "#fef9c3" : "#fff0f6",
      badgeBorder: s.motwWins > 0 ? "#f59e0b" : "#d991b3",
      icon: `
        <path d="M6 4 H16 V10 C16 13 13.8 15 11 15 C8.2 15 6 13 6 10 Z" fill="#facc15" stroke="#581739" stroke-width="1.5" stroke-linejoin="round"/>
        <path d="M6 6 H3.2 C3.2 9.2 4.3 10.6 6 10.8" fill="none" stroke="#581739" stroke-width="1.5" stroke-linecap="round"/>
        <path d="M16 6 H18.8 C18.8 9.2 17.7 10.6 16 10.8" fill="none" stroke="#581739" stroke-width="1.5" stroke-linecap="round"/>
        <rect x="9.6" y="15" width="2.8" height="3.2" fill="#eab308" stroke="#581739" stroke-width="1.2"/>
        <rect x="6.5" y="18" width="9" height="2.6" rx="1" fill="#f59e0b" stroke="#581739" stroke-width="1.3"/>
      `,
    },
    {
      label: "Trophy MOTM",
      badge: `${s.motmWins}x Juara`,
      badgeColor: s.motmWins > 0 ? "#be185d" : "#7b2250",
      badgeBg: s.motmWins > 0 ? "#fce7f3" : "#fff0f6",
      badgeBorder: s.motmWins > 0 ? "#ec4899" : "#d991b3",
      icon: `
        <path d="M3.5 16.5 L5 7.5 L9 11 L11 5.5 L13 11 L17 7.5 L18.5 16.5 Z" fill="#fb7185" stroke="#581739" stroke-width="1.5" stroke-linejoin="round"/>
        <rect x="4" y="16.5" width="14" height="3" rx="1" fill="#facc15" stroke="#581739" stroke-width="1.3"/>
        <circle cx="11" cy="4.2" r="1.4" fill="#fde047" stroke="#581739" stroke-width="1.1"/>
      `,
    },
    {
      label: "Pelanggaran",
      badge: `${s.warnCount} / ${warnMax} Warn`,
      badgeColor: warnBadgeColor,
      badgeBg: warnBadgeBg,
      badgeBorder: warnBadgeBorder,
      icon: `
        <path d="M11 3 L18.5 6 V11.8 C18.5 16 15.3 18.8 11 20.5 C6.7 18.8 3.5 16 3.5 11.8 V6 Z" fill="${s.warnCount === 0 ? "#4ade80" : "#fb7185"}" stroke="#581739" stroke-width="1.5" stroke-linejoin="round"/>
        ${
          s.warnCount === 0
            ? `<path d="M7.6 11.6 L10 14 L14.8 9" fill="none" stroke="#14532d" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`
            : `<line x1="11" y1="7.8" x2="11" y2="13" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round"/><circle cx="11" cy="15.8" r="1.2" fill="#ffffff"/>`
        }
      `,
    },
    {
      label: "Role",
      badge: roleDisplay,
      badgeColor: "#4d1433",
      badgeBg: "#fff0f6",
      badgeBorder: "#d991b3",
      icon: `
        <polygon points="11,3 18.5,11.5 11,20 3.5,11.5" fill="#f43f8e" stroke="#581739" stroke-width="1.5" stroke-linejoin="round"/>
        <polygon points="11,7.2 14.5,11.5 11,15.8 7.5,11.5" fill="#ffe4f2"/>
      `,
    },
  ];

  const trophySvg = trophyRows
    .map((item, idx) => {
      const rowTop = 408 + idx * 35;
      const textY = rowTop + 21;
      const sepY = rowTop + 32;
      const isRole = idx === 3;
      const pillW = isRole
        ? Math.min(308, Math.max(150, item.badge.length * 7.8 + 26))
        : Math.min(138, Math.max(106, item.badge.length * 9.5 + 24));
      const pillX = 996 - pillW;
      return `
        <g>
          ${idx < trophyRows.length - 1 ? `<line x1="606" y1="${sepY}" x2="996" y2="${sepY}" stroke="#f3c6da" stroke-width="1.1"/>` : ""}
          <g transform="translate(608, ${rowTop + 4})">${item.icon}</g>
          <text x="640" y="${textY}" fill="#4d1433" font-family="Segoe UI, Arial, sans-serif" font-size="16" font-weight="700">${escapeXml(item.label)}</text>
          <rect x="${pillX}" y="${rowTop + 4}" width="${pillW}" height="24" rx="12" fill="${item.badgeBg}" stroke="${item.badgeBorder}" stroke-width="1.4"/>
          <text x="${pillX + pillW / 2}" y="${rowTop + 20}" text-anchor="middle" fill="${item.badgeColor}" font-family="Segoe UI, Arial, sans-serif" font-size="${isRole ? 13.5 : 14}" font-weight="800">${escapeXml(item.badge)}</text>
        </g>`;
    })
    .join("");

  const nextRankTitle = safeNextRank ? `To Next Rank (${safeNextRank})` : "Rank Status";
  const nextRankValue = safeNextRank ? `${s.pointsToNext} pt` : "MAX";
  const resetSubline = s.motwBonusExpiresLabel
    ? `Reset Kuota: 00:00 WIB · MOTW Exp: ${s.motwBonusExpiresLabel}`
    : "Reset Kuota Harian: 00:00 WIB · Poin Rank Permanen";

  const sidebarTabs = [
    {
      label: "Status",
      active: true,
      y: 158,
      icon: `<path d="M9 17 V11 H13 V17 H17 V9.5 L11 4.5 L5 9.5 V17 Z" fill="#ffffff"/>`,
    },
    {
      label: "Kuota",
      active: false,
      y: 214,
      icon: `<rect x="4" y="7" width="14" height="11" rx="2" fill="#ffe4f2" stroke="#581739" stroke-width="1.3"/><path d="M8 7 V5.2 C8 4.4 8.7 4 9.5 4 H12.5 C13.3 4 14 4.4 14 5.2 V7" fill="none" stroke="#ffe4f2" stroke-width="1.5"/>`,
    },
    {
      label: "Klasemen",
      active: false,
      y: 270,
      icon: `<rect x="4" y="11" width="3.5" height="7" fill="#ffe4f2"/><rect x="9.2" y="6" width="3.5" height="12" fill="#ffe4f2"/><rect x="14.5" y="9" width="3.5" height="9" fill="#ffe4f2"/>`,
    },
    {
      label: "Gelar",
      active: false,
      y: 326,
      icon: `<circle cx="11" cy="9" r="4.5" fill="none" stroke="#ffe4f2" stroke-width="2"/><path d="M8.5 13 L7.5 19 L11 17.2 L14.5 19 L13.5 13" fill="none" stroke="#ffe4f2" stroke-width="1.8" stroke-linejoin="round"/>`,
    },
  ];

  const sidebarTabsSvg = sidebarTabs
    .map((tab) => {
      const boxPath = pixelSteppedRectPath(16, tab.y, 166, 44, 3);
      return `
        <g>
          <path d="${pixelSteppedRectPath(18, tab.y + 3, 166, 44, 3)}" fill="#4c1332" opacity="0.45"/>
          <path d="${boxPath}" fill="${tab.active ? "url(#activeNavGrad)" : "url(#idleNavGrad)"}" stroke="${tab.active ? "#ffffff" : "#611c40"}" stroke-width="${tab.active ? 2.6 : 2.2}"/>
          <g transform="translate(30, ${tab.y + 11})">${tab.icon}</g>
          <text x="64" y="${tab.y + 28}" fill="${tab.active ? "#ffffff" : "#ffe6f2"}" font-family="Segoe UI, Arial, sans-serif" font-size="18" font-weight="${tab.active ? 800 : 700}">${tab.label}</text>
          ${tab.active ? `<path d="M161 ${tab.y + 16} L168 ${tab.y + 22} L161 ${tab.y + 28}" fill="none" stroke="#ffffff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>` : ""}
        </g>`;
    })
    .join("");

  const classText = `Class: ${safeRank}`;
  const classFontSize = classText.length > 18 ? 13 : 14;
  const estClassTextW = Math.round(classText.length * (classFontSize * 0.56));
  const classIconW = 14;
  const classGap = 8;
  const classContentW = classIconW + classGap + estClassTextW;
  const classPillW = Math.min(190, Math.max(122, classContentW + 26));
  const classPillX = 448;
  const classContentStartX = classPillX + Math.round((classPillW - classContentW) / 2);
  const avatarFrameX = 212;
  const avatarFrameY = 54;

  const svg = `
  <svg width="${CARD_W}" height="${CARD_H}" viewBox="0 0 ${CARD_W} ${CARD_H}" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="sidebarBg" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#873461"/>
        <stop offset="52%" stop-color="#b85384"/>
        <stop offset="100%" stop-color="#e38db7"/>
      </linearGradient>

      <linearGradient id="sakuraSkyBg" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#ffb8d9"/>
        <stop offset="48%" stop-color="#ffd9eb"/>
        <stop offset="100%" stop-color="#fff0f7"/>
      </linearGradient>

      <linearGradient id="activeNavGrad" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0%" stop-color="#ff65a1"/>
        <stop offset="100%" stop-color="#dc3277"/>
      </linearGradient>

      <linearGradient id="idleNavGrad" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#bd6c94"/>
        <stop offset="100%" stop-color="#9c4e74"/>
      </linearGradient>

      <linearGradient id="panelHeaderGrad" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0%" stop-color="#f569a2"/>
        <stop offset="100%" stop-color="#d93b7e"/>
      </linearGradient>

      <linearGradient id="lvBadgeGrad" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#ff7fb2"/>
        <stop offset="100%" stop-color="#df3e80"/>
      </linearGradient>

      <linearGradient id="hpFill" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0%" stop-color="${hpBarColors[0]}"/>
        <stop offset="100%" stop-color="${hpBarColors[1]}"/>
      </linearGradient>

      <linearGradient id="mpFill" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0%" stop-color="#0284c7"/>
        <stop offset="100%" stop-color="#38bdf8"/>
      </linearGradient>

      <linearGradient id="xpFill" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0%" stop-color="#f59e0b"/>
        <stop offset="45%" stop-color="#f472b6"/>
        <stop offset="100%" stop-color="#db2777"/>
      </linearGradient>

      <clipPath id="sidebarClip">
        <rect x="0" y="0" width="198" height="${CARD_H}"/>
      </clipPath>

      <clipPath id="paramHeaderClip">
        <path d="${pixelTopHeaderPath(214, 206, 360, 40, 4)}"/>
      </clipPath>

      <clipPath id="expHeaderClip">
        <path d="${pixelTopHeaderPath(590, 206, 426, 40, 4)}"/>
      </clipPath>

      <clipPath id="trophyHeaderClip">
        <path d="${pixelTopHeaderPath(590, 362, 426, 40, 4)}"/>
      </clipPath>
    </defs>

    <!-- Main Sakura Sky Backdrop -->
    <rect x="0" y="0" width="${CARD_W}" height="${CARD_H}" fill="url(#sakuraSkyBg)"/>
    ${pixelSkyCloud(795, 16, 0.45)}
    ${pixelSparkle(404, 34, 13, "#ffffff")}
    ${pixelSparkle(566, 26, 8, "#ffffff")}
    ${pixelSparkle(878, 34, 9, "#ffffff")}
    ${pixelSparkle(988, 28, 7, "#ffffff")}
    ${pixelFloatingPetal(598, 76, -24, 0.62)}

    <!-- Left Plum-Sakura Sidebar -->
    <rect x="0" y="0" width="198" height="${CARD_H}" fill="url(#sidebarBg)"/>
    <line x1="198" y1="0" x2="198" y2="${CARD_H}" stroke="#6c2349" stroke-width="2.5"/>

    <g clip-path="url(#sidebarClip)">
      <g transform="translate(-8, -10)">
        ${sakuraBranchTopLeft(0.5)}
      </g>
      ${pixelSidebarCastle(0, CARD_H - 36)}
      ${pixelSparkle(164, 502, 10, "#ffffff")}
      ${pixelSparkle(36, 444, 6, "#ffe4f2")}
      ${pixelSparkle(144, 412, 7, "#ffe4f2")}
    </g>

    <!-- Lincoln Family S4 Guild Crest Lockup -->
    <g>
      <!-- Graceful white sakura emblem (soft plum shadow, no harsh outline clash) -->
      <g transform="translate(38, 100)">
        <g fill="#581739" opacity="0.28" transform="translate(1, 2)">
          <ellipse cx="0" cy="-9" rx="4.2" ry="6.4"/>
          <ellipse cx="0" cy="-9" rx="4.2" ry="6.4" transform="rotate(72)"/>
          <ellipse cx="0" cy="-9" rx="4.2" ry="6.4" transform="rotate(144)"/>
          <ellipse cx="0" cy="-9" rx="4.2" ry="6.4" transform="rotate(216)"/>
          <ellipse cx="0" cy="-9" rx="4.2" ry="6.4" transform="rotate(288)"/>
        </g>
        <g fill="#fff6fb">
          <ellipse cx="0" cy="-9" rx="4" ry="6.2"/>
          <ellipse cx="0" cy="-9" rx="4" ry="6.2" transform="rotate(72)"/>
          <ellipse cx="0" cy="-9" rx="4" ry="6.2" transform="rotate(144)"/>
          <ellipse cx="0" cy="-9" rx="4" ry="6.2" transform="rotate(216)"/>
          <ellipse cx="0" cy="-9" rx="4" ry="6.2" transform="rotate(288)"/>
        </g>
        <circle cx="0" cy="0" r="3" fill="#ff9cc8"/>
        <circle cx="0" cy="0" r="1.4" fill="#fff6fb"/>
      </g>
      <!-- Uniform crisp white Guild typography (Lincoln / Family S4) -->
      <text x="118" y="94" text-anchor="middle" fill="#4f1434" opacity="0.4" font-family="Georgia, 'Times New Roman', serif" font-size="22" font-style="italic" font-weight="700">Lincoln</text>
      <text x="117" y="92.5" text-anchor="middle" fill="#fff8fc" font-family="Georgia, 'Times New Roman', serif" font-size="22" font-style="italic" font-weight="700">Lincoln</text>
      <text x="118" y="119" text-anchor="middle" fill="#4f1434" opacity="0.4" font-family="Georgia, 'Times New Roman', serif" font-size="21.5" font-style="italic" font-weight="700">Family S4</text>
      <text x="117" y="117.5" text-anchor="middle" fill="#fff8fc" font-family="Georgia, 'Times New Roman', serif" font-size="21.5" font-style="italic" font-weight="700">Family S4</text>
      <!-- Delicate ribbon swoosh connecting emblem and title -->
      <path d="M 22 118 C 34 138, 108 142, 174 126" fill="none" stroke="#fff0f7" stroke-width="1.8" stroke-linecap="round" opacity="0.82"/>
      <circle cx="176" cy="125.5" r="2" fill="#fff6fb" opacity="0.85"/>
    </g>

    <!-- Sidebar Nav Tabs -->
    ${sidebarTabsSvg}

    <!-- Bottom Clouds across entire card -->
    ${pixelBottomClouds(CARD_W, CARD_H)}
    <!-- Bottom-left & bottom-right pixel sakura branch flourishes -->
    <g transform="translate(0, 560) scale(0.54, -0.54)">
      ${sakuraBranchTopLeft(1)}
    </g>
    ${sakuraBranchBottomRight(CARD_W + 14, CARD_H + 16, 0.66)}
    ${pixelSparkle(182, 578, 11, "#ffffff")}
    ${pixelSparkle(634, 590, 9, "#ffffff")}

    <!-- Top-Right Cute Pixel Utility Buttons (Bell & Gear) -->
    <g>
      <path d="${pixelSteppedRectPath(928, 16, 40, 38, 3)}" fill="#ffe8f3" stroke="#581739" stroke-width="2.4"/>
      <path d="M948 24 C944.5 24 942 26.8 942 30.5 V35 L939.5 38 H956.5 L954 35 V30.5 C954 26.8 951.5 24 948 24 Z" fill="#6b1d45"/>
      <circle cx="948" cy="40.2" r="2.2" fill="#6b1d45"/>

      <path d="${pixelSteppedRectPath(976, 16, 40, 38, 3)}" fill="#ffe8f3" stroke="#581739" stroke-width="2.4"/>
      <circle cx="996" cy="35" r="7.2" fill="none" stroke="#6b1d45" stroke-width="3.2" stroke-dasharray="3.2 2.4"/>
      <circle cx="996" cy="35" r="3" fill="#6b1d45"/>
    </g>

    <!-- TOP IDENTITY SECTION -->
    <!-- Pixel-Stepped Avatar Frame (portrait composited inside) -->
    <path d="${pixelSteppedRectPath(avatarFrameX + 4, avatarFrameY + 5, 138, 138, 4)}" fill="#d47ca8" opacity="0.45"/>
    <path d="${pixelSteppedRectPath(avatarFrameX, avatarFrameY, 138, 138, 4)}" fill="#ffffff" stroke="#581739" stroke-width="3.6"/>

    <!-- Name + LV Badge + Class Pill -->
    <text x="364" y="108" fill="#461230" font-family="Segoe UI, Arial, sans-serif" font-size="${nameFontSize}" font-weight="900">${escapeXml(safeName)}</text>

    <!-- LV Pill -->
    <path d="${pixelSteppedRectPath(364, 128, 76, 34, 3)}" fill="url(#lvBadgeGrad)" stroke="#581739" stroke-width="2.4"/>
    <text x="402" y="151" text-anchor="middle" fill="#ffffff" font-family="Segoe UI, Consolas, sans-serif" font-size="16" font-weight="900">LV ${lvLabel}</text>

    <!-- Class Pill (optically centered briefcase + label) -->
    <path d="${pixelSteppedRectPath(classPillX, 128, classPillW, 34, 3)}" fill="#fff5fa" stroke="#581739" stroke-width="2.4"/>
    <g transform="translate(${classContentStartX}, 137)">
      <path d="M4.2 3.5 V1.8 C4.2 1.1 4.7 0.7 5.4 0.7 H8.6 C9.3 0.7 9.8 1.1 9.8 1.8 V3.5" fill="none" stroke="#7c204e" stroke-width="1.6"/>
      <rect x="0.5" y="3.5" width="13" height="10" rx="2" fill="#7c204e"/>
      <line x1="0.5" y1="7.5" x2="13.5" y2="7.5" stroke="#fff5fa" stroke-width="1" opacity="0.65"/>
      <rect x="5.8" y="6.8" width="2.4" height="2" rx="0.5" fill="#fff5fa"/>
    </g>
    <text x="${classContentStartX + classIconW + classGap}" y="150" fill="#461230" font-family="Segoe UI, Arial, sans-serif" font-size="${classFontSize}" font-weight="800">${escapeXml(classText)}</text>

    <!-- TOP-RIGHT HP / MP / XP CARD -->
    ${pixelCardFrame(646, 66, 370, 120, { fill: "#fff7fb", stroke: "#581739", innerStroke: "#f6c1d9" })}

    <!-- HP Row -->
    <g>
      <path d="M670 89 C670 85 665 83.5 662.5 86.2 C660 83.5 655 85 655 89 C655 93.8 662.5 98.5 662.5 98.5 C662.5 98.5 670 93.8 670 89 Z" fill="#f43f5e" stroke="#581739" stroke-width="1.5"/>
      <text x="680" y="96" fill="#7b1d4a" font-family="Segoe UI, Arial, sans-serif" font-size="17" font-weight="900">HP</text>
      <rect x="726" y="79" width="${barTrackW}" height="22" rx="11" fill="#4a1532" stroke="#581739" stroke-width="2"/>
      ${hpFillW > 0 ? `<rect x="728" y="81" width="${Math.max(12, hpFillW - 4)}" height="18" rx="9" fill="url(#hpFill)"/>` : ""}
      <rect x="732" y="83" width="${Math.max(0, hpFillW - 14)}" height="4" rx="2" fill="#ffffff" opacity="0.35"/>
      <text x="982" y="95" text-anchor="end" fill="#ffffff" font-family="Segoe UI, Consolas, sans-serif" font-size="13.5" font-weight="800">${escapeXml(hpTextLabel)}</text>
    </g>

    <!-- MP Row -->
    <g>
      ${pixelSparkle(662.5, 126, 9, "#e11d74", "#581739")}
      <text x="680" y="132" fill="#7b1d4a" font-family="Segoe UI, Arial, sans-serif" font-size="17" font-weight="900">MP</text>
      <rect x="726" y="115" width="${barTrackW}" height="22" rx="11" fill="#4a1532" stroke="#581739" stroke-width="2"/>
      ${mpFillW > 0 ? `<rect x="728" y="117" width="${Math.max(12, mpFillW - 4)}" height="18" rx="9" fill="url(#mpFill)"/>` : ""}
      <rect x="732" y="119" width="${Math.max(0, mpFillW - 14)}" height="4" rx="2" fill="#ffffff" opacity="0.35"/>
      <text x="982" y="131" text-anchor="end" fill="#ffffff" font-family="Segoe UI, Consolas, sans-serif" font-size="13" font-weight="800">${escapeXml(mpTextLabel)}</text>
    </g>

    <!-- XP Row -->
    <g>
      ${pixelSparkle(662.5, 162, 9, "#f59e0b", "#581739")}
      <text x="680" y="168" fill="#7b1d4a" font-family="Segoe UI, Arial, sans-serif" font-size="17" font-weight="900">XP</text>
      <rect x="726" y="151" width="${barTrackW}" height="22" rx="11" fill="#4a1532" stroke="#581739" stroke-width="2"/>
      ${xpFillW > 0 ? `<rect x="728" y="153" width="${Math.max(12, xpFillW - 4)}" height="18" rx="9" fill="url(#xpFill)"/>` : ""}
      <rect x="732" y="155" width="${Math.max(0, xpFillW - 14)}" height="4" rx="2" fill="#ffffff" opacity="0.3"/>
      <text x="982" y="167" text-anchor="end" fill="#ffffff" font-family="Segoe UI, Consolas, sans-serif" font-size="13" font-weight="800">${escapeXml(xpTextLabel)}</text>
    </g>

    <!-- BOTTOM LEFT CARD: PARAMETERS -->
    ${pixelCardFrame(214, 206, 360, 344, { fill: "#fff7fb", stroke: "#581739", innerStroke: "#f6c1d9" })}
    <g clip-path="url(#paramHeaderClip)">
      <rect x="214" y="206" width="360" height="40" fill="url(#panelHeaderGrad)"/>
    </g>
    <line x1="216" y1="246" x2="572" y2="246" stroke="#581739" stroke-width="2.2"/>
    ${pixelSparkle(240, 226, 9, "#ffffff", "#7b1d4a")}
    <text x="260" y="233" fill="#ffffff" font-family="Segoe UI, Arial, sans-serif" font-size="19" font-weight="900">Parameters</text>
    <path d="M550 220 L557 226 L550 232" fill="none" stroke="#ffffff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" opacity="0.85"/>
    ${paramSvg}

    <!-- BOTTOM RIGHT TOP CARD: EXPERIENCE -->
    ${pixelCardFrame(590, 206, 426, 142, { fill: "#fff7fb", stroke: "#581739", innerStroke: "#f6c1d9" })}
    <g clip-path="url(#expHeaderClip)">
      <rect x="590" y="206" width="426" height="40" fill="url(#panelHeaderGrad)"/>
    </g>
    <line x1="592" y1="246" x2="1014" y2="246" stroke="#581739" stroke-width="2.2"/>
    <!-- Book Icon -->
    <g transform="translate(612, 215)">
      <path d="M2 3 H10 C11.5 3 12 4 12 5 V18 C11 17 9.5 16.5 2 16.5 Z" fill="#ffffff" stroke="#581739" stroke-width="1.5"/>
      <path d="M22 3 H14 C12.5 3 12 4 12 5 V18 C13 17 14.5 16.5 22 16.5 Z" fill="#ffe4f2" stroke="#581739" stroke-width="1.5"/>
    </g>
    <text x="646" y="233" fill="#ffffff" font-family="Segoe UI, Arial, sans-serif" font-size="19" font-weight="900">Experience</text>

    <text x="612" y="276" fill="#4d1433" font-family="Segoe UI, Arial, sans-serif" font-size="17" font-weight="700">Current Exp</text>
    <text x="996" y="276" text-anchor="end" fill="#461230" font-family="Segoe UI, Consolas, sans-serif" font-size="20" font-weight="900">${s.totalPoints} pt</text>

    <text x="612" y="304" fill="#4d1433" font-family="Segoe UI, Arial, sans-serif" font-size="17" font-weight="700">${escapeXml(nextRankTitle)}</text>
    <text x="996" y="304" text-anchor="end" fill="#db2777" font-family="Segoe UI, Consolas, sans-serif" font-size="20" font-weight="900">${escapeXml(nextRankValue)}</text>

    <rect x="608" y="316" width="390" height="22" rx="11" fill="#fff0f6" stroke="#eab4ce" stroke-width="1.2"/>
    <text x="803" y="331.5" text-anchor="middle" fill="#7c2852" font-family="Segoe UI, Arial, sans-serif" font-size="12.5" font-weight="700">${escapeXml(resetSubline)}</text>

    <!-- BOTTOM RIGHT BOTTOM CARD: TROPHY & INFO -->
    ${pixelCardFrame(590, 362, 426, 188, { fill: "#fff7fb", stroke: "#581739", innerStroke: "#f6c1d9" })}
    <g clip-path="url(#trophyHeaderClip)">
      <rect x="590" y="362" width="426" height="40" fill="url(#panelHeaderGrad)"/>
    </g>
    <line x1="592" y1="402" x2="1014" y2="402" stroke="#581739" stroke-width="2.2"/>
    <!-- Header Trophy Icon -->
    <g transform="translate(612, 371)">
      <path d="M5 3 H15 V9 C15 11.8 12.8 13.8 10 13.8 C7.2 13.8 5 11.8 5 9 Z" fill="#fde047" stroke="#581739" stroke-width="1.5"/>
      <rect x="8.8" y="13.8" width="2.4" height="3" fill="#facc15"/>
      <rect x="6" y="16.5" width="8" height="2.4" rx="1" fill="#fde047" stroke="#581739" stroke-width="1.2"/>
    </g>
    <text x="644" y="389" fill="#ffffff" font-family="Segoe UI, Arial, sans-serif" font-size="19" font-weight="900">Trophy &amp; Info</text>
    ${trophySvg}
    <!-- Subtle bottom-left patch watermark -->
    <text x="14" y="610" fill="#9a4b73" opacity="0.82" font-family="Segoe UI, Arial, sans-serif" font-size="11" font-weight="700" letter-spacing="0.4">${PATCH_WATERMARK}</text>
  </svg>`;

  const portrait = await preparePortraitBuffer(avatarBuffer, safeName);
  return sharp(Buffer.from(svg))
    .composite([{ input: portrait, left: avatarFrameX + 5, top: avatarFrameY + 5 }])
    .png({ compressionLevel: 8 })
    .toBuffer();
}

/**
 * Concise 2-line WhatsApp caption accompanying the Sakura RPG status PNG image.
 */
export function formatMemberProfileCaption(s: MemberProfileSnapshot): string {
  return [
    `*${s.displayName}* · ${s.rankName} (LV ${pad2(s.tierIndex + 1)})`,
    `Streak: *${s.activeStreak} hari* · Poin: *${s.totalPoints} pt* · Pelanggaran: *${s.warnCount}/${s.warnMax} warn*`,
  ].join("\n");
}
