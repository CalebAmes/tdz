// Making sure the last thing a command prints before it exits is not thrown away.
//
// node-pty reads the terminal through a Node stream, and that loses the end of the output in two ways:
//  - On Linux the stream often reports "end" as soon as the program has hung up, although the kernel
//    is still holding output for us (measured here: the last ~10 KB of a fast 400 KB burst went
//    missing in most runs with stock node-pty 1.1).
//  - Once the program has exited, node-pty waits 200 ms and then destroys the stream, read or not
//    (on macOS the stream sometimes never ends by itself). A stream we paused for flow control, or
//    a host busy parsing a burst, does not get through its backlog in that time.
// Either way it is exactly the lines a person wants to see in a finished session that disappear.
//
// node-pty has no option for this, so this module reaches for two of its internals (the stream and
// the terminal's file descriptor): when the stream is about to be destroyed, we first read the
// descriptor dry ourselves. If a future node-pty lacks those internals nothing is changed, its stock
// behaviour applies, and the "end of the output is not lost" test says so.

import { readSync } from "node:fs";
import { Socket } from "node:net";
import type { IPty } from "node-pty";

const READ_BYTES = 64 * 1024;
/** Reads per turn of the event loop, so a terminal that something keeps writing to cannot hog it. */
const MAX_READS_PER_ROUND = 64;
/** While the terminal is open but momentarily empty, look again this often… */
const ROUND_MS = 10;
/** …until nothing has arrived for this long… */
const QUIET_MS = 200;
/** …or this much time has passed in total (a background job may hold the terminal open and chatter on). */
const MAX_WAIT_MS = 5000;

export type FinalOutputHandlers = {
  /** Output read directly from the terminal, in order, after the stream stopped delivering. */
  onData: (chunk: Buffer) => void;
  /** Called once when this module takes over reading; the stream must not be paused or resumed after it. */
  onTakeover: () => void;
};

export function keepReadingAfterExit(pty: IPty, handlers: FinalOutputHandlers): void {
  const internals = pty as unknown as { _socket?: unknown; fd?: unknown };
  if (!(internals._socket instanceof Socket) || typeof internals.fd !== "number") return;
  const stream = internals._socket;
  const fd = internals.fd;

  const destroyNow = stream.destroy.bind(stream);
  let takenOverAt: number | null = null;
  let lastDataAt = 0;

  /** Anything the stream has read but not handed out yet (it hands it to its "data" listeners now). */
  const flushStreamBuffer = () => {
    while (stream.read() !== null);
  };

  stream.destroy = (error?: Error) => {
    if (stream.destroyed) return stream;
    flushStreamBuffer();
    // A read error is how a fully read terminal normally ends: nothing is left behind it.
    if (error) return destroyNow(error);
    if (takenOverAt === null) {
      takenOverAt = lastDataAt = Date.now();
      handlers.onTakeover();
      stream.pause();
      drain();
    }
    return stream;
  };

  function drain(): void {
    if (stream.destroyed) return;
    let finished = false;
    try {
      // Whatever the stream still picked up is older than what the kernel holds, so it goes first.
      flushStreamBuffer();
      for (let reads = 0; reads < MAX_READS_PER_ROUND; reads++) {
        const chunk = Buffer.allocUnsafe(READ_BYTES);
        const length = readSync(fd, chunk, 0, READ_BYTES, null);
        if (length === 0) {
          finished = true;
          break;
        }
        lastDataAt = Date.now();
        handlers.onData(chunk.subarray(0, length));
      }
    } catch (err) {
      // EAGAIN: empty for now, but still open. Anything else (EIO when the program's side is
      // closed and everything has been read): this is the end.
      finished = (err as NodeJS.ErrnoException).code !== "EAGAIN";
    }
    const now = Date.now();
    if (finished || now - lastDataAt >= QUIET_MS || now - (takenOverAt as number) >= MAX_WAIT_MS) {
      destroyNow();
    } else {
      setTimeout(drain, ROUND_MS);
    }
  }
}
