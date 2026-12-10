import { expect, test } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { Effect, Queue, Stream } from "effect";
import { encodeBlob, encodeBlobFrame, encodeJsonFrame, type Frame, FrameDecoder } from "./frame.ts";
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

// A frame over one blob chunk is gathered piece by piece, each piece copied as it arrives.
test("split-frame-over-a-blob-chunk-decodes-and-is-not-aliased", () => {
  const text = "x".repeat(1024 * 1024);
  const bytes = encodeJsonFrame(text);
  const decoder = new FrameDecoder();
  const cuts = [3, 300_000, 700_000, bytes.byteLength];
  const frames: Array<Frame> = [];
  let from = 0;

  for (const cut of cuts) {
    const chunk = bytes.slice(from, cut);
    frames.push(...decoder.push(chunk));
    chunk.fill(0xff);
    from = cut;
  }

  expect(frames, "large-split-frame").toEqual([{ kind: "json", text }]);
  expect(decoder.pendingBytes, "large-no-pending-bytes").toBe(0);
});
