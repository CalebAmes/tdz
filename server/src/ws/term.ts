// /ws/term/:id — one browser terminal attached to one session.
//
// Every viewer gets a host connection of its own. The host guarantees, per connection, that a
// snapshot and the output after it fit together exactly, so a viewer is simply: one snapshot,
// then that connection's output, forwarded as is. Viewers cannot disturb each other or the session.
//
// A terminal its page keeps in the background ("background" / "front", see shared/api.ts) is no
// viewer meanwhile, and its output is held back here: a page need not parse what nobody sees, and
// a busy session in the background would slow down typing in the one on screen.
import type { RawData, WebSocket } from "ws";
import { WS_CLOSE_UNKNOWN_SESSION } from "../../../shared/api.ts";
import type { Session, TermServerMessage } from "../../../shared/api.ts";
import { ApiFailure } from "../errors.ts";
import type { HostLink, HostState } from "../sessions/host.ts";
import { clampCols, clampRows } from "../sessions/manager.ts";
import type { SessionManager } from "../sessions/manager.ts";

export type TermHubOptions = {
  /** A viewer with more than this many bytes waiting to be sent stops receiving the stream… */
  highWaterBytes?: number;
  /** …until it has caught up to this, when it gets a fresh snapshot and the stream again. */
  lowWaterBytes?: number;
  /** Output held back for a terminal in the background. More than this is dropped, and it gets a fresh snapshot when it is back in front. */
  missedBytes?: number;
  /** Told about every chunk of input a browser sends to a live session (typing answers "the agent needs you"). */
  onInput?: (sessionId: string, chunk: Buffer) => void;
  log?: (message: string) => void;
};

const HIGH_WATER_BYTES = 4 * 1024 * 1024;
const LOW_WATER_BYTES = 256 * 1024;
const DRAIN_CHECK_MS = 100;
/** About what a snapshot with a long scrollback weighs: beyond that, replaying the output costs the page more than a new screen. */
const MISSED_BYTES = 256 * 1024;

type Viewer = {
  ws: WebSocket;
  sessionId: string;
  link: HostLink | null;
  /** True while what was sent to the browser adds up to the current screen (a snapshot, then all output since); in the background, together with `missed`. */
  synced: boolean;
  /** Set while the terminal is in the background: the output it has not been sent. */
  missed: { chunks: Buffer[]; bytes: number } | null;
  /** The size this viewer was last told. */
  cols: number;
  rows: number;
  /** The command's exit as reported by the host, once it happened. */
  exit: { exitCode: number | null; signal: string | null } | null;
  /** "exit" has been sent; nothing more will follow. */
  done: boolean;
  /** A resize the browser asked for before its host connection was up. */
  wantedSize: { cols: number; rows: number } | null;
  /** Keys typed before the host connection was up (e.g. right after a server restart); sent once it is. Bounded.
   *  A number in the queue is a "mark" id to answer once everything before it has been handed over. */
  pendingInput: (Buffer | number)[];
  pendingBytes: number;
  drainTimer: NodeJS.Timeout | null;
};

/** Input held for a viewer whose host connection is still being made. More than this is dropped. */
const MAX_PENDING_INPUT_BYTES = 256 * 1024;

export type TermHub = { accept(ws: WebSocket, sessionId: string): void; close(): void };

