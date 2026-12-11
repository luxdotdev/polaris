import { expect, test } from "bun:test";
import { masker } from "../requests/record.ts";
import { streamRedactor } from "./redaction.ts";
import { sessionRedaction } from "./sessionRedaction.ts";

const SIZE = 1024 * 1024;

/** The small run is an eighth of SIZE. */
const STEP = 8;

/** Under this a run is timer and GC noise; quadratic work on these sizes takes seconds. */
const FLOOR_MS = 200;

/** Linear work grows 8× from an eighth of the size to all of it, quadratic 64×; this splits them. */
const MAX_GROWTH = 24;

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

/** The median time of three runs, each on a freshly built text, so no run reuses another's string. */
const medianMs = (make: (size: number) => string, size: number, run: (text: string) => void) => {
  const times = [0, 1, 2].map(() => {
    const text = make(size);
    const started = performance.now();
    run(text);

    return performance.now() - started;
  });

  return times.sort((a, b) => a - b)[1]!;
};

/** A ratio, not a budget: a slow or loaded runner slows both sizes alike (ENG-1444). */
const expectLinear = (make: (size: number) => string, run: (text: string) => void) => {
  run(make(SIZE / STEP));

  const measure = () => {
    const quarter = medianMs(make, SIZE / STEP, run);
    const full = medianMs(make, SIZE, run);

    return { full, limit: Math.max(MAX_GROWTH * quarter, FLOOR_MS), quarter };
  };

  // A load spike rarely lands twice; a quadratic fails both.
  const first = measure();
  const { full, limit, quarter } = first.full < first.limit ? first : measure();

  expect(full, `${quarter.toFixed(0)} ms at 128 KiB, ${full.toFixed(0)} ms at 1 MiB`).toBeLessThan(
    limit
  );
};

const VIEWS = {
  live: (text: string) => live.text(text),
  send: (text: string) => send.text(text),
  stream: (text: string) => {
    const stream = streamRedactor(() => live);

    for (let at = 0; at < text.length; at += 4096) stream.push(["s"], text.slice(at, at + 4096));
  },
};

test.each(
  Object.entries(UNITS).flatMap(([name, unit]) =>
    Object.entries(VIEWS).map(([view, run]) => [name, view, unit, run] as const)
  )
)(
  "%s redacts in linear time in the %s view (V-298)",
  (_, __, unit, run) => {
    expectLinear((size) => unit.repeat(Math.ceil(size / unit.length)).slice(0, size), run);
  },
  60_000
);
