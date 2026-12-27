// What a notification about a session says. One wording for both channels — the browser's own
// notifications (made by the app while its tab is in the background) and Web Push messages (made by
// the server) — and one tag per session, so that a device that gets both shows one, not two.
//
// Imported by the server and the web app: no dependencies, erasable TypeScript only.
import type { Session } from "./api.ts";

/** The events Settings.notify chooses between. */
export type NoticeEvent = "needs-input" | "turn-done" | "exited";

export type Notice = {
  title: string;
  body: string;
  /** A later notice with the same tag replaces the earlier one. */
  tag: string;
  /** Where a tap leads, as a path inside the app. */
  url: string;
};

/** What a push message carries: the notice, and which session it is about ("" for the test message). */
export type PushPayload = Notice & { sessionId: string };

export const TEST_NOTICE: Notice = { title: "TDZ", body: "Test — notifications reach this device.", tag: "tdz-test", url: "/system" };

type NoticeSession = Pick<Session, "id" | "name" | "status" | "exitCode" | "signal" | "attention">;

/** How a session ended, in a word or two. */
function endedBody(session: NoticeSession): string {
  if (session.status === "lost") return "Lost — its host vanished.";
  if (session.signal === "SIGKILL") return "Killed.";
  if (session.signal) return "Stopped.";
  return session.exitCode === null || session.exitCode === 0 ? "Finished." : `Failed — EXIT ${session.exitCode}`;
}

export function noticeFor(session: NoticeSession, event: NoticeEvent): Notice {
  const message = session.attention?.kind === event ? session.attention.message : "";
  const text: Record<NoticeEvent, () => [title: string, body: string]> = {
    "needs-input": () => [`${session.name} needs you`, message || "It is asking something."],
    "turn-done": () => [`${session.name} — your turn`, message || "It finished its turn."],
    exited: () => [`${session.name} ended`, endedBody(session)],
  };
  const [title, body] = text[event]();
  return { title, body, tag: `tdz-${session.id}`, url: `/sessions/${session.id}` };
}
