// /ws/events: the session list, the accounts and their usage, each pushed whole on connect and whenever it changes; the settings when they change.
import type { WebSocket } from "ws";
import type { EventsMessage } from "../../../shared/api.ts";
import type { Accounts } from "../accounts/index.ts";
import type { SettingsStore } from "../db/settings.ts";
import type { SessionManager } from "../sessions/manager.ts";
import type { UsageService } from "../usage/index.ts";

/** A subscriber this far behind is not reading; it is cut off and will get the full list when it reconnects. */
const MAX_BUFFERED_BYTES = 1024 * 1024;

export type EventsHub = { accept(ws: WebSocket): void; close(): void };

export function createEventsHub(manager: SessionManager, usage: UsageService, accounts: Accounts, settings: Pick<SettingsStore, "shown" | "onChange">): EventsHub {
  const sockets = new Set<WebSocket>();
  const sessionsMessage = () => JSON.stringify({ t: "sessions", sessions: manager.list() } satisfies EventsMessage);
  const usageMessage = () => JSON.stringify({ t: "usage", usage: usage.get() } satisfies EventsMessage);
  const accountsMessage = () => JSON.stringify({ t: "accounts", accounts: accounts.list() } satisfies EventsMessage);
  const settingsMessage = () => JSON.stringify({ t: "settings", settings: settings.shown() } satisfies EventsMessage);

  function broadcast(message: () => string) {
    if (sockets.size === 0) return;
    const text = message();
    for (const ws of sockets) {
      if (ws.bufferedAmount > MAX_BUFFERED_BYTES) ws.terminate();
      else ws.send(text);
    }
  }
  const unsubscribe = [manager.onChange(() => broadcast(sessionsMessage)), usage.onChange(() => broadcast(usageMessage)), accounts.onChange(() => broadcast(accountsMessage)), settings.onChange(() => broadcast(settingsMessage))];

  return {
    accept(ws) {
      sockets.add(ws);
      ws.on("close", () => {
        sockets.delete(ws);
        usage.pagesConnected(sockets.size);
      });
      ws.on("error", () => {}); // a close always follows
      ws.send(sessionsMessage());
      ws.send(usageMessage());
      ws.send(accountsMessage());
      usage.pagesConnected(sockets.size);
    },
    close() {
      for (const off of unsubscribe) off();
      for (const ws of sockets) ws.close(1001, "server shutting down");
      sockets.clear();
    },
  };
}
