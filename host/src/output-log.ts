// output.log: everything the command printed, appended as raw bytes, rotated once to output.log.1.

import { closeSync, fstatSync, openSync, renameSync, write } from "node:fs";
import { join } from "node:path";
import { LOG_FILE, LOG_FILE_OLD } from "./protocol.ts";

/** Queued chunks are joined into writes of at most this size. */
const MAX_WRITE_BYTES = 1024 * 1024;
/** A failing disk is reported at most this often. */
const ERROR_REPORT_INTERVAL_MS = 60_000;

/**
 * Appends without ever blocking the caller: chunks are queued and written one write at a time.
 * The caller watches `pendingBytes` (and `onDrain`) to slow the terminal down when the disk cannot
 * keep up. A write error loses that batch and is reported; the session itself carries on.
 */
export class OutputLog {
  readonly #path: string;
  readonly #oldPath: string;
  readonly #rotateBytes: number;
  readonly #reportError: (message: string) => void;
  #fd: number | null = null;
  #size = 0;
  #queue: Buffer[] = [];
  #pendingBytes = 0;
  #writing = false;
  #lastErrorReportAt = 0;
  #idleWaiters: Array<() => void> = [];

  /** Called after each completed write, when `pendingBytes` has gone down. */
  onDrain: (() => void) | null = null;

  constructor(sessionDir: string, rotateBytes: number, reportError: (message: string) => void) {
    this.#path = join(sessionDir, LOG_FILE);
    this.#oldPath = join(sessionDir, LOG_FILE_OLD);
    this.#rotateBytes = rotateBytes;
    this.#reportError = reportError;
  }

  /** Bytes accepted but not yet handed to the operating system. */
  get pendingBytes(): number {
    return this.#pendingBytes;
  }

  open(): void {
    this.#fd = openSync(this.#path, "a", 0o600);
    this.#size = fstatSync(this.#fd).size;
  }

  append(chunk: Buffer): void {
    if (this.#fd === null || chunk.length === 0) return;
    this.#queue.push(chunk);
    this.#pendingBytes += chunk.length;
    if (!this.#writing) this.#writeNext();
  }

  /** Writes out everything queued, then closes the file. */
  async close(): Promise<void> {
    if (this.#writing) await new Promise<void>((resolve) => this.#idleWaiters.push(resolve));
    if (this.#fd !== null) {
      closeSync(this.#fd);
      this.#fd = null;
    }
  }

  #writeNext(): void {
    if (this.#fd === null) return;
    if (this.#queue.length === 0) {
      this.#writing = false;
      for (const resolve of this.#idleWaiters.splice(0)) resolve();
      return;
    }
    this.#writing = true;
    try {
      if (this.#size >= this.#rotateBytes) this.#rotate();
    } catch (err) {
      this.#report(`cannot rotate ${this.#path}: ${String(err)}`);
    }
    const batch = this.#takeBatch();
    write(this.#fd, batch, 0, batch.length, null, (err) => {
      if (err) this.#report(`cannot write ${this.#path}: ${err.message}`);
      else this.#size += batch.length;
      this.#pendingBytes -= batch.length;
      this.onDrain?.();
      this.#writeNext();
    });
  }

  #takeBatch(): Buffer {
    const first = this.#queue.shift() as Buffer;
    if (this.#queue.length === 0 || first.length >= MAX_WRITE_BYTES) return first;
    const parts = [first];
    let total = first.length;
    while (this.#queue.length > 0 && total + (this.#queue[0] as Buffer).length <= MAX_WRITE_BYTES) {
      const next = this.#queue.shift() as Buffer;
      parts.push(next);
      total += next.length;
    }
    return Buffer.concat(parts, total);
  }

  #rotate(): void {
    if (this.#fd === null) return;
    // The old descriptor is only closed once its replacement exists, so a failure here leaves the
    // log appending to the file it already had.
    renameSync(this.#path, this.#oldPath);
    const fresh = openSync(this.#path, "a", 0o600);
    closeSync(this.#fd);
    this.#fd = fresh;
    this.#size = 0;
  }

  #report(message: string): void {
    const now = Date.now();
    if (now - this.#lastErrorReportAt < ERROR_REPORT_INTERVAL_MS) return;
    this.#lastErrorReportAt = now;
    this.#reportError(message);
  }
}
