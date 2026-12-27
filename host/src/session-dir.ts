// What a session directory tells the server without talking to the host.

import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { readJsonObject } from "./files.ts";
import { FINAL_SNAPSHOT_FILE, SOCKET_FILE, STATE_FILE } from "./protocol.ts";
import type { HostState, Snapshot } from "./protocol.ts";

/** Longest socket path that is safe everywhere (macOS allows about 104 bytes). */
const MAX_SOCKET_PATH_BYTES = 100;

/** state.json of a session, or null if it is missing or unreadable. */
export function readState(sessionDir: string): HostState | null {
  const value = readJsonObject(join(sessionDir, STATE_FILE));
  return value && typeof value["status"] === "string" ? (value as HostState) : null;
}

/** final.json (the screen when the command exited), or null if it is missing or unreadable. */
export function readFinalSnapshot(sessionDir: string): Snapshot | null {
  const value = readJsonObject(join(sessionDir, FINAL_SNAPSHOT_FILE));
  return value && typeof value["data"] === "string" ? (value as Snapshot) : null;
}

/** Whether a process with this pid exists (it may belong to someone else). */
export function isAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Where a session's socket should live: next to its other files when that path is short enough for
 * every OS, otherwise under the system temp dir with a name derived from the session directory and
 * id (so it is stable across server restarts and unique per data directory).
 */
export function defaultSocketPath(sessionDir: string, id: string): string {
  const inDir = join(resolve(sessionDir), SOCKET_FILE);
  if (Buffer.byteLength(inDir) <= MAX_SOCKET_PATH_BYTES) return inDir;
  const digest = createHash("sha256").update(`${resolve(sessionDir)}\n${id}`).digest("hex").slice(0, 16);
  const name = `tdz-${digest}.sock`;
  const inTemp = join(tmpdir(), name);
  // A long TMPDIR would defeat the purpose; /tmp exists on both macOS and Linux.
  return Buffer.byteLength(inTemp) <= MAX_SOCKET_PATH_BYTES ? inTemp : join("/tmp", name);
}
