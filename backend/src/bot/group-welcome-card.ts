import sharp from "sharp";
import {
  escapeXml,
  pixelBottomClouds,
  pixelCardFrame,
  pixelFloatingPetal,
  pixelSakuraBlossom,
  pixelSkyCloud,
  pixelSparkle,
  pixelSteppedRectPath,
  sakuraBranchBottomRight,
  sakuraBranchTopLeft,
  sakuraDisplayTitle,
  truncateText,
} from "./sakura-pixel-art";

const CARD_W = 1024;
const CARD_H = 576;
const AVATAR_SIZE = 124;

export interface GroupMembershipCardInput {
  kind: "welcome" | "leave";
  groupName: string;
  /** Resolved username/display name (preferred). */
  memberName?: string | null;
  /** Resolved real WhatsApp phone JID (`628...@s.whatsapp.net`) used cleanly formatted when username is unavailable. */
  memberPhoneJid?: string | null;
  /** Current total group member count (renders "Member ke-67" on welcome / "Sisa 66 Member" on leave). */
  memberCount?: number | null;
  avatarBuffer?: Buffer | null;
}

export function isReadableUsername(value?: string | null): boolean {
  const clean = (value || "").replace(/^@+/, "").replace(/\s+/g, " ").trim();
  if (!clean) return false;
  // Reject raw WhatsApp phone/LID numeric strings so raw LIDs never display as "@173839422066835"
  if (/^\+?[\d\s\-()]{5,}$/.test(clean)) return false;
  return true;
}

/**
 * Formats a verified `@s.whatsapp.net` phone JID into a clean human-readable number
 * (e.g. `6287726056997@s.whatsapp.net` -> `+62 877-2605-6997`). Never formats raw `@lid` IDs.
 */
export function formatPhoneJidForCard(phoneJid?: string | null): string | null {
  if (!phoneJid || !phoneJid.endsWith("@s.whatsapp.net")) return null;
  const digits = phoneJid.split("@")[0].replace(/\D/g, "");
  if (digits.length < 8 || digits.length > 15) return null;
  if (digits.startsWith("62")) {
    const local = digits.slice(2);
    if (local.length === 11) {
      return `+62 ${local.slice(0, 3)}-${local.slice(3, 7)}-${local.slice(7)}`;
    }
    if (local.length === 10) {
      return `+62 ${local.slice(0, 3)}-${local.slice(3, 6)}-${local.slice(6)}`;
    }
    if (local.length === 12) {
      return `+62 ${local.slice(0, 3)}-${local.slice(3, 7)}-${local.slice(7)}`;
    }
    if (local.length >= 8) {
      return `+62 ${local.slice(0, 3)}-${local.slice(3, 7)}-${local.slice(7)}`;
    }
    return `+62 ${local}`;
  }
  return `+${digits.slice(0, 2)} ${digits.slice(2).replace(/(\d{4})(?=\d)/g, "$1-")}`;
}

