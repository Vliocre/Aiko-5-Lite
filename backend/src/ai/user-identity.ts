import { jidNormalizedUser } from "@whiskeysockets/baileys";
import { UserProfile, UserProfileRole } from "../db/types";
import { isOwner } from "../bot/owner";

const INVALID_NAME_WORDS = new Set([
  "aku",
  "saya",
  "gue",
  "gw",
  "kamu",
  "anda",
  "dia",
  "kita",
  "kami",
  "siapa",
  "apa",
  "kenapa",
  "gimana",
  "dimana",
  "kapan",
  "tidak",
  "bukan",
  "gak",
  "ga",
  "nggak",
  "ngga",
  "udah",
  "sudah",
  "lagi",
  "mau",
  "bisa",
  "akan",
  "sedang",
  "sini",
  "sana",
  "admin",
  "owner",
  "member",
  "bot",
  "aiko",
  "aika",
  "alice",
  "sena",
  "orang",
  "teman",
  "pacar",
  "suami",
  "istri",
  "manusia",
  "robot",
  "ai",
  "baru",
  "lama",
  "ya",
  "iya",
  "dong",
  "deh",
  "nih",
  "sih",
  "lah",
  "kan",
]);

const TRAILING_PARTICLES = new Set([
  "ya",
  "yah",
  "yaa",
  "nih",
  "dong",
  "deh",
  "sih",
  "kok",
  "kan",
  "lho",
  "loh",
  "bro",
  "bang",
  "kak",
  "aiko",
  "ko",
]);

export function normalizeMemoryParticipantId(userId: string): string {
  const trimmed = (userId || "").trim();
  if (!trimmed) return "unknown";
  if (trimmed === "mobile-owner") return "mobile-owner";
  return trimmed.includes("@") ? jidNormalizedUser(trimmed).toLowerCase() : trimmed.toLowerCase();
}

/**
 * Resolves a strictly isolated memory bucket key so every admin and member in a WhatsApp group
 * keeps separate long-term memories and never mixes with other admins, members, or the owner.
 */
export function resolveMemoryUserKey(
  userId?: string,
  groupId?: string,
  forceOwner?: boolean,
): string {
  const cleanUser = (userId || "").trim();
  if (!cleanUser || cleanUser === "mobile-owner") {
    return "mobile-owner";
  }

  const normalizedUser = normalizeMemoryParticipantId(cleanUser);
  const ownerVerified = Boolean(forceOwner || isOwner(cleanUser));

  if (groupId) {
    if (ownerVerified) {
      return `group:${groupId}:owner`;
    }
    return `group:${groupId}:user:${normalizedUser}`;
  }

  // Direct message: verified owner (or single-user mode without OWNER_NUMBER) shares mobile-owner,
  // while non-owner DM contacts get their own isolated DM memory bucket.
  const hasConfiguredOwner = Boolean((process.env.OWNER_NUMBER || "").replace(/\D/g, "") || process.env.OWNER_LID);
  if (ownerVerified || !hasConfiguredOwner) {
    return "mobile-owner";
  }
  return `dm:${normalizedUser}`;
}

function sanitizeDetectedName(raw: string): string | null {
  // Cut at sentence/clause boundaries
  const clause = raw
    .split(/[\n.!?,;:()[\]{}]/)[0]
    .replace(/\b(?:salam\s+kenal|ya\s+aiko|ingat\s+ya|inget\s+ya|jangan\s+lupa|soalnya|dan|tapi|terus|bukan|bisa|yang|dari)\b.*$/i, "")
    .trim();

  const rawTokens = clause
    .split(/\s+/)
    .map((t) => t.replace(/^[^a-zA-Z0-9'-]+|[^a-zA-Z0-9'-]+$/g, ""))
    .filter(Boolean);

  while (rawTokens.length > 0 && TRAILING_PARTICLES.has(rawTokens[rawTokens.length - 1].toLowerCase())) {
    rawTokens.pop();
  }

  if (rawTokens.length === 0 || rawTokens.length > 3) return null;

  const firstLower = rawTokens[0].toLowerCase();
  if (INVALID_NAME_WORDS.has(firstLower)) return null;
  if (rawTokens.every((t) => INVALID_NAME_WORDS.has(t.toLowerCase()))) return null;

  const formatted = rawTokens
    .map((token) =>
      token.length <= 1
        ? token.toUpperCase()
        : token[0].toUpperCase() + token.slice(1).toLowerCase(),
    )
    .join(" ");

  if (formatted.length < 2 || formatted.length > 28) return null;
  if (!/[a-zA-Z]{2,}/.test(formatted)) return null;
  return formatted;
}