export function createTermHub(manager: SessionManager, options: TermHubOptions = {}): TermHub {
  const highWater = options.highWaterBytes ?? HIGH_WATER_BYTES;
  const lowWater = options.lowWaterBytes ?? LOW_WATER_BYTES;
  const maxMissed = options.missedBytes ?? MISSED_BYTES;
  const log = options.log ?? (() => {});
  const viewers = new Map<string, Set<Viewer>>();
  /** Per session, the viewer whose resize request was the most recent: the size is "theirs". */
  const sizeOwner = new Map<string, Viewer>();

  const isOpen = (viewer: Viewer) => viewer.ws.readyState === viewer.ws.OPEN;
  function send(viewer: Viewer, message: TermServerMessage) {
    if (isOpen(viewer)) viewer.ws.send(JSON.stringify(message));
  }

  function sendSnapshot(viewer: Viewer, snapshot: { cols: number; rows: number; data: string }, session: Session) {
    send(viewer, { t: "snapshot", cols: snapshot.cols, rows: snapshot.rows, data: snapshot.data, session, background: true });
    viewer.cols = snapshot.cols;
    viewer.rows = snapshot.rows;
  }

  /** Asks the host for the screen; from the moment it is sent, output is forwarded again. In the background that waits for "front". */
  function sync(viewer: Viewer) {
    if (viewer.missed) return;
    viewer.link?.snapshot((snapshot) => {
      const session = manager.find(viewer.sessionId);
      if (!session || viewer.done) return;
      sendSnapshot(viewer, snapshot, session);
      viewer.synced = true;
    });
  }

  /** What the browser has is no longer the current screen, nor on the way to it: it needs a snapshot. */
  function outOfSync(viewer: Viewer) {
    viewer.synced = false;
    if (viewer.missed) viewer.missed = { chunks: [], bytes: 0 };
  }

  function sendMissed(viewer: Viewer) {
    if (!viewer.missed) return;
    if (isOpen(viewer)) for (const chunk of viewer.missed.chunks) viewer.ws.send(chunk, { binary: true });
    viewer.missed = { chunks: [], bytes: 0 };
  }

  /** The session is over for this viewer: the last screen (unless the browser already shows it), then "exit". */
  function finish(viewer: Viewer) {
    if (viewer.done) return;
    const session = manager.find(viewer.sessionId);
    if (!session) return viewer.ws.close(WS_CLOSE_UNKNOWN_SESSION, "unknown session");
    // Our own host connection may report the exit a moment before the manager's does; don't send a record that contradicts it.
    const exit = viewer.exit ?? { exitCode: session.exitCode, signal: session.signal };
    sendMissed(viewer); // (nothing, when not synced)
    if (!viewer.synced) {
      const last = manager.finalSnapshot(session.id) ?? { cols: session.cols, rows: session.rows, data: "" };
      const ended: Session = session.status === "starting" || session.status === "running" ? { ...session, status: "exited", ...exit } : session;
      sendSnapshot(viewer, last, ended);
    }
    send(viewer, { t: "exit", ...exit });
    viewer.done = true;
    viewer.synced = false;
    const link = viewer.link;
    viewer.link = null;
    link?.close();
  }

  function onOutput(viewer: Viewer, chunk: Buffer) {
    if (!viewer.synced || !isOpen(viewer)) return;
    if (viewer.missed) {
      viewer.missed.chunks.push(chunk);
      viewer.missed.bytes += chunk.length;
      if (viewer.missed.bytes > maxMissed) outOfSync(viewer);
      return;
    }
    if (viewer.ws.bufferedAmount <= highWater) return viewer.ws.send(chunk, { binary: true });
    // The browser is not keeping up (slow phone, huge output). Queueing without bound would eat
    // the server's memory, so this viewer skips ahead: drop its stream now, resend the screen
    // once it has caught up. Nobody else is affected.
    viewer.synced = false;
    viewer.drainTimer = setInterval(() => {
      if (isOpen(viewer) && viewer.ws.bufferedAmount > lowWater) return;
      clearInterval(viewer.drainTimer!);
      viewer.drainTimer = null;
      if (!isOpen(viewer)) return;
      if (viewer.exit) finish(viewer);
      else if (viewer.link) sync(viewer);
      // (no link and no exit: the session's host is being asked for again — see attach(), which sends the screen or the end)
    }, DRAIN_CHECK_MS);
  }

  function onState(viewer: Viewer, state: HostState) {
    if (state.status === "exited") {
      // (Or Claude was closed to be opened again in another account: then too the manager has the new host, in a moment.)
      // For a session that lives in tmux the end of this host is only the end of one tmux client,
      // and says nothing true about the session: its exit code is the client's (0, also after a
      // STOP), its last screen "[exited]". The manager is asked again, and answers with the
      // session's new host — or with its real end: then finish() sends the pane's last screen
      // (the browser's is not it, hence "not synced") and the exit as the settled record has it.
      if (manager.outlivesHost(viewer.sessionId)) {
        const link = viewer.link;
        viewer.link = null;
        outOfSync(viewer);
        link?.close();
        return start(viewer, true);
      }
      viewer.exit = { exitCode: state.exitCode, signal: state.signal };
      if (!viewer.drainTimer) finish(viewer); // otherwise once the browser has caught up
      return;
    }
    if (state.cols === viewer.cols && state.rows === viewer.rows) return;
    if (viewer.missed) return outOfSync(viewer); // the program repaints everything anyway
    // The host reports a resize at its exact place in the output, so the browser switches size in step with the repaint.
    if (viewer.synced) sendSize(viewer, state.cols, state.rows);
  }

  function sendSize(viewer: Viewer, cols: number, rows: number) {
    viewer.cols = cols;
    viewer.rows = rows;
    send(viewer, { t: "resize", cols, rows, yours: sizeOwner.get(viewer.sessionId) === viewer });
  }

  function resize(viewer: Viewer, cols: number, rows: number) {
    const link = viewer.link;
    if (!link) return;
    sizeOwner.set(viewer.sessionId, viewer);
    if (link.state.cols !== cols || link.state.rows !== rows) return link.resize(cols, rows); // everyone hears through onState
    // Already that size, so the host will say nothing — but whose size it is has changed.
    for (const other of viewers.get(viewer.sessionId) ?? []) {
      if (other.synced && !other.missed) sendSize(other, cols, rows);
    }
  }

  /** Connects the viewer to the session's host, or tells it how the session ended. `again`: it had a host connection before (see manager.attach). */
  async function attach(viewer: Viewer, again: boolean) {
    const link = await manager.attach(viewer.sessionId, again);
    if (!isOpen(viewer)) return link?.close();
    if (!link || link.state.status === "exited") {
      link?.close();
      return finish(viewer);
    }
    viewer.link = link;
    outOfSync(viewer);
    link.onOutput((chunk) => onOutput(viewer, chunk));
    link.onState((state) => onState(viewer, state));
    link.onClose(() => {
      if (viewer.link !== link) return;
      // The host went away without reporting an exit. Ask again: the manager works out whether
      // the session is lost (then this ends with "exit") or still there (then we carry on).
      viewer.link = null;
      if (manager.outlivesHost(viewer.sessionId)) outOfSync(viewer); // (should it be over, its last screen is the pane's, not what this client showed)
      start(viewer, true);
    });
    sync(viewer);
    if (viewer.wantedSize) resize(viewer, viewer.wantedSize.cols, viewer.wantedSize.rows);
    viewer.wantedSize = null;
    for (const item of viewer.pendingInput) {
      if (typeof item === "number") send(viewer, { t: "marked", id: item });
      else link.input(item);
    }
    viewer.pendingInput = [];
    viewer.pendingBytes = 0;
  }

  function start(viewer: Viewer, again = false) {
    attach(viewer, again).catch((err: unknown) => {
      if (err instanceof ApiFailure && err.status === 404) return viewer.ws.close(WS_CLOSE_UNKNOWN_SESSION, "unknown session");
      log(`terminal for session ${viewer.sessionId}: ${(err as Error).message}`);
      send(viewer, { t: "error", message: "cannot reach the session" });
      viewer.ws.close(1011, "cannot reach the session");
    });
  }

  function onMessage(viewer: Viewer, data: RawData, isBinary: boolean) {
    if (isBinary) {
      // Keys and pastes. Accepted even while this viewer's output is being skipped — Ctrl-C must get through.
      if (viewer.exit || viewer.done || manager.isBetween(viewer.sessionId)) return; // (between two Claudes: it was meant for the one that is gone)
      const chunk = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as Buffer);
      options.onInput?.(viewer.sessionId, chunk);
      if (viewer.link) viewer.link.input(chunk);
      else if (viewer.pendingBytes + chunk.length <= MAX_PENDING_INPUT_BYTES) {
        viewer.pendingInput.push(chunk);
        viewer.pendingBytes += chunk.length;
      }
      return;
    }
    let message: unknown;
    try {
      message = JSON.parse(data.toString());
    } catch {
      return send(viewer, { t: "error", message: "malformed message" });
    }
    const { t, cols, rows, id } = (message ?? {}) as Record<string, unknown>;
    if (t === "ping") return; // only there to keep the connection warm
    if (t === "mark") {
      if (typeof id !== "number" || !Number.isSafeInteger(id)) return send(viewer, { t: "error", message: "mark needs an integer id" });
      if (viewer.exit || viewer.done || manager.isBetween(viewer.sessionId)) return; // nothing typed now reaches the session: no answer
      if (viewer.link) return send(viewer, { t: "marked", id });
      if (viewer.pendingInput.length < 1000) viewer.pendingInput.push(id);
      return;
    }
    if (t === "background") return toBackground(viewer);
    if (t === "front") return toFront(viewer);
    if (t !== "resize") return send(viewer, { t: "error", message: "unknown message" });
    if (typeof cols !== "number" || typeof rows !== "number" || !Number.isFinite(cols) || !Number.isFinite(rows)) {
      return send(viewer, { t: "error", message: "resize needs cols and rows" });
    }
    if (viewer.done || viewer.missed) return;
    const size = { cols: clampCols(cols), rows: clampRows(rows) };
    if (viewer.link) resize(viewer, size.cols, size.rows);
    else viewer.wantedSize = size;
  }

  function countViewers(sessionId: string) {
    let inFront = 0;
    for (const viewer of viewers.get(sessionId) ?? []) if (!viewer.missed) inFront++;
    manager.setViewers(sessionId, inFront);
    return inFront;
  }

  function toBackground(viewer: Viewer) {
    if (viewer.missed || viewer.done) return;
    viewer.missed = { chunks: [], bytes: 0 };
    viewer.wantedSize = null;
    if (sizeOwner.get(viewer.sessionId) === viewer) sizeOwner.delete(viewer.sessionId);
    countViewers(viewer.sessionId);
  }

  function toFront(viewer: Viewer) {
    if (viewer.done) return; // it has been told how the session ended
    sendMissed(viewer);
    viewer.missed = null;
    const inFront = countViewers(viewer.sessionId);
    if (viewer.synced) return send(viewer, { t: "front", viewers: inFront });
    // Otherwise a snapshot answers. Without a host connection it comes once there is one (attach), and after a jam once that is over (onOutput).
    if (!viewer.drainTimer) sync(viewer);
  }

  function leave(viewer: Viewer) {
    const set = viewers.get(viewer.sessionId);
    set?.delete(viewer);
    if (set?.size === 0) viewers.delete(viewer.sessionId);
    if (sizeOwner.get(viewer.sessionId) === viewer) sizeOwner.delete(viewer.sessionId);
    if (viewer.drainTimer) clearInterval(viewer.drainTimer);
    viewer.drainTimer = null;
    const link = viewer.link;
    viewer.link = null;
    link?.close();
    countViewers(viewer.sessionId);
  }

  // A deleted session has nothing left to show.
  const unsubscribe = manager.onChange(() => {
    for (const [sessionId, set] of viewers) {
      if (manager.find(sessionId)) continue;
      for (const viewer of set) viewer.ws.close(WS_CLOSE_UNKNOWN_SESSION, "session deleted");
    }
  });

  return {
    accept(ws, sessionId) {
      ws.on("error", () => {}); // a close always follows
      if (!manager.find(sessionId)) return ws.close(WS_CLOSE_UNKNOWN_SESSION, "unknown session");
      const viewer: Viewer = { ws, sessionId, link: null, synced: false, missed: null, cols: 0, rows: 0, exit: null, done: false, wantedSize: null, pendingInput: [], pendingBytes: 0, drainTimer: null };
      let set = viewers.get(sessionId);
      if (!set) viewers.set(sessionId, (set = new Set()));
      set.add(viewer);
      countViewers(sessionId);
      ws.on("close", () => leave(viewer));
      ws.on("message", (data, isBinary) => onMessage(viewer, data, isBinary));
      start(viewer);
    },
    close() {
      unsubscribe();
      for (const set of viewers.values()) {
        for (const viewer of set) viewer.ws.close(1001, "server shutting down");
      }
    },
  };
}
