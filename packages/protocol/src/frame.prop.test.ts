import { expect, test } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { Effect, Queue, Stream } from "effect";
import {
  EAGER_FRAME_BYTES,
  encodeBlob,
  encodeBlobFrame,
  encodeJsonFrame,
  type Frame,
  FrameDecoder,
} from "./frame.ts";
import { makeWire } from "./wire.ts";

const textGen = gen.stringOf(gen.constantFrom("a", "1", "{", "}", "\n", "é", "😀", '"'), {
  minLength: 0,
  maxLength: 12,
});

const blobIdGen = gen.stringOf(gen.constantFrom("a", "b", "0", "-", "é"), {
  minLength: 0,
  maxLength: 8,
});

const jsonFrameGen = textGen.map((text): Frame => ({ kind: "json", text }));

const blobFrameGen = gen
  .record({
    blobId: blobIdGen,
    bytes: gen.bytes({ minLength: 0, maxLength: 20 }),
    final: gen.bool(),
    aborted: gen.bool(),
  })
  .map((b): Frame => ({ kind: "blob", ...b }));

const frameListGen = gen.array(gen.oneOf(jsonFrameGen, blobFrameGen), {
  minLength: 1,
  maxLength: 6,
});

const cutsGen = gen.array(gen.int({ min: 0, max: 120 }), { minLength: 0, maxLength: 10 });

const encodeAll = (frames: ReadonlyArray<Frame>): Uint8Array => {
  const parts = frames.map((f) =>
    f.kind === "json"
      ? encodeJsonFrame(f.text)
      : encodeBlobFrame(f.blobId, f.bytes, f.final, f.aborted)
  );

  const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  let offset = 0;

  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }

  return out;
};

const sliceAt = (wire: Uint8Array, rawCuts: ReadonlyArray<number>): Array<Uint8Array> => {
  const points = rawCuts.map((c) => Math.min(c, wire.byteLength)).sort((a, b) => a - b);
  const chunks: Array<Uint8Array> = [];
  let from = 0;

  for (const to of [...points, wire.byteLength]) {
    chunks.push(wire.slice(from, to));
    from = to;
  }

  return chunks;
};

propTest(
  "FrameDecoder yields the same frames under any chunking",
  property(frameListGen, cutsGen, (frames, cuts) => {
    const wire = encodeAll(frames);
    const whole = new FrameDecoder().push(wire.slice());
    const decoder = new FrameDecoder();
    const got: Array<Frame> = [];

    for (const chunk of sliceAt(wire, cuts)) got.push(...decoder.push(chunk));

    expect(decoder.pendingBytes, "no-pending-bytes").toBe(0);
    expect(got, "chunked-equals-input").toEqual(frames);
    expect(got, "chunked-equals-whole").toEqual(whole);
  })
);

propTest(
  "encodeBlob reassembles to the original bytes under any chunking",
  property(blobIdGen, gen.bytes({ minLength: 0, maxLength: 64 }), cutsGen, (id, bytes, cuts) => {
    const encoded = [...encodeBlob(id, bytes)];
    const wire = new Uint8Array(encoded.reduce((n, f) => n + f.byteLength, 0));
    let offset = 0;

    for (const part of encoded) {
      wire.set(part, offset);
      offset += part.byteLength;
    }

    const decoder = new FrameDecoder();
    const got: Array<Frame> = [];

    for (const chunk of sliceAt(wire, cuts)) got.push(...decoder.push(chunk));

    expect(decoder.pendingBytes, "blob-no-pending-bytes").toBe(0);
    expect(got.length, "blob-at-least-one-frame").toBeGreaterThanOrEqual(1);
    const blobs = got.filter((f): f is Extract<Frame, { kind: "blob" }> => f.kind === "blob");
    expect(blobs.length, "all-blob-frames").toBe(got.length);
    expect(blobs.at(-1)?.final, "last-frame-final").toBe(true);
    expect(
      blobs.slice(0, -1).every((b) => !b.final),
      "earlier-frames-not-final"
    ).toBe(true);
    expect(
      blobs.every((b) => b.blobId === id && !b.aborted),
      "blob-id-and-not-aborted"
    ).toBe(true);

    const joined = new Uint8Array(blobs.reduce((n, b) => n + b.bytes.byteLength, 0));
    let pos = 0;

    for (const b of blobs) {
      joined.set(b.bytes, pos);
      pos += b.bytes.byteLength;
    }

    expect(joined, "blob-bytes-match").toEqual(new Uint8Array(bytes));
  })
);

// ENG-1478: a blob frame inside one chunk is copied out, so the caller may reuse its buffer.
test("frame-decoder-returned-blob-is-not-aliased", () => {
  const payload = new Uint8Array([0]);
  const chunk = encodeBlobFrame("", payload, false, false);
  const decoder = new FrameDecoder();
  const [frame] = decoder.push(chunk);
  chunk.fill(0xff);
  expect(frame, "returned-blob-unchanged").toEqual({
    kind: "blob",
    blobId: "",
    bytes: new Uint8Array([0]),
    final: false,
    aborted: false,
  });
});

