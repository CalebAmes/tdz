// The session host: node host/src/main.ts <sessionDir>
//
// One detached process per session. It owns the pseudo-terminal, so the TDZ server can be restarted
// at any time without touching the agent running in it. It logs the output, keeps the current screen
// in a headless emulator, and serves the unix socket described in protocol.ts.

import { constants as osConstants } from "node:os";
import { basename, join, resolve } from "node:path";
import { spawn as spawnPty } from "node-pty";
import type { IPty } from "node-pty";
import { steadyTitle } from "../../shared/titles.ts";
import { ClientHub, isSocketAnswering } from "./hub.ts";
import { writeJsonAtomic } from "./files.ts";
import { keepReadingAfterExit } from "./final-output.ts";
import { encodeFrame, encodeJsonFrame } from "./frames.ts";
import { commandProblem, readMeta } from "./meta.ts";
import { OutputLog } from "./output-log.ts";
import {
  FINAL_SNAPSHOT_FILE, H_OUTPUT, H_STATE, LOG_ROTATE_BYTES, STATE_FILE, STOP_STEP_MS,
} from "./protocol.ts";
import type { HostMeta, HostState } from "./protocol.ts";
import { Screen } from "./screen.ts";
import { TreeStopper } from "./stopper.ts";
import { userUmask } from "./user-umask.ts";
import type { StopMode } from "./stopper.ts";

// The screen is looked at (has it changed? what is its last line?) at most this often, and viewers
// are told when it has; state.json is rewritten at most this often. Both timers only run while
// there is something new.
const STATE_BROADCAST_MS = 1000;
const STATE_PERSIST_MS = 5000;

// Flow control. The pty is paused while the emulator or the disk is this far behind, so a command
// that prints faster than we can process is slowed down instead of filling memory.
const SCREEN_PAUSE_BYTES = 1024 * 1024;
const SCREEN_RESUME_BYTES = 128 * 1024;
const LOG_PAUSE_BYTES = 8 * 1024 * 1024;
const LOG_RESUME_BYTES = 1024 * 1024;

const MIN_COLS = 2;
const MAX_COLS = 500;
const MIN_ROWS = 1;
const MAX_ROWS = 300;

/** If something keeps the process alive after the session is over, leave anyway after this long. */
const EXIT_DEADLINE_MS = 5000;

/** The host's own diagnostics; the launcher points stderr at host.log. */
function report(message: string): void {
  process.stderr.write(`${new Date().toISOString()} ${message}\n`);
}

