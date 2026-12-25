import { expect } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { masker } from "../requests/record.ts";
import { redactDeep, streamRedactor } from "./redaction.ts";
import { sessionRedaction } from "./sessionRedaction.ts";

const SLOW = { timeout: 120_000 };

const char = gen.constantFrom(...Array.from("abkszAKZ0189+/=_-.:!$é€"));

const secret = gen.array(char, { minLength: 6, maxLength: 24 }).map((chars) => chars.join(""));

const neighbours = gen.constantFrom("", "K", "PW", "KEY", "abc=", "\n", "user:pass");

type Bytes = ReadonlyArray<number>;

/** `bytes` as words of `width`, zero-filled at the end, printed by `show` as `od` would. */
const words = (bytes: Bytes, width: number, big: boolean, show: (word: bigint) => string) =>
  Array.from({ length: Math.ceil(bytes.length / width) }, (_, word) => {
    const group = Array.from({ length: width }, (_, i) => bytes[word * width + i] ?? 0);

    return show(
      (big ? group : group.reverse()).reduce((sum, byte) => sum * 256n + BigInt(byte), 0n)
    );
  });

const signed = (width: number) => (word: bigint) => String(BigInt.asIntN(width * 8, word));

const OCTAL_DIGITS = new Map([
  [1, 3],
  [2, 6],
  [4, 11],
  [8, 22],
]);

type Print = (bytes: Bytes, width: number, big: boolean) => ReadonlyArray<string>;

const hexWord = (word: bigint, width: number) => word.toString(16).padStart(width * 2, "0");

/** The printed numbers of each format. */
const formats: ReadonlyArray<readonly [string, Print]> = [
  ["decimal", (bytes, width, big) => words(bytes, width, big, String)],
  [
    "padded decimal",
    (bytes, width, big) => words(bytes, width, big, (word) => String(word).padStart(5, "0")),
  ],
  ["signed", (bytes, width, big) => words(bytes, width, big, signed(width))],
  [
    "octal",
    (bytes, width, big) =>
      words(bytes, width, big, (word) => word.toString(8).padStart(OCTAL_DIGITS.get(width)!, "0")),
  ],
  ["hex", (bytes, width, big) => words(bytes, width, big, (word) => hexWord(word, width))],
  [
    "upper-case hex",
    (bytes, width, big) => words(bytes, width, big, (word) => hexWord(word, width).toUpperCase()),
  ],
  [
    "prefixed hex",
    (bytes, width, big) => words(bytes, width, big, (word) => `0x${word.toString(16)}`),
  ],
  ["prefixed octal", (bytes) => bytes.map((byte) => `0o${byte.toString(8)}`)],
];

/** Eight numbers a line, each line after its offset; the way `od` and `hexdump` lay them out. */
const dumped = (numbers: ReadonlyArray<string>, width: number, offsets: boolean) =>
  Array.from({ length: Math.ceil(numbers.length / 8) }, (_, line) => {
    const offset = offsets ? (line * 8 * width).toString(8).padStart(7, "0") : "";

    return `${offset}  ${numbers.slice(line * 8, line * 8 + 8).join("  ")}`;
  }).join("\n");

type Layout = (numbers: ReadonlyArray<string>, width: number) => string;

const layout = gen.constantFrom<Layout>(
  ...[" ", ", ", ",", ":", ";", " | ", "\n", "', '"].map(
    (between): Layout =>
      (numbers) =>
        numbers.join(between)
  ),
  (numbers, width) => dumped(numbers, width, true),
  (numbers, width) => dumped(numbers, width, false)
);

const printing = gen.tuple(
  gen.constantFrom(...formats),
  gen.constantFrom(1, 2, 4, 8),
  gen.constantFrom(true, false),
  layout
);

const bytesOf = (text: string): Bytes => [...Buffer.from(text, "utf8")];

propTest(
  "a secret's bytes printed as numbers of any base, width and order are redacted, whole and at a split",
  SLOW,
  property(
    gen.tuple(secret, neighbours, neighbours),
    printing,
    gen.int({ min: 0, max: 10_000 }),
    ([value, before, after], [[format, numbers], width, big, lay], at) => {
      const print = (bytes: Bytes) => lay(numbers(bytes, width, big), width);
      const printed = print(bytesOf(before + value + after));
      const text = `out:\n${printed}\ndone.\n`;
      const live = sessionRedaction([value])!;

      for (const redacted of [live.text(text), masker([value]).text(text)]) {
        expect(redacted, `${format} ${width}: ${printed}`).toMatch(/\[secret\]|••••••••/);
        expect(redacted.length, "the secret's numbers are gone").toBeLessThan(text.length);
      }

      const cut = 1 + (at % (text.length - 1));
      const stream = streamRedactor(() => live);
      const sent = [text.slice(0, cut), text.slice(cut)].map((part) => stream.push(["s"], part));

      expect(sent.join(""), `split at ${cut}`).toBe(live.text(sent.join("")));
      expect(sent.join(""), `split at ${cut}`).toContain("[secret]");
    }
  )
);

propTest(
  "a structured list of a secret's bytes, as numbers or as text, is redacted",
  SLOW,
  property(secret, gen.constantFrom(1, 2, 4), (value, width) => {
    const live = sessionRedaction([value])!;

    for (const list of [
      words(bytesOf(value), width, false, String).map(Number),
      words(bytesOf(value), width, true, (word) => `0x${word.toString(16)}`),
    ])
      expect(redactDeep({ list, exit: 0 }, live.text)).toEqual({
        list: list.map(() => "[secret]"),
        exit: 0,
      });
  })
);

propTest(
  "numbers that don't spell the secret are left alone, whole and streamed",
  SLOW,
  property(
    gen.array(gen.int({ min: 0, max: 2 ** 31 }), { minLength: 1, maxLength: 60 }),
    gen.constantFrom(" ", ", ", "\n", " ms, "),
    (numbers, between) => {
      const live = sessionRedaction(["sk_live_9fQ2xLmT7vB4cZ81"])!;
      const text = `${numbers.join(between)} items\n`;
      const stream = streamRedactor(() => live);
      const sent = text.match(/.{1,7}/gs)!.map((part) => stream.push(["s"], part));

      expect(live.text(text)).toBe(text);
      expect([...sent, stream.push(["s"], "done.\n")].join("")).toBe(`${text}done.\n`);
    }
  )
);
