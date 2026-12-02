import { jidNormalizedUser } from "@whiskeysockets/baileys";
import type { WASocket } from "@whiskeysockets/baileys";
import { WAConnection } from "./connection";
import { ownerJid } from "./owner";

export const ownerStatusConnection = new WAConnection("auth_info_baileys_owner_status", true);

export function ownerStatusSocket(): WASocket | null {
  const socket = ownerStatusConnection.getSock();
  if (!ownerStatusConnection.isConnected || !socket?.user?.id) return null;
  return jidNormalizedUser(socket.user.id) === ownerJid() ? socket : null;
}

ownerStatusConnection.eventEmitter.on("connected", () => {
  if (!ownerStatusSocket()) {
    console.error("[Owner Status] Nomor yang ditautkan berbeda dari OWNER_NUMBER.");
    ownerStatusConnection.stop();
  }
});
