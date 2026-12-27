// How a session whose terminal was a tmux client really ended. The client going away says little:
// it exits the same way whether the person detached, TDZ's host died, or everything in the tmux
// session finished.
import { detachedLine, readExitStatus, readFinalScreen } from "./launch.ts";

export type ClientEnd = { status: "exited" | "lost"; exitCode: number | null; signal: string | null };
/** `lastLine` null: what the host's screen showed last stands. `detached`: it has not ended at all — only TDZ's view of it has. */
export type TmuxEnding = ClientEnd & { lastLine: string | null; detached: boolean };

export type EndingFacts = {
  name: string;
  role: "attach" | "launch";
  /** Does the tmux session still exist? null: nothing could say. */
  alive: boolean | null;
  /** The session's own directory (where a session TDZ started leaves its exit status and last screen). */
  sessionDir: string;
  /** How TDZ itself was asked to stop this session, if it was. */
  stopped: "polite" | "now" | null;
};

export function tmuxEnding(facts: EndingFacts, client: ClientEnd): TmuxEnding {
  const detached = (why?: string): TmuxEnding => ({ status: "exited", exitCode: null, signal: null, lastLine: detachedLine(facts.name, why), detached: true });
  // (for a session that only attached, STOP means just that: letting go)
  if (facts.alive === true) return detached(facts.stopped !== null && facts.role === "launch" ? "stopping it did not end it" : undefined);
  if (facts.role === "attach") return { ...client, lastLine: null, detached: false };
  // A session TDZ started. The run script writes the exit status only when the command has ended.
  const code = readExitStatus(facts.sessionDir);
  // Nothing says it is over — tmux did not answer and there is no exit status: it is not declared
  // dead, and after a STOP it is not declared stopped either.
  if (facts.alive === null && code === null) return detached(facts.stopped === null ? "tmux did not answer" : "could not confirm that it stopped: tmux did not answer");
  // Its last words are what its pane showed when it ended (saved by the run script, or by TDZ when
  // it stopped the session) — the client's own last screen only says "[exited]".
  const lastLine = readFinalScreen(facts.sessionDir)?.lastLine || null;
  // Stopped by TDZ itself: it ended by TDZ's hang-up or kill, and reads as stopped — whatever
  // status a shell managed to report while its terminal was taken away.
  if (facts.stopped !== null) return { status: "exited", exitCode: null, signal: facts.stopped === "now" ? "SIGKILL" : "SIGHUP", lastLine, detached: false };
  if (code !== null) return { status: "exited", exitCode: code, signal: null, lastLine, detached: false };
  // Gone without a trace of how: with its host as well, that is a lost session; otherwise it is over, code unknown.
  return client.status === "lost" ? { ...client, lastLine, detached: false } : { status: "exited", exitCode: null, signal: null, lastLine, detached: false };
}
