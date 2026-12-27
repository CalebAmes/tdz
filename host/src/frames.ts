// Framing for the host socket: [1 byte type][4 bytes big-endian payload length][payload].
// Used by the host (main.ts) and by the server's side of the socket (client.ts).

import { FRAME_HEADER_BYTES, MAX_FRAME_BYTES } from "./protocol.ts";

export type Frame = { type: number; payload: Buffer };

/** The byte stream is not a valid frame stream (or a payload is not what its type promises). */
export class FrameError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FrameError";
  }
}

export function encodeFrame(type: number, payload: Uint8Array | string): Buffer {
  const body = typeof payload === "string" ? Buffer.from(payload, "utf8") : payload;
  if (body.length > MAX_FRAME_BYTES) {
    throw new FrameError(`frame payload of ${body.length} bytes exceeds the limit of ${MAX_FRAME_BYTES}`);
  }
  const frame = Buffer.allocUnsafe(FRAME_HEADER_BYTES + body.length);
  frame.writeUInt8(type, 0);
  frame.writeUInt32BE(body.length, 1);
  frame.set(body, FRAME_HEADER_BYTES);
  return frame;
}

export function encodeJsonFrame(type: number, value: unknown): Buffer {
  return encodeFrame(type, JSON.stringify(value));
}

/** Parses a JSON payload into an object; anything else is a FrameError. */
export function decodeJsonPayload(payload: Buffer): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(payload.toString("utf8"));
  } catch {
    throw new FrameError("frame payload is not valid JSON");
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new FrameError("frame payload is not a JSON object");
  }
  return value as Record<string, unknown>;
}

/**
 * Turns a stream of arbitrary chunks back into frames. Frames are handed to `onFrame` synchronously
 * from `push`, in order. A frame that announces more than MAX_FRAME_BYTES makes `push` throw a
 * FrameError (after delivering the complete frames before it); the decoder is unusable from then on,
 * so the caller should drop the connection.
 */
export class FrameDecoder {
  readonly #onFrame: (frame: Frame) => void;
  // Chunks received but not yet consumed. Joined only when they are known to hold a whole header or
  // a whole frame, so a large frame arriving in many small chunks is copied once, not once per chunk.
  #chunks: Buffer[] = [];
  #buffered = 0;
  /** Bytes needed before anything more can be decoded. */
  #needed = FRAME_HEADER_BYTES;
  #failed = false;

  constructor(onFrame: (frame: Frame) => void) {
    this.#onFrame = onFrame;
  }

  push(chunk: Buffer): void {
    if (this.#failed) throw new FrameError("decoder already failed");
    if (chunk.length === 0) return;
    this.#chunks.push(chunk);
    this.#buffered += chunk.length;
    if (this.#buffered < this.#needed) return;

    const data = this.#chunks.length === 1 ? chunk : Buffer.concat(this.#chunks, this.#buffered);
    let offset = 0;
    for (;;) {
      const available = data.length - offset;
      if (available < FRAME_HEADER_BYTES) {
        this.#needed = FRAME_HEADER_BYTES;
        break;
      }
      const length = data.readUInt32BE(offset + 1);
      if (length > MAX_FRAME_BYTES) {
        this.#failed = true;
        this.#chunks = [];
        this.#buffered = 0;
        throw new FrameError(`incoming frame announces ${length} bytes, limit is ${MAX_FRAME_BYTES}`);
      }
      const total = FRAME_HEADER_BYTES + length;
      if (available < total) {
        this.#needed = total;
        break;
      }
      const type = data.readUInt8(offset);
      const payload = data.subarray(offset + FRAME_HEADER_BYTES, offset + total);
      offset += total;
      this.#onFrame({ type, payload });
    }
    const rest = data.subarray(offset);
    this.#chunks = rest.length > 0 ? [rest] : [];
    this.#buffered = rest.length;
  }
}
