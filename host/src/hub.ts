// The host's unix socket: any number of connections, each speaking the framed protocol.
//
// One rule shapes this file: a client may be slow, silent or hostile, and none of that is allowed to
// reach the terminal or the other clients. Nothing here waits for a client; one that falls too far
// behind or sends nonsense is dropped, and a server that wants it back simply reconnects.

import { chmodSync, lstatSync, unlinkSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import type { Server, Socket } from "node:net";
import { FrameDecoder, FrameError, decodeJsonPayload, encodeJsonFrame } from "./frames.ts";
import type { Frame } from "./frames.ts";
import { C_INPUT, C_RESIZE, C_SNAPSHOT, C_STOP, H_HELLO, H_SNAPSHOT } from "./protocol.ts";
import type { HostState, Snapshot } from "./protocol.ts";
import type { StopMode } from "./stopper.ts";

/** A client with more than this waiting to be read (socket buffer plus held frames) is dropped. */
const MAX_CLIENT_BACKLOG_BYTES = 8 * 1024 * 1024;
/** How long closing waits for clients to take their last frames. */
const CLOSE_GRACE_MS = 2000;
/** How long to wait for an answer when checking whether a socket file is in use. */
const PROBE_TIMEOUT_MS = 1000;

export type HubHandlers = {
  /** The state to greet a new connection with. */
  hello: () => HostState;
  onInput: (data: Buffer) => void;
  onResize: (cols: number, rows: number) => void;
  onStop: (mode: StopMode) => void;
  /**
   * Must call `deliver` (later, once) with the screen as it is after exactly the output broadcast
   * before this call.
   */
  requestSnapshot: (deliver: (snapshot: Snapshot) => void) => void;
};

/** A snapshot that has been asked for; `frame` is filled in when the emulator has caught up. */
type PendingSnapshot = { frame: Buffer | null };

class Connection {
  readonly #socket: Socket;
  readonly #handlers: HubHandlers;
  readonly #report: (message: string) => void;
  readonly #decoder = new FrameDecoder((frame) => this.#onFrame(frame));
  // Empty in normal operation. While a snapshot is pending, every frame for this client waits
  // here behind it, so the client receives the snapshot at exactly the stream position it reflects.
  #held: Array<Buffer | PendingSnapshot> = [];
  #heldBytes = 0;

  constructor(socket: Socket, handlers: HubHandlers, report: (message: string) => void) {
    this.#socket = socket;
    this.#handlers = handlers;
    this.#report = report;
    socket.on("data", (chunk) => this.#onData(chunk));
    // Errors (EPIPE, ECONNRESET) are followed by "close", which is where the hub forgets us.
    socket.on("error", () => {});
    this.send(encodeJsonFrame(H_HELLO, handlers.hello()));
  }

  send(frame: Buffer): void {
    if (this.#socket.destroyed || this.#socket.writableEnded) return;
    if (this.#held.length > 0) {
      this.#held.push(frame);
      this.#heldBytes += frame.length;
      this.#dropIfTooFarBehind();
    } else {
      this.#write(frame);
    }
  }

  /** Lets the client read what is queued, then closes; gives up on it after CLOSE_GRACE_MS. */
  end(): Promise<void> {
    return new Promise((resolve) => {
      if (this.#socket.destroyed) return resolve();
      const timer = setTimeout(() => this.#socket.destroy(), CLOSE_GRACE_MS);
      this.#socket.once("close", () => {
        clearTimeout(timer);
        resolve();
      });
      this.#socket.end();
    });
  }

  #write(frame: Buffer): void {
    this.#socket.write(frame);
    this.#dropIfTooFarBehind();
  }

  #dropIfTooFarBehind(): void {
    if (this.#socket.writableLength + this.#heldBytes > MAX_CLIENT_BACKLOG_BYTES) {
      this.#drop("it is not reading fast enough");
    }
  }

  #drop(reason: string): void {
    this.#report(`dropping a client: ${reason}`);
    this.#held = [];
    this.#heldBytes = 0;
    this.#socket.destroy();
  }

  #onData(chunk: Buffer): void {
    try {
      this.#decoder.push(chunk);
    } catch (err) {
      // Also catches a handler that threw: better to lose one connection than the session.
      this.#drop(err instanceof FrameError ? err.message : `error while handling its request: ${String(err)}`);
    }
  }

  #onFrame(frame: Frame): void {
    // Frames still in this chunk after the connection was dropped are not acted on.
    if (this.#socket.destroyed) return;
    switch (frame.type) {
      case C_INPUT:
        this.#handlers.onInput(frame.payload);
        break;
      case C_RESIZE: {
        const { cols, rows } = decodeJsonPayload(frame.payload);
        if (typeof cols !== "number" || typeof rows !== "number" || !Number.isFinite(cols) || !Number.isFinite(rows)) {
          throw new FrameError("resize needs numeric cols and rows");
        }
        this.#handlers.onResize(cols, rows);
        break;
      }
      case C_SNAPSHOT: {
        const { req } = decodeJsonPayload(frame.payload);
        if (typeof req !== "number") throw new FrameError("snapshot needs a numeric req");
        this.#requestSnapshot(req);
        break;
      }
      case C_STOP: {
        const { mode } = decodeJsonPayload(frame.payload);
        if (mode !== "polite" && mode !== "now") throw new FrameError("stop needs mode polite or now");
        this.#handlers.onStop(mode);
        break;
      }
      default:
        // A type this host does not know: a newer server talking to a host started before an
        // upgrade. Skipping it keeps that long-running session usable.
        break;
    }
  }

  #requestSnapshot(req: number): void {
    const pending: PendingSnapshot = { frame: null };
    this.#held.push(pending);
    this.#handlers.requestSnapshot((snapshot) => {
      if (this.#socket.destroyed) return;
      try {
        pending.frame = encodeJsonFrame(H_SNAPSHOT, { req, ...snapshot });
        this.#heldBytes += pending.frame.length;
        this.#releaseHeld();
      } catch (err) {
        this.#drop(`cannot send it a snapshot: ${String(err)}`);
      }
    });
  }

  /** Sends held frames in order, up to the first snapshot that is still pending. */
  #releaseHeld(): void {
    while (this.#held.length > 0 && !this.#socket.destroyed) {
      const head = this.#held[0] as Buffer | PendingSnapshot;
      const frame = Buffer.isBuffer(head) ? head : head.frame;
      if (frame === null) return;
      this.#held.shift();
      this.#heldBytes -= frame.length;
      this.#write(frame);
    }
  }
}

