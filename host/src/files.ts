// Small JSON files in a session directory: written atomically, read tolerantly.

import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, renameSync, rmSync, writeFileSync, writeSync } from "node:fs";

/** The largest file read: a final screen with its scrollback is a few MB at most. */
const MAX_BYTES = 64 * 1024 * 1024;

/**
 * Writes via a temp file and rename so a reader never sees half a file. Synchronous on purpose: the
 * files are tiny, and the host must be able to write its state from exit and crash paths.
 */
export function writeJsonAtomic(path: string, value: unknown): void {
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(value) + "\n", { mode: 0o600 });
  renameSync(temp, path);
}

/**
 * The text of a regular file, or null. The reader is the server, and everything in a session
 * directory can be replaced by the session's own command: something that is not a regular file (a
 * FIFO would make a plain read wait for a writer — forever) or is absurdly large reads as missing.
 */
export function readRegularFile(path: string): string | null {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  } catch {
    return null;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_BYTES) return null;
    const buffer = Buffer.alloc(stat.size);
    let read = 0;
    while (read < buffer.length) {
      const count = readSync(fd, buffer, read, buffer.length - read, read);
      if (count === 0) break;
      read += count;
    }
    return buffer.subarray(0, read).toString("utf8");
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

/** The parsed file if it exists and holds a JSON object, else null. */
export function readJsonObject(path: string): Record<string, unknown> | null {
  const text = readRegularFile(path);
  if (text === null) return null;
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      return value as Record<string, unknown>;
    }
  } catch {
    // half-written or damaged: same as missing
  }
  return null;
}

/**
 * Writes a private file (0600), replacing whatever is at the path — without ever opening what is
 * there: it is removed, and the file created afresh and exclusively.
 */
export function writePrivateFile(path: string, text: string): void {
  rmSync(path, { force: true });
  const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    writeSync(fd, text);
  } finally {
    closeSync(fd);
  }
}

/** Opens a private log file (0600) for appending. Something under its name that is not a plain file is removed first. */
export function openForAppend(path: string): number {
  try {
    if (!lstatSync(path).isFile()) rmSync(path, { force: true });
  } catch {
    // not there yet
  }
  // O_NONBLOCK: should a pipe appear under the name in this very moment, opening it fails instead of waiting for a reader.
  return openSync(path, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
}
