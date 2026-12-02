import { Database } from "../db/database";
import { ExpressionType } from "../db/types";

export const DEFAULT_FEATURES = {
  aiChat: true,
  privateChat: true,
  sticker: true,
  moderation: true,
  autonomousMood: true,
  mediaUnderstanding: true,
};
export type Features = typeof DEFAULT_FEATURES;

export function features(db: Database): Features {
  return {
    ...DEFAULT_FEATURES,
    ...db.getSetting<Partial<Features>>("features", {}),
  };
}

export function emotionTick(
  db: Database,
  now = Date.now(),
  random = Math.random,
): boolean {
  const last = db.getSetting("emotionTickAt", 0);
  if (!last) {
    db.setSetting("emotionTickAt", now);
    return false;
  }
  if (now - last < 15 * 60 * 1000) return false;
  db.setSetting("emotionTickAt", now);
  if (!features(db).autonomousMood) return false;
  const hours = Math.min(8, (now - last) / 3600000);
  const current = db.getMoodState();
  const hour = Number(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Jakarta",
      hour: "2-digit",
      hourCycle: "h23",
    }).format(now),
  );
  const resting = hour >= 22 || hour < 7;
  const drift = Math.round((10 - current.mood) * Math.min(0.5, hours * 0.2));
  const mood = current.mood + drift + Math.floor(random() * 5) - 2;
  const energy = current.energy + Math.round(hours * (resting ? 12 : -2));
  const expression: ExpressionType =
    energy < 25
      ? "neutral"
      : mood < -15
        ? "pout"
        : mood > 20
          ? "happy"
          : "neutral";
  db.updateMoodState({ mood, energy, expression });
  db.recordMood(
    resting
      ? "Istirahat malam: energi pulih"
      : "Perubahan suasana hati seiring waktu",
  );
  return true;
}
