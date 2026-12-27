// The WebSocket front door: the browser guard first, then routing by path.
import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer } from "ws";
import type { WebSocket } from "ws";
import type { Guard } from "../guard.ts";
import type { Heartbeat } from "./heartbeat.ts";

/** Clients send key presses, pastes and small JSON messages; nothing legitimate comes close to this. */
const MAX_MESSAGE_BYTES = 1024 * 1024;

export type WsRoutes = {
  events(ws: WebSocket): void;
  term(ws: WebSocket, sessionId: string): void;
};

function reject(socket: Duplex, status: number, text: string) {
  const body = JSON.stringify({ error: text });
  socket.end(`HTTP/1.1 ${status} ${status === 404 ? "Not Found" : status === 400 ? "Bad Request" : "Forbidden"}\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
  socket.destroy();
}

/** Handles every upgrade request on `server`. Returns a function that stops accepting. */
export function attachWebSockets(server: Server, guard: Guard, heartbeat: Heartbeat, routes: WsRoutes): () => void {
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });

  const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on("error", () => {}); // a client that vanishes mid-handshake must not crash the server
    // Security: nothing below runs for a request that is not from one of TDZ's own pages. A
    // WebSocket is not covered by the browser's same-origin rules, so this check is the only
    // thing between another site's script and a terminal on this machine.
    const verdict = guard.checkUpgrade(req);
    if (!verdict.ok) {
      guard.refused(req, verdict);
      return reject(socket, verdict.status, "refused");
    }

    let path: string;
    try {
      path = new URL(req.url ?? "", "http://tdz.invalid").pathname;
    } catch {
      return reject(socket, 400, "bad request");
    }
    const term = /^\/ws\/term\/([^/]+)$/.exec(path);
    if (path !== "/ws/events" && !term) return reject(socket, 404, "not found");

    wss.handleUpgrade(req, socket, head, (ws) => {
      heartbeat.watch(ws);
      if (term) routes.term(ws, term[1]!);
      else routes.events(ws);
    });
  };

  server.on("upgrade", onUpgrade);
  return () => {
    server.off("upgrade", onUpgrade);
    wss.close();
  };
}
