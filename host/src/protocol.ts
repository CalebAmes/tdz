// The contract between the TDZ server and a session host.
//
// A session host is one small detached process per session. It owns the pseudo-terminal, appends
// everything the command prints to a log, keeps the current screen in a headless terminal emulator,
// and serves a unix socket. The TDZ server is only a client of that socket, so restarting the server
// never touches running sessions.
//
// Types and constants only (erasable TypeScript, no runtime imports).

// ---- Files in a session directory: <dataDir>/sessions/<id>/ -------------------------------------
export const META_FILE = "meta.json"; // written by the server before it launches the host
export const STATE_FILE = "state.json"; // written by the host (atomically: temp file + rename)
export const LOG_FILE = "output.log"; // raw terminal output, appended by the host
export const LOG_FILE_OLD = "output.log.1"; // previous chunk after rotation
export const FINAL_SNAPSHOT_FILE = "final.json"; // Snapshot written by the host when the command exits
export const HOST_LOG_FILE = "host.log"; // the host's own diagnostics (stderr)
export const SOCKET_FILE = "host.sock"; // default socket name (see HostMeta.socketPath)

/** Rotate output.log when it grows past this many bytes. */
export const LOG_ROTATE_BYTES = 16 * 1024 * 1024;
/** Lines of scrollback the host's emulator keeps (and includes in snapshots). */
export const SCROLLBACK_LINES = 2000;

/** What to run. Written by the server. */
export type HostMeta = {
  id: string;
  /** Program and arguments, already resolved by the server (e.g. ["/bin/zsh","-l","-i","-c","claude -r"]). */
  file: string;
  args: string[];
  cwd: string;
  /** Complete environment for the command. */
  env: Record<string, string>;
  cols: number;
  rows: number;
  /** Rows at the top/bottom of the screen that belong to a wrapper around the command (tmux's status line), not to the command:
   *  left out of lastLine, of the "screen changed" clock and of the question watching. Absent = none. */
  chrome?: { top: number; bottom: number };
  /** Absolute path of the unix socket to listen on. Normally <dir>/host.sock; the server picks a shorter
   *  path under the system temp dir when that would exceed the OS limit (about 100 bytes on macOS). */
  socketPath: string;
};

/** What the host reports about itself. Also the content of state.json. */
export type HostState = {
  id: string;
  /** The host process. */
  hostPid: number;
  /** The command's process (also its process-group id). Null if it could not be started. */
  childPid: number | null;
  status: "running" | "exited";
  exitCode: number | null;
  /** Signal name if the command was killed by a signal, e.g. "SIGKILL". */
  signal: string | null;
  /** Set when the command could not be started at all. */
  error: string | null;
  startedAt: string; // ISO
  exitedAt: string | null; // ISO
  /** When the visible screen last changed (ISO, about one-second resolution). Identical repaints do not count. */
  lastOutputAt: string | null;
  /** Last non-empty screen line, plain text, trimmed, at most 200 chars. */
  lastLine: string;
  /** True while the bottom of the screen shows one of the known "the agent is asking something" wordings (shared/asking.ts).
   *  Checked at the same once-a-second look that computes lastLine. Absent until the host has looked at its screen for the
   *  first time, and from hosts started before this existed: no statement either way. */
  asking?: boolean;
  /** The terminal title the program set (OSC 0 or 2), made steady (shared/titles.ts: one line, bounded, a moving mark in front
   *  always the same); "" when it took it away. Read at the same once-a-second look. Absent until the program sets one, and from
   *  hosts started before this existed. The title of a tmux client is not the title of what runs in tmux. */
  title?: string;
  cols: number;
  rows: number;
};

export type Snapshot = {
  cols: number;
  rows: number;
  /** Escape-sequence string that reproduces screen + scrollback when written to a freshly reset terminal of this size. */
  data: string;
};

// ---- Socket framing -----------------------------------------------------------------------------
// Both directions: [1 byte type][4 bytes big-endian payload length][payload].
// Payload is raw bytes for INPUT/OUTPUT and UTF-8 JSON for everything else.
export const FRAME_HEADER_BYTES = 5;
export const MAX_FRAME_BYTES = 32 * 1024 * 1024;

/** Server → host. */
export const C_INPUT = 0x69; // 'i'  raw bytes to write to the terminal
export const C_RESIZE = 0x72; // 'r'  JSON { cols, rows }
export const C_SNAPSHOT = 0x73; // 's'  JSON { req: number }  → host answers H_SNAPSHOT with the same req
export const C_STOP = 0x6b; // 'k'  JSON { mode: "polite" | "now" }
//   polite: SIGHUP to the command's process group, SIGTERM after STOP_STEP_MS, SIGKILL after another STOP_STEP_MS
//   now:    SIGKILL to the process group immediately
export const STOP_STEP_MS = 3000;

/** Host → server. */
export const H_HELLO = 0x68; // 'h'  JSON HostState — first frame on every connection
export const H_OUTPUT = 0x6f; // 'o'  raw terminal bytes
export const H_SNAPSHOT = 0x53; // 'S'  JSON { req: number } & Snapshot
export const H_STATE = 0x74; // 't'  JSON HostState — on resize, exit, and at most once a second while lastOutputAt/lastLine/title change
//
// Ordering guarantee the server relies on: on one connection, an H_SNAPSHOT reflects exactly the
// H_OUTPUT frames sent before it on that connection's stream position and none sent after it — i.e. a
// viewer that applies the snapshot and then every H_OUTPUT that follows it sees a correct screen.
// (The host holds back that connection's output between receiving C_SNAPSHOT and sending H_SNAPSHOT.)
//
// Exit: when the command ends the host flushes the emulator, writes final.json and state.json, sends
// H_STATE (status "exited") to every connection, then closes the sockets and exits. A server that finds
// no socket reads state.json / final.json instead.
