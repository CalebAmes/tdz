// What a notification about a session says. One wording for both channels — the browser's own
// notifications (made by the app while its tab is in the background) and Web Push messages (made by
// the server) — and one tag per session, so that a device that gets both shows one, not two.
//
// Imported by the server and the web app: no dependencies outside this folder, erasable TypeScript only.
import type { Session } from "./api.ts";
import { sessionByline, sessionName } from "./session-name.ts";
import type { NamedSession } from "./session-name.ts";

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

/** What a push message carries: the notice, which session it is about ("" for the test message), and where the chosen theme's icons are. */
export type PushPayload = Notice & { sessionId: string; icons?: string };

export const TEST_NOTICE: Notice = { title: "TDZ", body: "Test — notifications reach this device.", tag: "tdz-test", url: "/system" };

type NoticeSession = Pick<Session, "id" | "status" | "exitCode" | "signal" | "attention"> & NamedSession;

/** How a session ended, in a word or two. */
function endedBody(session: NoticeSession): string {
  if (session.status === "lost") return "Lost — its host vanished.";
  if (session.signal === "SIGKILL") return "Killed.";
  if (session.signal) return "Stopped.";
  return session.exitCode === null || session.exitCode === 0 ? "Finished." : `Failed — EXIT ${session.exitCode}`;
}

export function noticeFor(session: NoticeSession, event: NoticeEvent): Notice {
  const message = session.attention?.kind === event ? session.attention.message : "";
  const name = sessionName(session);
  const byline = sessionByline(session);
  const text: Record<NoticeEvent, () => [title: string, body: string]> = {
    "needs-input": () => [`${name} needs you`, message || "It is asking something."],
    "turn-done": () => [`${name} — your turn`, message || "It finished its turn."],
    exited: () => [`${name} ended`, endedBody(session)],
  };
  const [title, body] = text[event]();
  // called by its title, it says in the body which agent it is, and where
  return { title, body: byline === null ? body : `${byline}: ${body}`, tag: `tdz-${session.id}`, url: `/sessions/${session.id}` };
}
