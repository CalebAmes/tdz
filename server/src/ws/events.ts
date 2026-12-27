// /ws/events — the session list, pushed whole on connect and whenever it changes.
import type { WebSocket } from "ws";
import type { EventsMessage } from "../../../shared/api.ts";
import type { SessionManager } from "../sessions/manager.ts";

/** A subscriber this far behind is not reading; it is cut off and will get the full list when it reconnects. */
const MAX_BUFFERED_BYTES = 1024 * 1024;

export type EventsHub = { accept(ws: WebSocket): void; close(): void };

export function createEventsHub(manager: SessionManager): EventsHub {
  const sockets = new Set<WebSocket>();
  const message = () => JSON.stringify({ t: "sessions", sessions: manager.list() } satisfies EventsMessage);

  const unsubscribe = manager.onChange(() => {
    if (sockets.size === 0) return;
    const text = message();
    for (const ws of sockets) {
      if (ws.bufferedAmount > MAX_BUFFERED_BYTES) ws.terminate();
      else ws.send(text);
    }
  });

  return {
    accept(ws) {
      sockets.add(ws);
      ws.on("close", () => sockets.delete(ws));
      ws.on("error", () => {}); // a close always follows
      ws.send(message());
    },
    close() {
      unsubscribe();
      for (const ws of sockets) ws.close(1001, "server shutting down");
      sockets.clear();
    },
  };
}
