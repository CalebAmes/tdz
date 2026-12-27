// A connection from the server to a running session host.

import { createConnection } from "node:net";
import { FrameDecoder, encodeFrame, encodeJsonFrame, decodeJsonPayload } from "./frames.ts";
import type { Frame } from "./frames.ts";
import { C_INPUT, C_RESIZE, C_SNAPSHOT, C_STOP, H_HELLO, H_OUTPUT, H_SNAPSHOT, H_STATE } from "./protocol.ts";
import type { HostState, Snapshot } from "./protocol.ts";

const DEFAULT_CONNECT_TIMEOUT_MS = 5000;
/** Input is sent in frames of at most this size, so a huge paste never makes an oversize frame. */
const INPUT_FRAME_BYTES = 256 * 1024;

export type HostConnection = {
  /** Always the latest state the host has reported. */
  readonly state: HostState;
  input(data: Uint8Array | string): void;
  resize(cols: number, rows: number): void;
  /**
   * Asks for the current screen. `cb` is called synchronously while the incoming stream is being
   * processed, at the snapshot's position in it: every output callback before it is already part of
   * the snapshot, every one after it is not. Any number may be outstanding; they are answered in
   * order. If the connection closes first, `cb` is never called (onClose is).
   */
  snapshot(cb: (snap: Snapshot) => void): void;
  stop(mode: "polite" | "now"): void;
  /** The callbacks below return a function that removes them again. */
  onOutput(cb: (data: Buffer) => void): () => void;
  onState(cb: (state: HostState) => void): () => void;
  /** Called once. With an error if the connection broke; without if the host ended it or close() was called. */
  onClose(cb: (err?: Error) => void): () => void;
  close(): void;
};

/** Connects to a running host. Resolves once the host has said hello, so `state` is populated. */
export function connectHost(socketPath: string, opts: { timeoutMs?: number } = {}): Promise<HostConnection> {
  return new Promise((resolvePromise, rejectPromise) => {
    const socket = createConnection(socketPath);
    const outputListeners = new Set<(data: Buffer) => void>();
    const stateListeners = new Set<(state: HostState) => void>();
    const closeListeners = new Set<(err?: Error) => void>();
    const snapshotCallbacks = new Map<number, (snap: Snapshot) => void>();
    let nextSnapshotReq = 1;
    let state: HostState | null = null;
    let closed = false;
    let failure: Error | undefined;

    const send = (frame: Buffer) => {
      if (!closed) socket.write(frame);
    };

    const connection: HostConnection = {
      get state() {
        return state as HostState; // set before the promise resolves
      },
      input(data) {
        const bytes = typeof data === "string" ? Buffer.from(data, "utf8") : data;
        for (let offset = 0; offset < bytes.length; offset += INPUT_FRAME_BYTES) {
          send(encodeFrame(C_INPUT, bytes.subarray(offset, offset + INPUT_FRAME_BYTES)));
        }
      },
      resize(cols, rows) {
        send(encodeJsonFrame(C_RESIZE, { cols, rows }));
      },
      snapshot(cb) {
        const req = nextSnapshotReq++;
        snapshotCallbacks.set(req, cb);
        send(encodeJsonFrame(C_SNAPSHOT, { req }));
      },
      stop(mode) {
        send(encodeJsonFrame(C_STOP, { mode }));
      },
      onOutput: (cb) => subscribe(outputListeners, cb),
      onState: (cb) => subscribe(stateListeners, cb),
      onClose: (cb) => subscribe(closeListeners, cb),
      close() {
        socket.destroy();
      },
    };

    const onFrame = (frame: Frame) => {
      if (closed) return;
      switch (frame.type) {
        case H_OUTPUT:
          for (const listener of outputListeners) listener(frame.payload);
          break;
        case H_HELLO:
        case H_STATE: {
          const first = state === null;
          state = decodeJsonPayload(frame.payload) as HostState;
          if (first) {
            clearTimeout(timer);
            resolvePromise(connection);
          } else {
            for (const listener of stateListeners) listener(state);
          }
          break;
        }
        case H_SNAPSHOT: {
          const { req, cols, rows, data } = decodeJsonPayload(frame.payload) as { req: number } & Snapshot;
          const cb = snapshotCallbacks.get(req);
          snapshotCallbacks.delete(req);
          cb?.({ cols, rows, data });
          break;
        }
        default:
          // A frame type from a newer host: not for us.
          break;
      }
    };
    const decoder = new FrameDecoder(onFrame);

    const timeoutMs = opts.timeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    const timer = setTimeout(() => {
      socket.destroy(new Error(`no answer from the session host at ${socketPath} within ${timeoutMs} ms`));
    }, timeoutMs);

    socket.on("data", (chunk) => {
      try {
        decoder.push(chunk);
      } catch (err) {
        // A broken stream, or a listener that threw. Either way this connection cannot be trusted
        // to be in step any more; closing it (with the reason) is safer than carrying on.
        socket.destroy(err instanceof Error ? err : new Error(String(err)));
      }
    });
    socket.on("error", (err) => {
      failure = err;
    });
    socket.on("close", () => {
      closed = true;
      clearTimeout(timer);
      snapshotCallbacks.clear();
      if (state === null) {
        rejectPromise(failure ?? new Error(`the session host at ${socketPath} closed the connection before saying hello`));
        return;
      }
      for (const listener of closeListeners) {
        try {
          listener(failure);
        } catch (err) {
          // One listener must not keep the others from hearing about the close.
          process.emitWarning(`a host connection close listener threw: ${String(err)}`);
        }
      }
    });
  });
}

function subscribe<T>(listeners: Set<T>, listener: T): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
