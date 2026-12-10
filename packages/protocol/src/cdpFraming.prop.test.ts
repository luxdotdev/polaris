import { expect, test } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import {
  type CdpJson,
  type CdpMessage,
  CdpMessageDecoder,
  encodeCdpMessage,
} from "./cdpFraming.ts";

const smallTextGen = gen.stringOf(gen.constantFrom("a", "b", "1", "\n", "é", '"', "\\", " "), {
  minLength: 0,
  maxLength: 8,
});

const jsonLeafGen = gen.oneOf(
  gen.constant(null),
  gen.bool(),
  gen.int({ min: -5, max: 5 }),
  smallTextGen
);

const jsonValueGen = gen.oneOf(
  jsonLeafGen,
  gen.array(jsonLeafGen, { minLength: 0, maxLength: 3 }),
  gen.record({ k: jsonLeafGen })
);

interface MutableCdpMessage {
  id?: number | string | null;
  method?: string;
  params?: CdpJson;
  sessionId?: string;
  result?: CdpJson;
  error?: { readonly code: number; readonly message: string };
}

const cdpMessageGen = gen
  .record({
    hasId: gen.bool(),
    id: gen.oneOf(gen.int({ min: 0, max: 10 }), smallTextGen, gen.constant(null)),
    hasMethod: gen.bool(),
    method: smallTextGen,
    hasParams: gen.bool(),
    params: jsonValueGen,
    hasSessionId: gen.bool(),
    sessionId: smallTextGen,
    hasResult: gen.bool(),
    result: jsonValueGen,
    hasError: gen.bool(),
    errorCode: gen.int({ min: -32700, max: 0 }),
    errorMessage: smallTextGen,
  })
  .map((r): CdpMessage => {
    const message: MutableCdpMessage = {};

    if (r.hasId) message.id = r.id;

    if (r.hasMethod) message.method = r.method;

    if (r.hasParams) message.params = r.params;

    if (r.hasSessionId) message.sessionId = r.sessionId;

    if (r.hasResult) message.result = r.result;

    if (r.hasError) message.error = { code: r.errorCode, message: r.errorMessage };

    return message;
  });

const messageListGen = gen.array(cdpMessageGen, { minLength: 1, maxLength: 6 });

const cutsGen = gen.array(gen.int({ min: 0, max: 160 }), { minLength: 0, maxLength: 10 });

const encodeAll = (messages: ReadonlyArray<CdpMessage>): Uint8Array => {
  const parts = messages.map((m) => encodeCdpMessage(m));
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
  "CdpMessageDecoder yields the same messages under any chunking",
  property(messageListGen, cutsGen, (messages, cuts) => {
    const wire = encodeAll(messages);
    const whole = new CdpMessageDecoder().feed(wire.slice());
    const decoder = new CdpMessageDecoder();
    const got: Array<CdpMessage> = [];

    for (const chunk of sliceAt(wire, cuts)) got.push(...decoder.feed(chunk));

    expect(got, "chunked-equals-input").toEqual(messages);
    expect(got, "chunked-equals-whole").toEqual([...whole]);
  })
);

// ENG-1441: CdpMessageDecoder.hold stores chunk.subarray(start) by reference (cdpFraming.ts:81,91),
// so mutating a partial chunk after feed() corrupts the pending message.
test.failing("known bug: cdp-decoder-pending-chunk-aliasing", () => {
  const wire = encodeCdpMessage({});
  const head = wire.slice(0, 1);
  const tail = wire.slice(1);
  const decoder = new CdpMessageDecoder();
  expect(decoder.feed(head), "head-incomplete").toEqual([]);
  head.fill(0x58);
  expect(decoder.feed(tail), "split-message-unchanged").toEqual([{}]);
});
