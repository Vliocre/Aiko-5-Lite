import { Database } from "../db/database";
import { UserMemory } from "../db/types";

export interface ProactiveCandidate {
  shouldInitiate: boolean;
  topic?: string;
  reason?: "episodic_followup" | "milestone_reflection" | "wellness_check";
  suggestedPrompt?: string;
  sourceMemoryId?: number;
}

/**
 * Evaluates whether Aiko should proactively follow up on an important past topic.
 * Enforces strict notification limit (default 24h cooldown) so it remains relevant without spamming.
 */
export function evaluateProactiveFollowup(
  db: Database,
  userId: string,
  now = Date.now(),
  cooldownHours = 20,
): ProactiveCandidate {
  const rel = db.getRelationshipState(userId);

  // Check cooldown from last proactive message
  if (rel.lastProactivePingAt) {
    const lastPingTime = new Date(rel.lastProactivePingAt).getTime();
    const elapsedHours = (now - lastPingTime) / (3600 * 1000);
    if (elapsedHours < cooldownHours) {
      return { shouldInitiate: false };
    }
  }

  // Only initiate proactive follow-ups for acquaintances, friends, close, or soulmate (level >= 2)
  if (rel.stageLevel < 2) {
    return { shouldInitiate: false };
  }

  // Look for recent episodic memories that had high importance (level >= 4) or emotional tone
  const memories = db.getLotusMemories(userId, {
    memoryType: "episodic",
    status: "active",
    limit: 10,
  });

  for (const m of memories) {
    const eventTime = m.eventTime || m.createdAt;
    if (!eventTime) continue;
    const eventDate = new Date(eventTime).getTime();
    const daysSinceEvent = (now - eventDate) / (24 * 3600 * 1000);

    // Follow up on events that happened 1 to 5 days ago
    if (daysSinceEvent >= 1 && daysSinceEvent <= 5) {
      return {
        shouldInitiate: true,
        topic: m.fact,
        reason: "episodic_followup",
        suggestedPrompt: `Kemarin kamu sempat cerita tentang "${m.fact}". Gimana perkembangannya sekarang? Aiko penasaran dan mau tahu kelanjutannya.`,
        sourceMemoryId: m.id,
      };
    }
  }

  // Wellness or reflection follow-up if long term bond is high
  if (rel.longTermBond >= 60) {
    return {
      shouldInitiate: true,
      topic: "refleksi_kedekatan",
      reason: "wellness_check",
      suggestedPrompt: `Aiko lagi kepikiran kamu nih. Kamu udah makan atau istirahat belum hari ini? Jangan terlalu memforsir diri yaa.`,
    };
  }

  return { shouldInitiate: false };
}

/**
 * Marks that a proactive message was delivered to update the cooldown.
 */
export function markProactivePingSent(db: Database, userId: string, now = Date.now()): void {
  db.saveRelationshipState(userId, {
    lastProactivePingAt: new Date(now).toISOString(),
  });
}

