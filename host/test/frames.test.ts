import assert from "node:assert/strict";
import { test } from "node:test";
import { FrameDecoder, FrameError, decodeJsonPayload, encodeFrame, encodeJsonFrame } from "../src/frames.ts";
import type { Frame } from "../src/frames.ts";
import { C_INPUT, C_RESIZE, FRAME_HEADER_BYTES, H_OUTPUT, MAX_FRAME_BYTES } from "../src/protocol.ts";

function collect(): { decoder: FrameDecoder; frames: Frame[] } {
  const frames: Frame[] = [];
  return { decoder: new FrameDecoder((frame) => frames.push(frame)), frames };
}

test("a frame is type, big-endian length, payload", () => {
  const frame = encodeFrame(H_OUTPUT, "hé");
  assert.deepEqual([...frame], [H_OUTPUT, 0, 0, 0, 3, 0x68, 0xc3, 0xa9]);
  assert.equal(encodeFrame(C_INPUT, new Uint8Array(0)).length, FRAME_HEADER_BYTES);
});

test("JSON frames round-trip; non-objects are rejected", () => {
  const { decoder, frames } = collect();
  decoder.push(encodeJsonFrame(C_RESIZE, { cols: 100, rows: 30 }));
  assert.equal(frames[0]?.type, C_RESIZE);
  assert.deepEqual(decodeJsonPayload(frames[0]?.payload as Buffer), { cols: 100, rows: 30 });
  assert.throws(() => decodeJsonPayload(Buffer.from("{not json")), FrameError);
  assert.throws(() => decodeJsonPayload(Buffer.from("[1,2]")), FrameError);
  assert.throws(() => decodeJsonPayload(Buffer.from("null")), FrameError);
});

test("many frames in one chunk come out in order", () => {
  const { decoder, frames } = collect();
  const sent = ["one", "", "three", "4".repeat(1000)];
  decoder.push(Buffer.concat(sent.map((text) => encodeFrame(H_OUTPUT, text))));
  assert.deepEqual(frames.map((frame) => frame.payload.toString()), sent);
});

test("frames split at every possible byte boundary are reassembled", () => {
  const stream = Buffer.concat([
    encodeFrame(H_OUTPUT, "first payload"),
    encodeFrame(C_INPUT, ""),
    encodeFrame(H_OUTPUT, "日本語 😀"),
  ]);
  for (let cut = 1; cut < stream.length; cut++) {
    const { decoder, frames } = collect();
    decoder.push(stream.subarray(0, cut));
    decoder.push(stream.subarray(cut));
    assert.deepEqual(
      frames.map((frame) => [frame.type, frame.payload.toString()]),
      [[H_OUTPUT, "first payload"], [C_INPUT, ""], [H_OUTPUT, "日本語 😀"]],
      `cut at ${cut}`,
    );
  }
});

test("a stream fed one byte at a time is reassembled", () => {
  const { decoder, frames } = collect();
  const stream = Buffer.concat([encodeFrame(H_OUTPUT, "abc"), encodeFrame(H_OUTPUT, "defgh")]);
  for (const byte of stream) decoder.push(Buffer.from([byte]));
  assert.deepEqual(frames.map((frame) => frame.payload.toString()), ["abc", "defgh"]);
});

test("a large frame arriving in small chunks is delivered intact", () => {
  const { decoder, frames } = collect();
  const payload = Buffer.alloc(3 * 1024 * 1024, 7);
  const stream = encodeFrame(H_OUTPUT, payload);
  for (let offset = 0; offset < stream.length; offset += 4096) decoder.push(stream.subarray(offset, offset + 4096));
  assert.equal(frames.length, 1);
  assert.ok(frames[0]?.payload.equals(payload));
});

test("an oversize frame is rejected, after the frames before it were delivered", () => {
  const { decoder, frames } = collect();
  const header = Buffer.alloc(FRAME_HEADER_BYTES);
  header.writeUInt8(C_INPUT, 0);
  header.writeUInt32BE(MAX_FRAME_BYTES + 1, 1);
  assert.throws(() => decoder.push(Buffer.concat([encodeFrame(C_INPUT, "ok"), header])), FrameError);
  assert.deepEqual(frames.map((frame) => frame.payload.toString()), ["ok"]);
  // Once out of step a decoder cannot be trusted again.
  assert.throws(() => decoder.push(encodeFrame(C_INPUT, "later")), FrameError);
});

test("a frame of exactly the maximum size is accepted; encoding a larger one is refused", () => {
  const { decoder, frames } = collect();
  decoder.push(encodeFrame(H_OUTPUT, Buffer.alloc(MAX_FRAME_BYTES)));
  assert.equal(frames[0]?.payload.length, MAX_FRAME_BYTES);
  assert.throws(() => encodeFrame(H_OUTPUT, Buffer.alloc(MAX_FRAME_BYTES + 1)), FrameError);
});
