import { expect, test } from "bun:test";
import { masker } from "../requests/record.ts";
import { streamRedactor } from "./redaction.ts";
import { sessionRedaction } from "./sessionRedaction.ts";

const MIB = 1024 * 1024;

/** Quadratic work on 1 MiB takes minutes; linear work takes well under a second, also under load. */
const BOUND_MS = 5_000;

const live = sessionRedaction(["sk_live_9fQ2xLmT7vB4cZ81", "4821"])!;

const send = masker(["p@ss'w/rd+1 Zq"], live);

/** Units that each view, escape decoder or run scan reads specially, repeated to 1 MiB. */
const UNITS = {
  backslash: "\\",
  "backslash u": "\\u",
  "backslash quote": "\\'",
  quote: "'",
  "quote splice": "'\\''",
  ampersand: "&",
  "html entity start": "&#",
  percent: "%",
  "percent escape": "%41",
  bar: "|",
  "dump line of bars": "00000000 |",
  "dump line": "00000000: 7365 6372 6574  secret\n",
  escape: "\u001b",
  "csi start": "\u001b[",
  "osc start": "\u001b]",
  base64: "QUJD",
  "base64 line": "QUJDREVGR0hJSktMTU5PUA==\n",
  space: " ",
  newline: "\n",
  digit: "4",
  letter: "s",
};

const elapsed = (run: () => void) => {
  const started = performance.now();
  run();

  return performance.now() - started;
};

test.each(Object.entries(UNITS))(
  "1 MiB of %s redacts in linear time (V-298)",
  (_, unit) => {
    const text = unit.repeat(Math.ceil(MIB / unit.length)).slice(0, MIB);
    const stream = streamRedactor(() => live);

    expect(elapsed(() => live.text(text))).toBeLessThan(BOUND_MS);
    expect(elapsed(() => send.text(text))).toBeLessThan(BOUND_MS);
    expect(
      elapsed(() => {
        for (let at = 0; at < text.length; at += 4096)
          stream.push(["s"], text.slice(at, at + 4096));
      })
    ).toBeLessThan(BOUND_MS);
  },
  60_000
);