export class ClientHub {
  readonly #socketPath: string;
  readonly #handlers: HubHandlers;
  readonly #report: (message: string) => void;
  readonly #connections = new Set<Connection>();
  readonly #server: Server;

  constructor(socketPath: string, handlers: HubHandlers, report: (message: string) => void) {
    this.#socketPath = socketPath;
    this.#handlers = handlers;
    this.#report = report;
    this.#server = createServer((socket) => this.#accept(socket));
  }

  listen(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.#server.once("error", reject);
      // The socket is the only door to the session, so it is created private to this user; the
      // umask covers the instant between creation and the chmod.
      const previousUmask = process.umask(0o177);
      try {
        this.#server.listen(this.#socketPath, () => {
          this.#server.off("error", reject);
          this.#server.on("error", (err) => this.#report(`socket server error: ${String(err)}`));
          try {
            chmodSync(this.#socketPath, 0o600);
          } catch (err) {
            return reject(err);
          }
          resolve();
        });
      } finally {
        process.umask(previousUmask);
      }
    });
  }

  broadcast(frame: Buffer): void {
    for (const connection of this.#connections) connection.send(frame);
  }

  /** Stops accepting, lets every client read what it was sent, and removes the socket file. */
  async close(): Promise<void> {
    this.#server.close();
    await Promise.all([...this.#connections].map((connection) => connection.end()));
    this.removeSocketFile();
  }

  /** Synchronous, for exit paths that cannot wait. Only ever removes a socket, whatever the path says. */
  removeSocketFile(): void {
    try {
      if (lstatSync(this.#socketPath).isSocket()) unlinkSync(this.#socketPath);
    } catch {
      // already gone
    }
  }

  #accept(socket: Socket): void {
    const connection = new Connection(socket, this.#handlers, this.#report);
    this.#connections.add(connection);
    socket.once("close", () => this.#connections.delete(connection));
  }
}

/** True if something accepts connections on this socket path (i.e. another host is alive there). */
export function isSocketAnswering(socketPath: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection(socketPath);
    const finish = (answering: boolean) => {
      socket.destroy();
      resolve(answering);
    };
    socket.setTimeout(PROBE_TIMEOUT_MS, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}
