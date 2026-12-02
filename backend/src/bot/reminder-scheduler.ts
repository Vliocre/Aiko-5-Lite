import { WASocket } from "@whiskeysockets/baileys";
import { Database } from "../db/database";
import { ReminderRecord } from "../db/types";

export class ReminderScheduler {
  private inFlight = false;

  constructor(
    private db: Database,
    private getSock: () => WASocket | null,
    private broadcast?: (event: string, data: unknown) => void,
  ) {}

  public async tick(now = Date.now()): Promise<number> {
    if (this.inFlight) return 0;
    this.inFlight = true;
    try {
      const sock = this.getSock();
      if (!sock) return 0;

      const dueReminders = this.db.getDueReminders(now);
      if (!dueReminders.length) return 0;

      let processed = 0;
      for (const reminder of dueReminders) {
        try {
          await this.sendReminder(sock, reminder);
          this.db.markReminderCompleted(reminder.id);
          processed++;
          this.broadcast?.("reminder_triggered", {
            id: reminder.id,
            userId: reminder.userId,
            message: reminder.message,
          });
        } catch (err) {
          console.error(
            `[Reminder] Failed to send reminder #${reminder.id}:`,
            err instanceof Error ? err.message : err,
          );
        }
      }

      return processed;
    } finally {
      this.inFlight = false;
    }
  }

  private async sendReminder(
    sock: WASocket,
    reminder: ReminderRecord,
  ): Promise<void> {
    const isGroup = reminder.targetChatId.endsWith("@g.us");
    const userMention = isGroup ? `@${reminder.userId.split("@")[0]}` : "";

    const text = `⏰ *Pengingat dari Aiko!*

${userMention ? `${userMention} ` : ""}Waktunya tiba untuk:
*"${reminder.message}"*

Jangan sampai kelupaan ya! 🌸`;

    await sock.sendMessage(reminder.targetChatId, {
      text,
      mentions: isGroup ? [reminder.userId] : undefined,
    });

    // Save reminder to conversation history so AI context remembers what was reminded
    this.db.saveConversation(reminder.targetChatId, null, text);
  }
}

