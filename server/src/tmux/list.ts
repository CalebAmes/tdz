// Reading what tmux says about its sessions.
//
// Nothing tmux prints is trusted to be well-formed: a session's name and the folder of its pane are
// whatever somebody chose, line breaks included. So the list is asked for in two steps that cannot
// be confused. First the session ids alone ("$0", "$12" — tmux's own, nothing else on the line).
// Then, one call per id, that session's details: the whole answer belongs to that one session,
// whatever it contains, so a folder name cannot plant a row and a name cannot pose as another's.
// The id is also what every later command is aimed at — never a name (see index.ts).

export const IDS_FORMAT = "#{session_id}";
/**
 * The fields are told apart by what they cannot hold: a session name has no line break (tmux refuses
 * one; ":" and "." it only replaces before 3.7), a command name has no "/" and the folder is absolute.
 */
export const DETAILS_FORMAT = "#{session_id}:#{session_windows}:#{session_attached}:#{session_created}:#{session_activity}:#{session_name}\n#{pane_current_command}:#{pane_current_path}";

/** A tmux session as tmux describes it (see TmuxSession in shared/api.ts for the fields). */
export type ListedSession = { id: string; name: string; windows: number; clients: number; createdAt: string; activityAt: string; cwd: string; command: string };

export const SESSION_ID = /^\$\d{1,9}$/;
export const PANE_ID = /^%\d{1,9}$/;

/** The ids in the answer to list-sessions -F IDS_FORMAT; lines that are not an id are not sessions. */
export function parseIds(text: string): string[] {
  return [...new Set(text.split("\n").map((line) => line.replace(/\r$/, "")).filter((line) => SESSION_ID.test(line)))];
}

/** Seconds since 1970 as tmux prints them → ISO; a number no date can hold reads as "unknown" (1970) rather than breaking the list. */
function isoOfSeconds(seconds: string): string {
  const date = new Date(Number(seconds) * 1000);
  return Number.isNaN(date.getTime()) ? new Date(0).toISOString() : date.toISOString();
}

const DETAILS = /^(\$\d+):(\d+):(\d+):(\d+):(\d+):([^\n]+)\n([\s\S]*?):(\/[\s\S]*|)$/;

/** One session from the answer to display-message -p -t <id> DETAILS_FORMAT; null when it is not about that session or does not fit. */
export function parseDetails(id: string, text: string): ListedSession | null {
  const match = DETAILS.exec(text.replace(/\r?\n$/, ""));
  if (!match || match[1] !== id) return null;
  const [, , windows, clients, created, activity, name, command, cwd] = match as unknown as string[];
  return { id, name: name!, windows: Number(windows), clients: Number(clients), createdAt: isoOfSeconds(created!), activityAt: isoOfSeconds(activity!), cwd: cwd!, command: command! };
}

/** A session's panes from list-panes -F PANES_FORMAT: the process tmux started in each, and whether it is the one the session shows. */
export const PANES_FORMAT = "#{pane_pid} #{pane_id} #{window_active}#{pane_active}";
export type Pane = { pid: number; id: string; showing: boolean };

export function parsePanes(text: string): Pane[] {
  return text.split("\n").flatMap((line) => {
    const match = /^(\d{1,9}) (%\d{1,9}) ([01])([01])\r?$/.exec(line);
    return match && Number(match[1]) > 1 ? [{ pid: Number(match[1]), id: match[2]!, showing: match[3] === "1" && match[4] === "1" }] : [];
  });
}

/** Each tmux client from list-clients -F CLIENTS_FORMAT: its process, the pane it shows, and whether the program in that pane asked for bracketed paste (null: a tmux that does not know the flag prints nothing for it). */
export const CLIENTS_FORMAT = "#{client_pid} #{pane_id} #{bracket_paste_flag}";
export type Client = { pid: number; pane: string; bracketedPaste: boolean | null };

export function parseClients(text: string): Client[] {
  return text.split("\n").flatMap((line) => {
    const match = /^(\d{1,9}) (%\d{1,9}) ([01]?)\r?$/.exec(line);
    return match ? [{ pid: Number(match[1]), pane: match[2]!, bracketedPaste: match[3] === "" ? null : match[3] === "1" }] : [];
  });
}

/** The pane each client shows, from list-clients -F PANES_SHOWN_FORMAT: its running command, its folder and its title. */
export type ShownPane = { command: string; folder: string; title: string };
/** Many clients in one answer, and a folder's name can hold a line break: so its length comes first. (A title holds none: tmux takes none.) */
export const PANES_SHOWN_FORMAT = "#{client_pid} #{n:pane_current_path}:#{pane_current_path}:#{pane_current_command}:#{pane_title}";

/** By the client's process. What does not fit is left out. */
export function parsePanesShown(text: string): Map<number, ShownPane> {
  const panes = new Map<number, ShownPane>();
  const bytes = Buffer.from(text); // tmux counts bytes
  const lineFrom = (at: number) => {
    const end = bytes.indexOf(10, at);
    return bytes.toString("utf8", at, end < 0 ? bytes.length : end);
  };
  for (let at = 0; at < bytes.length; ) {
    const head = /^(\d{1,9}) (\d{1,6}):/.exec(lineFrom(at));
    const folderAt = at + (head?.[0].length ?? 0);
    const rest = head ? lineFrom(folderAt + Number(head[2])) : "";
    const tail = /^:([^:]*):(.*?)\r?$/.exec(rest);
    if (head && tail) {
      panes.set(Number(head[1]), { folder: bytes.toString("utf8", folderAt, folderAt + Number(head[2])), command: tail[1]!, title: tail[2]! });
      at = folderAt + Number(head[2]) + Buffer.byteLength(rest) + 1;
    } else at += Buffer.byteLength(lineFrom(at)) + 1;
  }
  return panes;
}
