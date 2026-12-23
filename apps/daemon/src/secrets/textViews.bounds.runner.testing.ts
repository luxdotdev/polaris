import { masker } from "../requests/record.ts";
import { streamRedactor } from "./redaction.ts";
import { sessionRedaction } from "./sessionRedaction.ts";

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

const VIEWS = {
  live: (text: string) => live.text(text),
  send: (text: string) => send.text(text),
  stream: (text: string) => {
    const stream = streamRedactor(() => live);

    for (let at = 0; at < text.length; at += 4096) stream.push(["s"], text.slice(at, at + 4096));
  },
};

const size = 1024 * 1024;

for (const [name, unit] of Object.entries(UNITS)) {
  for (const [view, run] of Object.entries(VIEWS)) {
    console.log(`${name}: ${view}`);
    run(unit.repeat(Math.ceil(size / unit.length)).slice(0, size));
  }
}

console.log("All redaction views finished");
