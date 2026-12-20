import { expect, test } from "bun:test";
import { Schema } from "effect";
import { ArchiveChunk } from "./rpc.ts";

const wire = Schema.toCodecJson(ArchiveChunk);

const encode = Schema.encodeSync(wire);

const decode = Schema.decodeUnknownSync(wire);

// Only this synchronous call sees the Hermes-like runtime. Use the same compiled codec in both paths.
const portable = <T>(run: () => T) => {
  const to = Object.getOwnPropertyDescriptor(Uint8Array.prototype, "toBase64");
  const from = Object.getOwnPropertyDescriptor(Uint8Array, "fromBase64");

  if (!to || !from) throw new Error("This test needs Bun's native base64 support");

  try {
    Reflect.deleteProperty(Uint8Array.prototype, "toBase64");
    Reflect.deleteProperty(Uint8Array, "fromBase64");

    return run();
  } finally {
    Object.defineProperty(Uint8Array.prototype, "toBase64", to);
    Object.defineProperty(Uint8Array, "fromBase64", from);
  }
};

test.each([0, 1, 2, 3, 131072])(
  "native and portable archive codecs exchange %i bytes with the same padding",
  (length) => {
    const bytes = Uint8Array.from({ length: length + 2 }, (_, i) => i % 256).subarray(
      1,
      length + 1
    );

    const chunk = { bytes, entriesDone: 0, entriesTotal: 1, bytesDone: length };
    const encoded = encode(chunk);
    const fallback = portable(() => encode(chunk));
    expect(encoded).toEqual(fallback);
    expect(encoded).toEqual({ ...chunk, bytes: Buffer.from(bytes).toString("base64") });
    expect(decode(fallback)).toEqual(chunk);
    expect(portable(() => decode(encoded))).toEqual(chunk);
  }
);

test.each(["QQ", "QQ==    ", "?===", "AQ!D"])(
  "archive decoding still rejects malformed base64 %s",
  (bytes) => {
    const chunk = { bytes, entriesDone: 0, entriesTotal: 1, bytesDone: 1 };
    expect(() => decode(chunk)).toThrow();
    expect(() => portable(() => decode(chunk))).toThrow();
  }
);
