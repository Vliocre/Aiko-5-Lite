import http from "node:http";
import express from "express";
import { WebSocketServer } from "ws";
import { Database } from "../db/database";
import { WAConnection } from "../bot/connection";
import { setupAPI } from "./routes";

export function createApiServer(db: Database, wa: WAConnection, authorized: (header?: string) => boolean) {
  const app = express();
  const server = http.createServer(app);
  const wss = new WebSocketServer({
    server, path: "/api/ws", maxPayload: 4096, perMessageDeflate: false,
    verifyClient: ({ req }: { req: http.IncomingMessage }) => authorized(req.headers.authorization),
  });
  const { broadcast } = setupAPI(app, db, wa, authorized, wss);
  return { server, wss, broadcast };
}
