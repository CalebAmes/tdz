// Phones drop connections without saying so. Every socket is pinged regularly; one that did not
// answer the previous ping is terminated, which runs its normal close handling.
import type { WebSocket } from "ws";

const HEARTBEAT_MS = 30_000;

export type Heartbeat = { watch(ws: WebSocket): void; stop(): void };

export function createHeartbeat(intervalMs = HEARTBEAT_MS): Heartbeat {
  const answered = new Map<WebSocket, boolean>();
  const timer = setInterval(() => {
    for (const [ws, alive] of answered) {
      if (!alive) {
        ws.terminate();
        continue;
      }
      answered.set(ws, false);
      ws.ping();
    }
  }, intervalMs);
  timer.unref();

  return {
    watch(ws) {
      answered.set(ws, true);
      const alive = () => {
        if (answered.has(ws)) answered.set(ws, true);
      };
      ws.on("pong", alive);
      ws.on("message", alive); // anything received proves the connection works
      ws.on("close", () => answered.delete(ws));
    },
    stop() {
      clearInterval(timer);
      answered.clear();
    },
  };
}