// ENG-1478: a partial frame left in the decoder is copied, so the caller may reuse its chunk.
test("frame-decoder-pending-chunk-is-not-aliased", () => {
  const wire = encodeJsonFrame("ok");
  const head = wire.slice(0, 1);
  const tail = wire.slice(1);
  const decoder = new FrameDecoder();
  expect(decoder.push(head), "head-incomplete").toEqual([]);
  head.fill(0xff);
  expect(decoder.push(tail), "split-frame-unchanged").toEqual([{ kind: "json", text: "ok" }]);
});

// ENG-1478: a buffered incoming blob survives the transport reusing its chunk.
test("wire-incoming-blob-buffer-is-not-aliased", async () => {
  const got = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const incoming = yield* Queue.unbounded<Uint8Array>();
        const payload = new Uint8Array(16).fill(0x2a);
        const frame = encodeBlobFrame("b", payload, true, false);

        const wire = yield* makeWire(
          { incoming: Stream.fromQueue(incoming), write: () => Effect.void, close: Effect.void },
          () => Effect.void
        );

        yield* Queue.offer(incoming, frame);
        yield* Effect.yieldNow;
        frame.fill(0xff);

        return yield* wire.takeBlob("b");
      })
    )
  );

  expect(got, "wire-blob-unchanged").toEqual(new Uint8Array(16).fill(0x2a));
});

/** `bytes` as a Node Buffer viewing the middle of a much larger store, as socket reads arrive. */
const inLargeBuffer = (bytes: Uint8Array): Buffer => {
  const store = new ArrayBuffer(bytes.byteLength + 2 * 1024 * 1024);
  const view = Buffer.from(store, 1024 * 1024, bytes.byteLength);
  view.set(bytes);

  return view;
};

const onlyBlob = (frames: ReadonlyArray<Frame>): Extract<Frame, { kind: "blob" }> => {
  const [frame] = frames;

  if (frames.length !== 1 || frame?.kind !== "blob") throw new Error("expected one blob frame");

  return frame;
};

// ENG-1478: a Buffer's own `slice` is a view, so a blob frame inside one must still be copied out.
test("a blob frame inside a large Node Buffer is copied out and keeps none of its store", () => {
  const payload = new Uint8Array(64).fill(0x2a);
  const chunk = inLargeBuffer(encodeBlobFrame("b", payload, true));
  const frame = onlyBlob(new FrameDecoder().push(chunk));
  chunk.fill(0xff);

  expect(frame.bytes, "buffer-blob-unchanged").toEqual(payload);
  expect(frame.bytes.buffer.byteLength, "buffer-blob-owns-exact-store").toBe(payload.byteLength);
});

// ENG-1478: a header alone reserves one eager buffer; past it the frame moves once to its own size.
test("a split frame reserves one eager buffer, then exactly its own size", () => {
  const payload = Uint8Array.from({ length: 1024 * 1024 }, (_, i) => i % 251);
  const bytes = encodeBlobFrame("b", payload, true);
  const decoder = new FrameDecoder();
  const reserved: Array<number> = [];
  const frames: Array<Frame> = [];
  const cuts = [5, 64 * 1024, EAGER_FRAME_BYTES, EAGER_FRAME_BYTES + 1, 700_000, bytes.byteLength];
  let from = 0;

  for (const cut of cuts) {
    const chunk = inLargeBuffer(bytes.subarray(from, cut));
    frames.push(...decoder.push(chunk));
    chunk.fill(0xff);
    reserved.push(decoder.reservedBytes);
    from = cut;
  }

  const frame = onlyBlob(frames);
  expect(reserved, "split-frame-reservations").toEqual([
    EAGER_FRAME_BYTES,
    EAGER_FRAME_BYTES,
    EAGER_FRAME_BYTES,
    bytes.byteLength,
    bytes.byteLength,
    0,
  ]);
  expect(frame.bytes, "split-frame-bytes").toEqual(payload);
  expect(frame.bytes.buffer.byteLength, "split-frame-owns-its-store").toBe(bytes.byteLength);
  expect(decoder.pendingBytes, "split-no-pending-bytes").toBe(0);
});

// A frame no larger than the eager buffer is gathered in a buffer of exactly its size.
test("a small split frame reserves exactly its own size", () => {
  const bytes = encodeJsonFrame("x".repeat(1000));
  const decoder = new FrameDecoder();
  expect(decoder.push(bytes.subarray(0, 2)), "small-head").toEqual([]);
  expect(decoder.reservedBytes, "small-before-length").toBe(0);
  expect(decoder.push(bytes.subarray(2, 600)), "small-middle").toEqual([]);
  expect(decoder.reservedBytes, "small-reserved").toBe(bytes.byteLength);
  expect(decoder.push(bytes.subarray(600)), "small-whole").toEqual([
    { kind: "json", text: "x".repeat(1000) },
  ]);
});