function extractInitials(name: string): string | null {
  if (!isReadableUsername(name)) return null;
  const clean = name.replace(/^@+/, "");
  const parts = clean
    .replace(/[^a-zA-Z0-9\s]/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return null;
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

async function prepareCircularAvatar(
  avatarBuffer: Buffer | null | undefined,
  memberName: string,
): Promise<Buffer> {
  const r = AVATAR_SIZE / 2;
  const circleMask = Buffer.from(
    `<svg width="${AVATAR_SIZE}" height="${AVATAR_SIZE}" xmlns="http://www.w3.org/2000/svg"><circle cx="${r}" cy="${r}" r="${r}" fill="#ffffff"/></svg>`,
  );

  if (avatarBuffer && avatarBuffer.length > 0) {
    try {
      return await sharp(avatarBuffer)
        .rotate()
        .resize(AVATAR_SIZE, AVATAR_SIZE, { fit: "cover", position: "attention" })
        .ensureAlpha()
        .composite([{ input: circleMask, blend: "dest-in" }])
        .png()
        .toBuffer();
    } catch {
      // Corrupt/unsupported avatar bytes -> fall back to Sakura circular crest
    }
  }

  const initials = extractInitials(memberName);
  const centerEmblem = initials
    ? `<circle cx="${r}" cy="${r}" r="42" fill="#581739" fill-opacity="0.32" stroke="#ffe4f2" stroke-width="2"/>
       <text x="${r}" y="${r + 16}" text-anchor="middle" fill="#ffffff" font-family="Segoe UI, Arial, sans-serif" font-size="44" font-weight="900">${escapeXml(initials)}</text>`
    : `<circle cx="${r}" cy="${r}" r="42" fill="#581739" fill-opacity="0.28" stroke="#ffe4f2" stroke-width="2"/>
       ${pixelSakuraBlossom(r, r, 1.38, -8)}`;

  const fallbackSvg = `
    <svg width="${AVATAR_SIZE}" height="${AVATAR_SIZE}" viewBox="0 0 ${AVATAR_SIZE} ${AVATAR_SIZE}" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <radialGradient id="welcomeAvatarBg" cx="50%" cy="35%" r="72%">
          <stop offset="0%" stop-color="#ff99c8"/>
          <stop offset="55%" stop-color="#d64a8a"/>
          <stop offset="100%" stop-color="#7c204e"/>
        </radialGradient>
        <clipPath id="avatarClip">
          <circle cx="${r}" cy="${r}" r="${r}"/>
        </clipPath>
      </defs>
      <g clip-path="url(#avatarClip)">
        <rect x="0" y="0" width="${AVATAR_SIZE}" height="${AVATAR_SIZE}" fill="url(#welcomeAvatarBg)"/>
        ${pixelSakuraBlossom(24, 24, 0.5, -16)}
        ${pixelSakuraBlossom(100, 100, 0.48, 24)}
        ${centerEmblem}
      </g>
    </svg>`;
  return sharp(Buffer.from(fallbackSvg)).png().toBuffer();
}

function pixelCornerFlourish(x: number, y: number, flipX = false, flipY = false): string {
  const sx = flipX ? -1 : 1;
  const sy = flipY ? -1 : 1;
  return `
    <g transform="translate(${x}, ${y}) scale(${sx}, ${sy})" fill="#f29cc1" shape-rendering="crispEdges">
      <rect x="0" y="0" width="8" height="8"/>
      <rect x="8" y="8" width="8" height="8"/>
      <rect x="16" y="0" width="8" height="8"/>
      <rect x="0" y="16" width="8" height="8"/>
      <rect x="16" y="16" width="6" height="6" opacity="0.65"/>
    </g>`;
}

/**
 * Pixel-styled open exit door + arrow icon used beside the `Member Left` headline.
 */
function pixelExitDoorSvg(x: number, y: number): string {
  return `
    <g transform="translate(${x}, ${y})">
      <path d="M -38 22 L -14 34 L -17 44 L -40 31 Z" fill="#ffb8d6" stroke="#581739" stroke-width="2.6" stroke-linejoin="round"/>
      <path d="M -42 52 L -16 52 L -16 62 L -42 62 Z" fill="#ffd6e8" stroke="#581739" stroke-width="2.6" stroke-linejoin="round"/>
      <path d="M -36 86 L -14 72 L -18 63 L -40 77 Z" fill="#ffb8d6" stroke="#581739" stroke-width="2.6" stroke-linejoin="round"/>

      <path d="M 4 8 L 62 0 L 66 4 L 66 108 L 58 112 L 4 98 Z" fill="#fff5fa" stroke="#581739" stroke-width="4" stroke-linejoin="round"/>
      <path d="M 12 16 L 54 10 L 54 98 L 12 88 Z" fill="url(#doorLeafGrad)" stroke="#581739" stroke-width="2.8" stroke-linejoin="round"/>
      <path d="M 18 22 L 46 18 L 46 86 L 18 79 Z" fill="#ff9cc7" opacity="0.55"/>
      <ellipse cx="42" cy="56" rx="4.5" ry="6" fill="#fff5fa" stroke="#581739" stroke-width="2.4"/>

      <path d="M 52 44 H 78 V 28 L 112 56 L 78 84 V 68 H 52 Z"
        fill="#fff8fb" stroke="#581739" stroke-width="4" stroke-linejoin="round"/>
      <path d="M 56 48 H 82 V 37 L 104 56 L 82 75 V 64 H 56 Z" fill="#ffffff"/>
    </g>`;
}

/**
 * Group-minus icon inside the bottom badge of the `Member Left` card.
 */
function pixelGroupMinusSvg(cx: number, cy: number): string {
  return `
    <g transform="translate(${cx - 34}, ${cy - 20})">
      <circle cx="13" cy="14" r="6.5" fill="#9c2c5e"/>
      <path d="M 3 34 C 3 25 8 22 13 22 C 18 22 23 25 23 34 Z" fill="#9c2c5e"/>
      <circle cx="49" cy="14" r="6.5" fill="#9c2c5e"/>
      <path d="M 39 34 C 39 25 44 22 49 22 C 54 22 59 25 59 34 Z" fill="#9c2c5e"/>
      <circle cx="31" cy="11" r="8" fill="#c23675" stroke="#fff5fa" stroke-width="2"/>
      <path d="M 17 36 C 17 25 23 21 31 21 C 39 21 45 25 45 36 Z" fill="#c23675" stroke="#fff5fa" stroke-width="2"/>
      <circle cx="54" cy="30" r="10.5" fill="#6b1840" stroke="#fff5fa" stroke-width="2.4"/>
      <rect x="48.5" y="28.3" width="11" height="3.4" rx="1.4" fill="#ffffff"/>
    </g>`;
}

/**
 * Renders the 1024x576 Sakura Pixel-Art Welcome or Member Left banner PNG.
 */
export async function renderGroupMembershipCard(
  input: GroupMembershipCardInput,
): Promise<Buffer> {
  const isWelcome = input.kind === "welcome";
  const safeGroup = truncateText(input.groupName || "Lincoln Family S4", 28);
  const hasRealName = isReadableUsername(input.memberName);
  const rawMember = hasRealName
    ? String(input.memberName).replace(/^@+/, "").replace(/\s+/g, " ").trim()
    : "";
  const formattedPhone = !hasRealName ? formatPhoneJidForCard(input.memberPhoneJid) : null;
  const hasMemberCount =
    typeof input.memberCount === "number" &&
    Number.isFinite(input.memberCount) &&
    (isWelcome ? input.memberCount > 0 : input.memberCount >= 0);

  const displayLabel = hasRealName
    ? `@${truncateText(rawMember, 16)}`
    : formattedPhone
      ? formattedPhone
      : hasMemberCount
        ? `Anggota #${Math.floor(input.memberCount!)}`
        : isWelcome
          ? "Sahabat Baru"
          : "Ex-Member";

  // Strictly bound label inside card text zone (x=496..766 -> max width 270px) so text NEVER overflows offside
  const maxTextWidth = 266;
  const estCharFactor = formattedPhone ? 0.58 : 0.64;
  const computedFont = Math.floor(maxTextWidth / Math.max(1, displayLabel.length * estCharFactor));
  const handleFontSize = Math.max(22, Math.min(formattedPhone ? 28 : 48, computedFont));
  const estimatedWidth = displayLabel.length * handleFontSize * estCharFactor;
  const textClampAttr =
    estimatedWidth > maxTextWidth
      ? `textLength="${maxTextWidth}" lengthAdjust="spacingAndGlyphs"`
      : "";

  const countBadgeText = hasMemberCount
    ? isWelcome
      ? `Member ke-${Math.floor(input.memberCount!)}`
      : `Sisa ${Math.floor(input.memberCount!)} Member`
    : null;

  const groupPillW = Math.min(540, Math.max(330, safeGroup.length * 16 + 130));
  const groupPillX = Math.round((CARD_W - groupPillW) / 2);

  // Member card geometry (aligned cleanly with avatar composite coordinates)
  const cardX = 206;
  const cardY = isWelcome ? 268 : 260;
  const cardW = 612;
  const cardH = isWelcome ? 200 : 194;
  const avatarCx = 372;
  const avatarCy = cardY + Math.round(cardH / 2) + (isWelcome ? 6 : 0);
  const avatarLeft = Math.round(avatarCx - AVATAR_SIZE / 2);
  const avatarTop = Math.round(avatarCy - AVATAR_SIZE / 2);

  const nameY = countBadgeText
    ? avatarCy - 4
    : avatarCy + Math.round(handleFontSize * 0.34);

  const countPillW = countBadgeText
    ? Math.min(220, Math.max(146, countBadgeText.length * 10.5 + 42))
    : 0;
  const countBadgeSvg = countBadgeText
    ? `
      <g>
        <rect x="496" y="${avatarCy + 14}" width="${countPillW}" height="30" rx="15" fill="#ffe6f2" stroke="#d87ba8" stroke-width="1.8"/>
        ${pixelSparkle(514, avatarCy + 29, 6.5, "#ec4899", "#581739")}
        <text x="${496 + Math.round(countPillW / 2) + 8}" y="${avatarCy + 34.5}" text-anchor="middle" fill="#7a1f4a" font-family="Segoe UI, Arial, sans-serif" font-size="16" font-weight="800">${escapeXml(countBadgeText)}</text>
      </g>`
    : "";

  const welcomeHeaderSvg = `
    <g stroke="#581739" stroke-width="3" stroke-linejoin="round">
      <path d="M 206 118 L 244 134 L 238 146 L 200 130 Z" fill="#ff9cc8"/>
      <path d="M 196 154 L 238 154 L 238 166 L 196 166 Z" fill="#ffd1e5"/>
      <path d="M 206 196 L 244 180 L 238 168 L 200 184 Z" fill="#ff9cc8"/>
      <path d="M 818 118 L 780 134 L 786 146 L 824 130 Z" fill="#ff9cc8"/>
      <path d="M 828 154 L 786 154 L 786 166 L 828 166 Z" fill="#ffd1e5"/>
      <path d="M 818 196 L 780 180 L 786 168 L 824 184 Z" fill="#ff9cc8"/>
    </g>

    ${sakuraDisplayTitle("Welcome!", CARD_W / 2, 174, 86, "middle")}

    ${pixelSparkle(348, 210, 12, "#ff87ba", "#581739")}
    <text x="${CARD_W / 2}" y="220" text-anchor="middle" fill="#7a1f4a" font-family="Segoe UI, Trebuchet MS, Arial, sans-serif" font-size="31" font-weight="900" letter-spacing="0.8">to the Group!</text>
    ${pixelSparkle(676, 210, 12, "#ff87ba", "#581739")}
  `;

  const leaveHeaderSvg = `
    ${pixelExitDoorSvg(222, 102)}
    ${sakuraDisplayTitle("Member Left", 360, 174, 68, "start")}

    ${pixelSparkle(396, 214, 12, "#ff87ba", "#581739")}
    <text x="580" y="224" text-anchor="middle" fill="#7a1f4a" font-family="Segoe UI, Trebuchet MS, Arial, sans-serif" font-size="30" font-weight="900" letter-spacing="0.6">Has left the group</text>
    ${pixelSparkle(764, 214, 12, "#ff87ba", "#581739")}
  `;

  const welcomeRibbonSvg = `
    <g>
      <path d="${pixelSteppedRectPath(336, 246, 352, 46, 4)}" fill="#581739" opacity="0.28" transform="translate(3, 4)"/>
      <path d="${pixelSteppedRectPath(336, 244, 352, 46, 4)}" fill="url(#ribbonGrad)" stroke="#581739" stroke-width="3.2"/>
      ${pixelSparkle(378, 267, 10, "#ffe4f2")}
      <text x="${CARD_W / 2}" y="276" text-anchor="middle" fill="#ffffff" font-family="Segoe UI, Arial, sans-serif" font-size="25" font-weight="900" letter-spacing="0.8">New Member</text>
      ${pixelSparkle(646, 267, 10, "#ffe4f2")}
    </g>
  `;

  const welcomeFooterSvg = `
    <g>
      <line x1="234" y1="516" x2="316" y2="516" stroke="#c25285" stroke-width="3.5" stroke-linecap="round"/>
      ${pixelSparkle(346, 516, 12, "#ff87ba", "#581739")}
      <text x="${CARD_W / 2}" y="527" text-anchor="middle" fill="#7a1f4a" font-family="Segoe UI, Trebuchet MS, Arial, sans-serif" font-size="31" font-weight="900">Selamat Datang!</text>
      ${pixelSparkle(678, 516, 12, "#ff87ba", "#581739")}
      <line x1="708" y1="516" x2="790" y2="516" stroke="#c25285" stroke-width="3.5" stroke-linecap="round"/>
    </g>
  `;

  const leaveFooterSvg = `
    <g>
      <line x1="258" y1="498" x2="432" y2="498" stroke="#c25285" stroke-width="3.2" stroke-linecap="round"/>
      ${pixelCardFrame(452, 468, 120, 60, { fill: "#fff5fa", stroke: "#581739", innerStroke: "#f3b0cf", step: 4 })}
      ${pixelGroupMinusSvg(512, 498)}
      <line x1="592" y1="498" x2="766" y2="498" stroke="#c25285" stroke-width="3.2" stroke-linecap="round"/>
    </g>
  `;

  const svg = `
  <svg width="${CARD_W}" height="${CARD_H}" viewBox="0 0 ${CARD_W} ${CARD_H}" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="welcomeSkyBg" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#ffb5d7"/>
        <stop offset="52%" stop-color="#ffd2e7"/>
        <stop offset="100%" stop-color="#ffe7f2"/>
      </linearGradient>

      <linearGradient id="sakuraTitleGrad" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#ffffff"/>
        <stop offset="38%" stop-color="#ffe8f3"/>
        <stop offset="68%" stop-color="#ff8ec0"/>
        <stop offset="100%" stop-color="#df3e82"/>
      </linearGradient>

      <linearGradient id="ribbonGrad" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#ff79b0"/>
        <stop offset="100%" stop-color="#d83478"/>
      </linearGradient>

      <linearGradient id="doorLeafGrad" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#ff8ec0"/>
        <stop offset="100%" stop-color="#e34d8c"/>
      </linearGradient>
    </defs>

    <!-- Sakura Sky Backdrop -->
    <rect x="0" y="0" width="${CARD_W}" height="${CARD_H}" fill="url(#welcomeSkyBg)"/>
    ${pixelSkyCloud(812, 22, 0.52)}
    ${pixelBottomClouds(CARD_W, CARD_H)}

    <!-- Branches & Floating Petals -->
    ${sakuraBranchTopLeft(1.06)}
    ${sakuraBranchBottomRight(CARD_W, CARD_H, 1.04)}

    ${pixelFloatingPetal(72, 258, -32, 1.05)}
    ${pixelFloatingPetal(72, 390, 28, 0.96)}
    ${pixelFloatingPetal(944, 146, 48, 0.98)}
    ${pixelFloatingPetal(948, 314, -40, 1.02)}

    <!-- Sparkles -->
    ${pixelSparkle(114, 198, 10, "#ffffff")}
    ${pixelSparkle(146, 304, 7, "#ffffff")}
    ${pixelSparkle(898, 104, 10, "#ffffff")}
    ${pixelSparkle(888, 246, 12, "#ffffff")}
    ${pixelSparkle(862, 344, 7, "#ffffff")}
    ${pixelSparkle(162, 468, 9, "#ffffff")}

    <!-- Top Group Name Pill -->
    <g>
      ${pixelCardFrame(groupPillX, 20, groupPillW, 54, { fill: "#fff6fa", stroke: "#581739", innerStroke: "#f5c2d9", step: 4 })}
      ${pixelSakuraBlossom(groupPillX + 40, 47, 0.72, -10)}
      <text x="${CARD_W / 2}" y="57" text-anchor="middle" fill="#6b1a42" font-family="Segoe UI, Trebuchet MS, Arial, sans-serif" font-size="27" font-weight="900">${escapeXml(safeGroup)}</text>
      ${pixelSakuraBlossom(groupPillX + groupPillW - 40, 47, 0.72, 16)}
    </g>

    <!-- Main Banner Headline -->
    ${isWelcome ? welcomeHeaderSvg : leaveHeaderSvg}

    <!-- Center Member Card -->
    ${pixelCardFrame(cardX, cardY, cardW, cardH, { fill: "#fff7fb", stroke: "#581739", innerStroke: "#f3accb", step: 5, strokeWidth: 3.6 })}
    <rect x="${cardX + 14}" y="${cardY + 14}" width="${cardW - 28}" height="${cardH - 28}" fill="none" stroke="#f5b8d4" stroke-width="2.2"/>
    ${pixelCornerFlourish(cardX + 18, cardY + 18, false, false)}
    ${pixelCornerFlourish(cardX + cardW - 18, cardY + 18, true, false)}
    ${pixelCornerFlourish(cardX + 18, cardY + cardH - 18, false, true)}
    ${pixelCornerFlourish(cardX + cardW - 18, cardY + cardH - 18, true, true)}

    <!-- Inner Sakura Blossoms (tucked neatly clear of username & badge) -->
    ${pixelSakuraBlossom(cardX + 64, cardY + 54, 0.84, -14)}
    ${pixelSakuraBlossom(cardX + cardW - 56, cardY + cardH - 46, 0.84, 18)}

    <!-- Overlapping "New Member" Ribbon for Welcome -->
    ${isWelcome ? welcomeRibbonSvg : ""}

    <!-- Circular Avatar Ring (avatar composited inside) -->
    <circle cx="${avatarCx}" cy="${avatarCy}" r="69" fill="#581739"/>
    <circle cx="${avatarCx}" cy="${avatarCy}" r="65" fill="#ffffff"/>

    <!-- Vertical Divider + Strictly Bounded Username + Member Count Pill -->
    <line x1="468" y1="${avatarCy - 44}" x2="468" y2="${avatarCy + 44}" stroke="#e792b8" stroke-width="3.4" stroke-linecap="round"/>
    <text x="496" y="${nameY}" ${textClampAttr} fill="#5c1236" font-family="Segoe UI, Trebuchet MS, Arial, sans-serif" font-size="${handleFontSize}" font-weight="900">${escapeXml(displayLabel)}</text>
    ${countBadgeSvg}

    <!-- Footer Accent -->
    ${isWelcome ? welcomeFooterSvg : leaveFooterSvg}
  </svg>`;

  const circularAvatar = await prepareCircularAvatar(input.avatarBuffer, rawMember);
  return sharp(Buffer.from(svg))
    .composite([{ input: circularAvatar, left: avatarLeft, top: avatarTop }])
    .png({ compressionLevel: 8 })
    .toBuffer();
}