/** A positive integer from the environment (tests shorten timers and thresholds), else the default. */
function envNumber(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

function signalName(signal: number | undefined): string | null {
  if (!signal) return null;
  const found = Object.entries(osConstants.signals).find(([, value]) => value === signal);
  return found ? found[0] : `SIG${signal}`;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

async function runHost(sessionDir: string, meta: HostMeta): Promise<void> {
  const statePath = join(sessionDir, STATE_FILE);
  const state: HostState = {
    id: meta.id,
    hostPid: process.pid,
    childPid: null,
    status: "running",
    exitCode: null,
    signal: null,
    error: null,
    startedAt: new Date().toISOString(),
    exitedAt: null,
    lastOutputAt: null,
    lastLine: "",
    // `asking` is absent until the screen has been looked at: a host that has just started (a new
    // tmux client taking over a session, say) has nothing to say about it yet — and "not asking"
    // would be taken at its word.
    cols: clamp(meta.cols, MIN_COLS, MAX_COLS),
    rows: clamp(meta.rows, MIN_ROWS, MAX_ROWS),
  };
  const persistState = () => writeJsonAtomic(statePath, state);

  let pty: IPty | null = null;
  let stopper: TreeStopper | null = null;
  /** True from the moment the command has ended; the state only says "exited" once final.json exists. */
  let commandGone = false;
  let ptyPaused = false;
  /** Set when the command is ending and what it still printed is being collected: no more pausing. */
  let readingToTheEnd = false;
  let broadcastTimer: NodeJS.Timeout | null = null;
  let persistTimer: NodeJS.Timeout | null = null;

  const screen = new Screen(state.cols, state.rows, (reply) => {
    if (!commandGone) pty?.write(reply);
  }, meta.chrome);
  const log = new OutputLog(sessionDir, envNumber("TDZ_LOG_ROTATE_BYTES", LOG_ROTATE_BYTES), report);

  // lastOutputAt means "when the screen last changed", not "when bytes last arrived": a program
  // waiting at a dialog may repaint the same frame forever, and must still read as quiet.
  let lastChunkAt = 0;
  let outputSinceLook = false;
  let lastFingerprint: string | null = null;
  let lastTitle: string | null = null;

  /** Brings lastOutputAt, lastLine, asking and title up to date with the emulator; true if any of them changed. */
  function lookAtScreen(): boolean {
    let changed = false;
    if (outputSinceLook) {
      outputSinceLook = false;
      const fingerprint = screen.fingerprint();
      if (fingerprint !== lastFingerprint) {
        lastFingerprint = fingerprint;
        state.lastOutputAt = new Date(lastChunkAt).toISOString();
        changed = true;
      }
    }
    const lastLine = screen.lastLine();
    if (lastLine !== state.lastLine) {
      state.lastLine = lastLine;
      changed = true;
    }
    // A command that has ended asks nothing, whatever its last screen says.
    const asking = !commandGone && screen.asking();
    if (asking !== state.asking) {
      state.asking = asking;
      changed = true;
    }
    if (screen.title !== null && screen.title !== lastTitle) {
      lastTitle = screen.title;
      const title = steadyTitle(screen.title);
      if (title !== state.title) {
        state.title = title;
        changed = true;
      }
    }
    return changed;
  }

  const hub = new ClientHub(
    meta.socketPath,
    {
      hello: () => {
        state.lastLine = screen.lastLine();
        return state;
      },
      onInput: (data) => {
        if (!commandGone) pty?.write(data);
      },
      onResize: (cols, rows) => resize(cols, rows),
      onStop: (mode) => stop(mode),
      requestSnapshot: (deliver) => screen.whenParsed(() => deliver(screen.snapshot())),
    },
    report,
  );

  const broadcastState = () => hub.broadcast(encodeJsonFrame(H_STATE, state));

  /** The screen may have changed: look soon (not once per chunk), and tell viewers if it has. */
  function noteScreenChange(): void {
    broadcastTimer ??= setTimeout(() => {
      broadcastTimer = null;
      // Looking only makes sense once the emulator has parsed what has arrived so far.
      screen.whenParsed(() => {
        if (commandGone || !lookAtScreen()) return;
        broadcastState();
        schedulePersist();
      });
    }, STATE_BROADCAST_MS);
  }

  function schedulePersist(): void {
    persistTimer ??= setTimeout(() => {
      persistTimer = null;
      persistState();
    }, STATE_PERSIST_MS);
  }

  function applyFlowControl(): void {
    if (!pty || readingToTheEnd) return;
    if (!ptyPaused) {
      if (screen.pendingBytes > SCREEN_PAUSE_BYTES || log.pendingBytes > LOG_PAUSE_BYTES) {
        ptyPaused = true;
        pty.pause();
      }
    } else if (screen.pendingBytes <= SCREEN_RESUME_BYTES && log.pendingBytes <= LOG_RESUME_BYTES) {
      ptyPaused = false;
      pty.resume();
    }
  }

  function onOutput(chunk: Buffer): void {
    lastChunkAt = Date.now();
    outputSinceLook = true;
    // The very first output counts without waiting for a look at the screen.
    state.lastOutputAt ??= new Date(lastChunkAt).toISOString();
    log.append(chunk);
    screen.write(chunk);
    hub.broadcast(encodeFrame(H_OUTPUT, chunk));
    noteScreenChange();
    applyFlowControl();
  }

  function resize(cols: number, rows: number): void {
    if (commandGone || !pty) return;
    const nextCols = clamp(cols, MIN_COLS, MAX_COLS);
    const nextRows = clamp(rows, MIN_ROWS, MAX_ROWS);
    // Programs repaint everything on a resize, so an unchanged size must stay a no-op.
    if (nextCols === state.cols && nextRows === state.rows) return;
    try {
      pty.resize(nextCols, nextRows);
    } catch (err) {
      report(`cannot resize the terminal: ${String(err)}`);
      return;
    }
    screen.resize(nextCols, nextRows);
    state.cols = nextCols;
    state.rows = nextRows;
    broadcastState();
    schedulePersist();
    // The size goes out at once; lastLine follows when the emulator has re-wrapped or cut its lines.
    noteScreenChange();
  }

  function stop(mode: StopMode): void {
    if (!commandGone) stopper?.stop(mode);
  }

  /** The command has ended: record how, hand viewers the final state, and leave. */
  function onExit(exitCode: number, signal: number | undefined): void {
    commandGone = true;
    stopper?.commandExited();
    if (broadcastTimer) clearTimeout(broadcastTimer);
    if (persistTimer) clearTimeout(persistTimer);
    const exitedAt = new Date().toISOString();
    // The emulator parses asynchronously; the final screen exists only once it has caught up.
    screen.whenParsed(() => {
      finish(exitCode, signalName(signal), exitedAt).catch(fatal);
    });
  }

  async function finish(exitCode: number, signal: string | null, exitedAt: string): Promise<void> {
    writeJsonAtomic(join(sessionDir, FINAL_SNAPSHOT_FILE), screen.snapshot());
    lookAtScreen();
    await log.close();
    // Only now does anyone get to see "exited" (a connection made a moment ago was still greeted
    // with "running"): whoever sees it can rely on final.json and a complete output.log.
    state.status = "exited";
    state.signal = signal;
    state.exitCode = signal ? null : exitCode;
    state.exitedAt = exitedAt;
    persistState();
    broadcastState();
    await hub.close();
    screen.dispose();
    // The session is over for everyone else; a polite stop may still be working through processes
    // the command left behind.
    await stopper?.settled;
    // Nothing should be left to keep the process alive; the deadline makes sure of it.
    setTimeout(() => process.exit(0), EXIT_DEADLINE_MS).unref();
  }

  /** Something is broken in the host itself. Do not leave the command running unattended. */
  function fatal(err: unknown): void {
    report(`host failed: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
    stopper?.stop("now");
    try {
      if (state.status === "running") {
        state.status = "exited";
        state.exitedAt = new Date().toISOString();
      }
      state.error ??= `session host failed: ${err instanceof Error ? err.message : String(err)}`;
      persistState();
    } catch (writeErr) {
      report(`cannot write ${statePath}: ${String(writeErr)}`);
    }
    hub.removeSocketFile();
    process.exit(1);
  }

  process.on("uncaughtException", fatal);
  process.on("unhandledRejection", fatal);
  // A detached daemon: a closing terminal must not take it down.
  process.on("SIGHUP", () => {});
  // Asked to go away (shutdown, a person's kill): end the command first, then leave the normal way.
  // Asking twice means "now".
  let terminationRequests = 0;
  const onTerminate = () => {
    terminationRequests += 1;
    stop(terminationRequests === 1 ? "polite" : "now");
  };
  process.on("SIGTERM", onTerminate);
  process.on("SIGINT", onTerminate);

  // Starting over a live host would orphan its session; a socket file nobody answers on is just
  // left over from a host that was killed.
  if (await isSocketAnswering(meta.socketPath)) {
    report(`another host is already serving ${meta.socketPath}; not starting`);
    process.exit(1);
  }
  hub.removeSocketFile();

  const problem = commandProblem(meta);
  if (problem) {
    report(`cannot start the command: ${problem}`);
    state.status = "exited";
    state.error = problem;
    state.exitedAt = new Date().toISOString();
    persistState();
    return;
  }

  try {
    log.open();
    await hub.listen();
    startCommand();
  } catch (err) {
    fatal(err);
  }

  function startCommand(): void {
    // The command is forked inside this call, so it takes the umask of this moment: the person's
    // own, not the private one the host was started with (see user-umask.ts). The host goes back
    // to its own right after; nothing else runs in between.
    const forCommand = userUmask(process.env);
    const own = forCommand === null ? null : process.umask(forCommand);
    try {
      pty = spawnPty(meta.file, meta.args, {
        name: "xterm-256color",
        cols: state.cols,
        rows: state.rows,
        cwd: meta.cwd,
        env: meta.env,
        // Bytes, not strings: a multi-byte character split across two reads must reach the log, the
        // emulator and the viewers intact.
        encoding: null,
      });
    } finally {
      if (own !== null) process.umask(own);
    }
    state.childPid = pty.pid;
    stopper = new TreeStopper(pty.pid, report, envNumber("TDZ_STOP_STEP_MS", STOP_STEP_MS));
    screen.onDrain = applyFlowControl;
    log.onDrain = applyFlowControl;
    // With encoding null node-pty emits Buffers, whatever its typings say.
    pty.onData((chunk) => onOutput(chunk as unknown as Buffer));
    keepReadingAfterExit(pty, {
      onData: onOutput,
      onTakeover: () => {
        readingToTheEnd = true;
      },
    });
    pty.onExit(({ exitCode, signal }) => onExit(exitCode, signal));
    persistState();
    // A termination request that arrived while we were still starting.
    if (terminationRequests > 0) stop("polite");
  }
}

const sessionDirArg = process.argv[2];
if (!sessionDirArg) {
  process.stderr.write("usage: node host/src/main.ts <sessionDir>\n");
  process.exit(2);
}
const sessionDir = resolve(sessionDirArg);
const meta = readMeta(sessionDir);
if (meta instanceof Error) {
  report(meta.message);
  // Best effort, so that whoever launched us finds a reason next to the session.
  try {
    const failed: HostState = {
      id: basename(sessionDir), hostPid: process.pid, childPid: null, status: "exited", exitCode: null,
      signal: null, error: meta.message, startedAt: new Date().toISOString(),
      exitedAt: new Date().toISOString(), lastOutputAt: null, lastLine: "", cols: 0, rows: 0,
    };
    writeJsonAtomic(join(sessionDir, STATE_FILE), failed);
  } catch {
    // the directory itself is unusable; host.log has the message
  }
  process.exit(1);
}
await runHost(sessionDir, meta);
