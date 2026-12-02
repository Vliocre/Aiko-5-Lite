import { WishlistRecord } from "../db/types";

export function detectWishlistAddIntent(text: string): {
  title: string;
  category: WishlistRecord["category"];
} | null {
  const t = text.trim();

  // Exclude past tense / completed statements: "abis main", "udah beli", "tadi ke"
  if (/\b(?:abis|habis|udah|sudah|tadi\s+abis|tadi\s+udah)\b/i.test(t)) {
    return null;
  }

  // Must have wish / desire keywords
  const wishMatch =
    /\b(?:pengen|pengin|kepingin|ingin|rasanya\s+ingin|mau\s+banget|berniat|cita-cita|wishlist)\b/i.test(
      t,
    );
  if (!wishMatch) return null;

  // Determine category
  let category: WishlistRecord["category"] = "aktivitas";
  if (/\b(?:beli|belanja|checkout|punya|order|borong)\b/i.test(t)) {
    category = "beli";
  } else if (/\b(?:pergi|jalan-jalan|liburan|ke\s+[a-z]+|travelling|trip|pantai|gunung|mall)\b/i.test(t)) {
    category = "pergi";
  } else if (/\b(?:main|mabar|game|gaming|mainkan)\b/i.test(t)) {
    category = "main";
  } else if (/\b(?:nonton|streaming|maraton|bioskop|anime|drakor|film|movie)\b/i.test(t)) {
    category = "nonton";
  }

  // Extract clean title
  let title = t
    .replace(
      /^(?:aiko[,\s]+)?(?:aku\s+|gw\s+|gue\s+)?(?:rasanya\s+)?(?:pengen|pengin|kepingin|ingin|mau\s+banget|berniat)\s*(?:banget\s*)?/i,
      "",
    )
    .replace(/\s*(?:deh|ah|dong|ya|yah|nih|banget|suatu\s+saat|nanti)\s*$/i, "")
    .trim();

  if (!title || title.length < 3) return null;

  return { title, category };
}

export function detectWishlistCompleteIntent(
  text: string,
  pendingItems: WishlistRecord[],
): WishlistRecord | null {
  if (!pendingItems || pendingItems.length === 0) return null;
  const t = text.toLowerCase();

  // Completion indicator: "tadi abis...", "udah...", "barusan...", "baru aja...", "kelar..."
  const hasCompletedKeywords =
    /\b(?:abis|habis|udah|sudah|barusan|baru\s+aja|tadi\s+abis|tadi\s+udah|kelar|beres)\b/i.test(
      t,
    );
  if (!hasCompletedKeywords) return null;

  // Match against words in pending wishlist items
  for (const item of pendingItems) {
    const itemTitle = item.title.toLowerCase();
    // Split into significant words (length >= 3, excluding common filler words)
    const words = itemTitle
      .replace(/[.,/#!$%^&*;:{}=\-_`~()]/g, "")
      .split(/\s+/)
      .filter(
        (w) =>
          w.length >= 3 &&
          !["ini", "itu", "yang", "dan", "dari", "ke", "di", "lagi", "bisa", "mau", "ingin"].includes(w),
      );

    if (words.length === 0) continue;

    // Check if user text includes full title or multiple significant words
    if (t.includes(itemTitle)) {
      return item;
    }

    const matchCount = words.filter((w) => t.includes(w)).length;
    // If at least 2 words match, or 1 strong word match (if item title is short 1-2 words)
    if (matchCount >= 2 || (words.length <= 2 && matchCount >= 1)) {
      return item;
    }
  }

  return null;
}

export function formatWishlistForWhatsApp(items: WishlistRecord[]): string {
  if (!items || items.length === 0) {
    return `✨ *Wishlist & Hal yang Ingin Dilakukan*

Belum ada catatan hal yang ingin dilakukan nih.
Kamu bisa bilang ke Aiko misalnya:
_"Aiko, aku pengen beli jaket baru deh"_
_"Aiko, pengen pergi ke pantai ah"_
_"aku pengen main game Genshin Impact"_`;
  }

  const pending = items.filter((i) => i.status === "pending");
  const completed = items.filter((i) => i.status === "completed").slice(0, 5);

  let out = `✨ *Wishlist & Hal yang Ingin Dilakukan*\n`;

  if (pending.length > 0) {
    out += `\n🎯 *Belum Tercapai (${pending.length}):*\n`;
    pending.forEach((i) => {
      const catEmoji =
        {
          beli: "🛍️",
          pergi: "✈️",
          main: "🎮",
          nonton: "🎬",
          aktivitas: "📌",
          lainnya: "💡",
        }[i.category] || "📌";
      out += `• [ID #${i.id}] ${catEmoji} *${i.title}*\n`;
    });
  } else {
    out += `\n🎉 Semua impian di daftar sudah tercapai! Hebat banget kamu ✨\n`;
  }

  if (completed.length > 0) {
    out += `\n✅ *Sudah Kesampaian:*\n`;
    completed.forEach((i) => {
      out += `• ~${i.title}~\n`;
    });
  }

  out += `\n💡 _Ketik '.wishlist centang <ID>' untuk mencentang, atau cukup chat santai (misal 'aku tadi abis main game...') nanti Aiko otomatis nyentang!_`;

  return out;
}

export function formatWishlistForPrompt(items: WishlistRecord[]): string {
  const pending = items.filter((i) => i.status === "pending").slice(0, 5);
  if (pending.length === 0) return "";

  const list = pending.map((i) => `- [${i.category}] "${i.title}" (ID #${i.id})`);

  return `\n\n=== WISHLIST / HAL YANG INGIN DILAKUKAN PENGGUNA ===
${list.join("\n")}
Pahami impian/keinginan pengguna di atas. Jika pengguna bercerita atau membahas hal terkait, responlah dengan antusias dan hangat.`;
}

