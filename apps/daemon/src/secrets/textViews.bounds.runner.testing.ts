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
  "html entity": "&amp;",
  "escaped quote splice": "'\\\\''",
  "escape cut short": "'\\u00",
  "percent layers": "%25",
  percent: "%",
  "percent escape": "%41",
  bar: "|",
  "dump line of bars": "00000000 |",
  "byte list": "115, ",
  "byte list with colons": "115:107:(95);",
  "hex byte list": "0x73, 0x6b,\n",
  "decimal words": "27507 27743 ",
  "eight-byte words": "6874030601412766579 ",
  "negative numbers": "-27507 ",
  "dump lines of words": "0000000   27507   27743   26998\n",
  "separated hex": "6b:",
  "one long hex number": "6b",
  "numbers and spaces": "1               ",
  "quoted dump line": "> 00000000: 7365 6372 6574  secret\n",
  "dump line": "00000000: 7365 6372 6574  secret\n",
  "coloured dump line": "\u001b[32m00000000:\u001b[0m 7365 6372 6574  secret\n",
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

const VIEWS = new Map([
  ["live", (text: string) => void live.text(text)],
  ["send", (text: string) => void send.truncatedBody(text)],
  [
    "stream",
    (text: string) => {
      const stream = streamRedactor(() => live);

      for (let at = 0; at < text.length; at += 4096) stream.push(["s"], text.slice(at, at + 4096));
    },
  ],
]);

const size = 1024 * 1024;

const view = process.argv[2] ?? "";

const run = VIEWS.get(view);

if (run === undefined) throw new Error(`No redaction view named ${view}`);

for (const [name, unit] of Object.entries(UNITS)) {
  console.log(`${name}: ${view}`);
  run(unit.repeat(Math.ceil(size / unit.length)).slice(0, size));
}

console.log(`All inputs finished: ${view}`);
