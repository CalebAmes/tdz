// Reading a small file that something other than TDZ may have put there (a session's command can
// write into its own session directory; a tmux configuration is whatever is at that path): only a
// regular file, only up to a size, and never waiting — a FIFO left at the path would otherwise
// stop the whole server until someone writes to it.
import { closeSync, constants, fstatSync, openSync, readSync, rmSync, writeSync } from "node:fs";

/** The file's text, or null when there is no regular file of at most `maxBytes` there (or it cannot be read). Never throws, never blocks. */
export function readSmallFile(path: string, maxBytes: number): string | null {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK); // O_NONBLOCK: opening a FIFO must not wait for a writer
  } catch {
    return null;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > maxBytes) return null;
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

/**
 * Writes a small private file (0600) into a folder others may have put things in. Whatever is at
 * the path is removed first and the file is created afresh and exclusively — never opened: opening
 * a pipe somebody left under that name for writing would wait for a reader. Throws when it cannot.
 */
export function writeSmallFile(path: string, text: string): void {
  rmSync(path, { force: true });
  const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    writeSync(fd, text);
  } finally {
    closeSync(fd);
  }
}