/**
 * Extracts a user's self-introduced name from natural Indonesian chat messages,
 * e.g., "namaku rafli", "nama aku budi", "panggil aku rina", "kenalin aku deni".
 */
export function detectNameIntroduction(text: string): string | null {
  const clean = (text || "").trim();
  if (!clean || clean.length > 220) return null;
  // Ignore questions asking someone's name ("namaku siapa?", "siapa namaku?")
  if (/\b(?:siapa|apa)\b/i.test(clean) && clean.includes("?")) return null;

  const patterns = [
    /\b(?:nama\s*ku|nama\s+aku|nama\s+saya|nama\s+gue|nama\s+gw|nama\s+panggilanku|nama\s+panggilan\s+aku)\s*(?:itu|adalah|:|=)?\s+([a-zA-Z][a-zA-Z0-9'\-\s]{1,36})/i,
    /\b(?:panggil\s+(?:aku|saya|gue|gw|aja(?:\s+aku)?)|pangil\s+(?:aku|aja))\s+([a-zA-Z][a-zA-Z0-9'\-\s]{1,36})/i,
    /\b(?:kenalin|perkenalkan|hai\s+aiko|halo\s+aiko|hi\s+aiko)[\s,]+(?:aku|saya|gue|namaku|nama\s+aku)\s+([a-zA-Z][a-zA-Z0-9'\-\s]{1,36})/i,
  ];

  for (const pattern of patterns) {
    const match = clean.match(pattern);
    if (match?.[1]) {
      const name = sanitizeDetectedName(match[1]);
      if (name) return name;
    }
  }
  return null;
}

export function formatRoleLabel(role: UserProfileRole): string {
  if (role === "owner") return "Owner / Suami";
  if (role === "admin") return "Admin grup";
  return "Member grup";
}

/**
 * Formats isolated speaker identity + remembered group member directory for the AI system prompt.
 */
export function formatUserProfilePrompt(
  currentProfile: UserProfile | null,
  groupProfiles: UserProfile[] = [],
  fallbackName?: string,
): string {
  const lines: string[] = [];

  if (currentProfile) {
    const displayName =
      currentProfile.rememberedName ||
      currentProfile.pushName ||
      fallbackName ||
      "Pengguna";
    lines.push(
      `- Nama pengirim saat ini: ${displayName}${currentProfile.rememberedName ? " (nama yang sudah kamu ingat dari perkenalannya)" : ""}`,
    );
    lines.push(`- Peran di chat ini: ${formatRoleLabel(currentProfile.role)}`);
    lines.push(
      "- PENTING: Memori di atas KHUSUS milik orang ini. Jangan mencampur ingatan orang ini dengan admin atau member lain di grup.",
    );
  }

  const knownOthers = groupProfiles.filter((p) => p.rememberedName || p.role === "admin" || p.role === "owner");
  if (knownOthers.length > 0) {
    lines.push("\nDaftar orang yang kamu kenal di grup ini (masing-masing punya ingatan terpisah):");
    for (const p of knownOthers.slice(0, 20)) {
      const label = p.rememberedName
        ? `${p.rememberedName}${p.pushName && p.pushName.toLowerCase() !== p.rememberedName.toLowerCase() ? ` (profil WA: ${p.pushName})` : ""}`
        : p.pushName || p.rawUserId.replace(/@.+/, "");
      lines.push(`- ${label} — ${formatRoleLabel(p.role)}`);
    }
  }

  if (lines.length === 0) return "";
  return `\n\n=== IDENTITAS & INGATAN PER-ORANG ===\n${lines.join("\n")}`;
}
