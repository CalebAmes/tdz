// Shared by the host tests: sessions in a throwaway directory that are always cleaned up, and a
// reference terminal emulator to compare screens with.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import xtermHeadless from "@xterm/headless";
import unicode11Addon from "@xterm/addon-unicode11";
import { connectHost, defaultSocketPath, isAlive, launchHost, readState } from "../src/client.ts";
import type { HostConnection } from "../src/client.ts";
import { LOG_FILE, LOG_FILE_OLD, SCROLLBACK_LINES } from "../src/protocol.ts";
import type { HostMeta, HostState, Snapshot } from "../src/protocol.ts";

export const FAKE_AGENT_BIN = fileURLToPath(new URL("../../fake-agent/bin/", import.meta.url));

export type Command = {
  file: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  cols?: number;
  rows?: number;
};

export type Session = { dir: string; meta: HostMeta; state: HostState };

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** Polls until `check` returns something truthy; fails the test with `what` after the timeout. */
export async function waitFor<T>(what: string, check: () => T | Promise<T>, timeoutMs = 10_000): Promise<NonNullable<T>> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value as NonNullable<T>;
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}`);
    await sleep(20);
  }
}

/** A scratch directory for one test. Every host and command started in it is killed afterwards. */
export class Sandbox {
  readonly root: string;
  readonly #connections: HostConnection[] = [];
  readonly #extraPids: number[] = [];

  constructor(t: TestContext) {
    // Straight under the temp dir: the session sockets live in here and their paths must stay short.
    this.root = mkdtempSync(join(tmpdir(), "tdz-host-"));
    t.after(() => this.#cleanup());
  }

  sessionDir(name: string): string {
    return join(this.root, name);
  }

  meta(name: string, command: Command): HostMeta {
    const dir = this.sessionDir(name);
    return {
      id: name,
      file: command.file,
      args: command.args ?? [],
      cwd: command.cwd ?? this.root,
      env: { PATH: process.env["PATH"] ?? "/usr/bin:/bin", HOME: this.root, LANG: "C.UTF-8", ...command.env },
      cols: command.cols ?? 80,
      rows: command.rows ?? 24,
      socketPath: defaultSocketPath(dir, name),
    };
  }

  async launch(name: string, command: Command): Promise<Session> {
    const meta = this.meta(name, command);
    const state = await launchHost(this.sessionDir(name), meta);
    return { dir: this.sessionDir(name), meta, state };
  }

  /** A shell one-liner as the session's command. */
  sh(name: string, script: string, extra: Partial<Command> = {}): Promise<Session> {
    return this.launch(name, { file: "/bin/sh", args: ["-c", script], ...extra });
  }

  /** One of the fake agents, all delays off. Prompts are typed in by the test. */
  agent(name: string, flavour: "claude" | "codex" | "opencode", extra: Partial<Command> = {}): Promise<Session> {
    const home = join(this.root, "agent-home");
    mkdirSync(home, { recursive: true });
    return this.launch(name, {
      file: join(FAKE_AGENT_BIN, flavour),
      ...extra,
      env: { FAKE_AGENT_SPEED: "0", FAKE_AGENT_SEED: "tdz", FAKE_AGENT_HOME: home, ...extra.env },
    });
  }

  async connect(session: Session): Promise<HostConnection> {
    const connection = await connectHost(session.meta.socketPath);
    this.#connections.push(connection);
    return connection;
  }

  /** Registers a process started outside launch() (with its process group) for cleanup. */
  track(pid: number): void {
    this.#extraPids.push(pid);
  }

  async #cleanup(): Promise<void> {
    for (const connection of this.#connections) connection.close();
    const pids = [...this.#extraPids];
    for (const entry of readdirSync(this.root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const state = readState(join(this.root, entry.name));
      if (state?.childPid) pids.push(state.childPid);
      if (state) pids.push(state.hostPid);
    }
    for (const pid of pids) {
      for (const target of [-pid, pid]) {
        try {
          process.kill(target, "SIGKILL");
        } catch {
          // already gone
        }
      }
    }
    await waitFor("test processes to be gone", () => pids.every((pid) => !isAlive(pid)));
    rmSync(this.root, { recursive: true, force: true });
  }
}

/** Everything a connection receives, in order. */
export class Recorder {
  #chunks: Buffer[] = [];
  #length = 0;

  constructor(connection: HostConnection) {
    connection.onOutput((data) => {
      this.#chunks.push(data);
      this.#length += data.length;
    });
  }

  get length(): number {
    return this.#length;
  }

  bytes(): Buffer {
    return Buffer.concat(this.#chunks, this.#length);
  }

  text(): string {
    return this.bytes().toString("utf8");
  }
}

/** Resolves with the last state once the host has closed the connection. */
export function closed(connection: HostConnection): Promise<HostState> {
  return new Promise((resolve, reject) => {
    connection.onClose((err) => (err ? reject(err) : resolve(connection.state)));
  });
}

export function takeSnapshot(connection: HostConnection): Promise<Snapshot> {
  return new Promise((resolve) => connection.snapshot(resolve));
}

/** A snapshot together with everything the connection received after it. */
export type Probe = { snapshot: Snapshot; after: Recorder };

export function probe(connection: HostConnection): Promise<Probe> {
  return new Promise((resolve) => {
    // The recorder is attached inside the callback, i.e. at the snapshot's position in the stream.
    connection.snapshot((snapshot) => resolve({ snapshot, after: new Recorder(connection) }));
  });
}

/**
 * The snapshot guarantee, checked against the output log of a session that has ended (so the log is
 * complete, and so is what the probing connection received):
 *  - the snapshot alone shows what a from-the-start viewer showed at that point of the stream;
 *  - the snapshot plus everything after it shows what a from-the-start viewer shows at the end.
 * Only valid for sessions that were never resized (the log does not record sizes).
 */
export async function assertProbeMatchesLog(taken: Probe, log: Buffer): Promise<void> {
  const { cols, rows, data } = taken.snapshot;
  const after = taken.after.bytes();
  assert.ok(after.length <= log.length, "more output after the snapshot than the log holds");
  assert.deepEqual(
    await replay(cols, rows, data),
    await replay(cols, rows, log.subarray(0, log.length - after.length)),
    "the snapshot is not the screen at its position in the stream",
  );
  assert.deepEqual(
    await replay(cols, rows, data, after),
    await replay(cols, rows, log),
    "snapshot plus later output is not the final screen",
  );
}

/** The whole output log of a session, rotated part included. */
export function readLog(session: Session): Buffer {
  const parts: Buffer[] = [];
  for (const name of [LOG_FILE_OLD, LOG_FILE]) {
    try {
      parts.push(readFileSync(join(session.dir, name)));
    } catch {
      // not there
    }
  }
  return Buffer.concat(parts);
}

export type ScreenDump = {
  /** Every line the emulator holds (scrollback, then the visible rows), as far as the right edge, without trailing blanks. */
  lines: string[];
  /** The visible rows cell by cell: colours and attributes, as runs ("3×fg/bg/flags …"). */
  styles: string[];
  cursor: { x: number; y: number };
  alternateScreen: boolean;
};

type Term = InstanceType<typeof xtermHeadless.Terminal>;

function newTerminal(cols: number, rows: number): Term {
  const term = new xtermHeadless.Terminal({ allowProposedApi: true, cols, rows, scrollback: SCROLLBACK_LINES });
  term.loadAddon(new unicode11Addon.Unicode11Addon());
  term.unicode.activeVersion = "11";
  return term;
}

const written = (term: Term, data: string) => new Promise<void>((done) => term.write(data, done));

/** What a viewer looking at this terminal sees: nothing beyond the right edge counts. */
function dump(term: Term): ScreenDump {
  const buffer = term.buffer.active;
  const lines: string[] = [];
  // Trailing blanks are cut here rather than by xterm, which would count cells beyond the right
  // edge; whether a blank is visible (a background colour) is part of `styles`.
  for (let y = 0; y < buffer.length; y++) lines.push((buffer.getLine(y)?.translateToString(false, 0, term.cols) ?? "").trimEnd());
  const styles: string[] = [];
  const cell = buffer.getNullCell();
  for (let y = buffer.baseY; y < buffer.baseY + term.rows; y++) {
    const line = buffer.getLine(y);
    const runs: string[] = [];
    let previous = "";
    let count = 0;
    for (let x = 0; line && x < term.cols; x++) {
      if (!line.getCell(x, cell)) break;
      const blank = cell.getChars().trim() === "";
      // The 16-colour and 256-colour ways of naming a palette entry are the same colour.
      const colour = (palette: boolean, mode: number, value: number) => `${palette ? "p" : mode}.${value}`;
      const background = colour(cell.isBgPalette(), cell.getBgColorMode(), cell.getBgColor());
      // On a blank cell only what would be visible is compared.
      const style = blank
        ? `-/${background}/${cell.isInverse()}${cell.isUnderline()}`
        : `${colour(cell.isFgPalette(), cell.getFgColorMode(), cell.getFgColor())}/${background}/` +
          [cell.isBold(), cell.isDim(), cell.isItalic(), cell.isUnderline(), cell.isInverse(), cell.isInvisible(), cell.isStrikethrough()].join("");
      if (style !== previous && count > 0) {
        runs.push(`${count}×${previous}`);
        count = 0;
      }
      previous = style;
      count += 1;
    }
    if (count > 0) runs.push(`${count}×${previous}`);
    styles.push(runs.join(" "));
  }
  return { lines, styles, cursor: { x: buffer.cursorX, y: buffer.cursorY }, alternateScreen: buffer.type === "alternate" };
}

/** What a fresh terminal of this size shows after being fed the given data in order. */
export async function replay(cols: number, rows: number, ...data: Array<Uint8Array | string>): Promise<ScreenDump> {
  const term = newTerminal(cols, rows);
  // Text, not bytes, for the same reason as in src/screen.ts.
  const decoder = new TextDecoder("utf-8");
  for (const piece of data) {
    await written(term, typeof piece === "string" ? piece : decoder.decode(piece, { stream: true }));
  }
  const result = dump(term);
  term.dispose();
  return result;
}

/**
 * A viewer like the browser's: starts from a snapshot, then follows the connection — output as it
 * comes, and a resize wherever the host reports a new size in the stream.
 */
export class LiveViewer {
  readonly #term: Term;
  readonly #decoder = new TextDecoder("utf-8");
  // Writes are asynchronous; everything is queued so it is applied in the order it arrived.
  #queue: Promise<void>;

  private constructor(connection: HostConnection, snapshot: Snapshot) {
    this.#term = newTerminal(snapshot.cols, snapshot.rows);
    this.#queue = written(this.#term, snapshot.data);
    connection.onOutput((data) => {
      const text = this.#decoder.decode(data, { stream: true });
      this.#queue = this.#queue.then(() => written(this.#term, text));
    });
    connection.onState((state) => {
      this.#queue = this.#queue.then(() => {
        if (state.cols !== this.#term.cols || state.rows !== this.#term.rows) this.#term.resize(state.cols, state.rows);
      });
    });
  }

  static attach(connection: HostConnection): Promise<LiveViewer> {
    return new Promise((resolve) => connection.snapshot((snapshot) => resolve(new LiveViewer(connection, snapshot))));
  }

  /** The screen after everything received up to this call. */
  screen(): Promise<ScreenDump> {
    const result = this.#queue.then(() => dump(this.#term));
    this.#queue = result.then(() => {});
    return result;
  }

  /**
   * Takes a snapshot on the viewer's own connection and returns it next to what the viewer itself
   * shows at that very position of the stream. The two must be the same picture.
   */
  compareWithSnapshot(connection: HostConnection): Promise<{ fromSnapshot: ScreenDump; live: ScreenDump; snapshot: Snapshot }> {
    return new Promise((resolve, reject) => {
      connection.snapshot((snapshot) => {
        const live = this.screen();
        Promise.all([replay(snapshot.cols, snapshot.rows, snapshot.data), live])
          .then(([fromSnapshot, liveScreen]) => resolve({ fromSnapshot, live: liveScreen, snapshot }))
          .catch(reject);
      });
    });
  }

  dispose(): void {
    this.#term.dispose();
  }
}

/** The visible rows of a dump as one string, for "does the screen show X" checks. */
export function visibleText(dump: ScreenDump, rows: number): string {
  return dump.lines.slice(-rows).join("\n");
}
