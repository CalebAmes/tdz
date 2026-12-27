// What the session manager and the terminal sockets need from a session host, as an interface —
// so tests can put an in-memory host behind it. The real one is in host-process.ts.
import type { HostMeta, HostState, Snapshot } from "../../../host/src/protocol.ts";

export type { HostMeta, HostState, Snapshot };

/** One open connection to a running session's host. */
export type HostLink = {
  /** The latest state the host reported on this connection. */
  readonly state: HostState;
  input(data: Buffer | string): void;
  resize(cols: number, rows: number): void;
  /** Asks for the screen. `cb` runs at the snapshot's exact place in the output stream: output
   *  delivered before it is already in the snapshot, output delivered after it is not. */
  snapshot(cb: (snapshot: Snapshot) => void): void;
  stop(mode: "polite" | "now"): void;
  onOutput(cb: (chunk: Buffer) => void): () => void;
  onState(cb: (state: HostState) => void): () => void;
  /** The connection ended — after an exit (reported through onState first) or because the host is gone. */
  onClose(cb: () => void): () => void;
  close(): void;
};

export type HostApi = {
  /** Starts a detached host for `meta` in `sessionDir`; resolves once it answers on its socket. */
  launch(sessionDir: string, meta: HostMeta): Promise<HostState>;
  /** Rejects when nothing listens on `socketPath`. */
  connect(socketPath: string): Promise<HostLink>;
  /** The host's last written state.json, if any. */
  readState(sessionDir: string): HostState | null;
  /** The screen as it was when the command exited, if the host got to write it. */
  readFinalSnapshot(sessionDir: string): Snapshot | null;
  isAlive(pid: number): boolean;
  /** Where the host for this session should listen (short enough for the OS). */
  socketPath(sessionDir: string, id: string): string;
};
