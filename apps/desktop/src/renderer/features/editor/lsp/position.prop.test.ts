import { expect } from "bun:test";
import { Text } from "@codemirror/state";
import type { LanguagePositionEncoding } from "@polaris/protocol";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { offsetAt, positionAt } from "./position.ts";

type Encoding = typeof LanguagePositionEncoding.Type;

const ENCODINGS: ReadonlyArray<Encoding> = ["utf-8", "utf-16", "utf-32"];

const encodingGen = gen.constantFrom<Encoding>(...ENCODINGS);

// Mix of 1-, 2-, 3-, 4-byte UTF-8 code points and lone surrogates (WTF-16).
const UNIT = gen.constantFrom(
  "a",
  "Z",
  "\t",
  "é",
  "Ω",
  "中",
  "€",
  "😀",
  "🚀",
  "𐐷",
  "\ud800",
  "\udc00"
);

const lineText = gen.stringOf(UNIT, { minLength: 0, maxLength: 10 });

const docLines = gen.array(lineText, { minLength: 1, maxLength: 5 });

const encoder = new TextEncoder();

/** Independent oracle for LSP character count of a line prefix. */
const encodedLength = (prefix: string, encoding: Encoding): number => {
  if (encoding === "utf-16") return prefix.length;

  if (encoding === "utf-32") return Array.from(prefix).length;

  return encoder.encode(prefix).length;
};

/** True when `idx` inside `text` lands on the trailing unit of a surrogate pair. */
const splitsCodePoint = (text: string, idx: number): boolean => {
  if (idx <= 0 || idx >= text.length) return false;
  const prev = text.charCodeAt(idx - 1);
  const curr = text.charCodeAt(idx);

  return prev >= 0xd800 && prev <= 0xdbff && curr >= 0xdc00 && curr <= 0xdfff;
};

/** One seed for every run, so a failure here is the change's own; tear explores others by hand. */
const SEED = 1740;

propTest(
  "positionAt and offsetAt round-trip at every valid offset and throw only on split code points",
  { seed: SEED },
  property(docLines, encodingGen, (lines, encoding, cx) => {
    const doc = Text.of(lines);
    let splits = 0;

    for (let offset = 0; offset <= doc.length; offset++) {
      const line = doc.lineAt(offset);
      const local = offset - line.from;

      if (splitsCodePoint(line.text, local)) {
        splits++;
        expect(() => positionAt(doc, offset, encoding), "throws-on-split-surrogate").toThrow(
          RangeError
        );
        continue;
      }

      const pos = positionAt(doc, offset, encoding);
      expect(pos.line, "line-index-matches").toBe(line.number - 1);
      expect(pos.character, "character-matches-oracle").toBe(
        encodedLength(line.text.slice(0, local), encoding)
      );
      expect(offsetAt(doc, pos, encoding), "offsetAt-round-trips-positionAt").toBe(offset);
    }

    cx.collect(splits > 0 ? "has-surrogate-pair" : "bmp-only");
  })
);

propTest(
  "offsetAt accepts every code-point boundary and throws on every split character index",
  { seed: SEED },
  property(docLines, encodingGen, (lines, encoding) => {
    const doc = Text.of(lines);

    for (let lineIdx = 0; lineIdx < doc.lines; lineIdx++) {
      const line = doc.line(lineIdx + 1);
      const valid = new Map<number, number>();
      let local = 0;

      for (const point of line.text) {
        valid.set(encodedLength(line.text.slice(0, local), encoding), line.from + local);
        local += point.length;
      }

      const maxChar = encodedLength(line.text, encoding);
      valid.set(maxChar, line.to);

      for (let ch = 0; ch <= maxChar; ch++) {
        const expectedOffset = valid.get(ch);

        if (expectedOffset === undefined) {
          expect(
            () => offsetAt(doc, { line: lineIdx, character: ch }, encoding),
            "offsetAt-throws-on-split-unit"
          ).toThrow(RangeError);
        } else {
          const got = offsetAt(doc, { line: lineIdx, character: ch }, encoding);
          expect(got, "offsetAt-matches-boundary").toBe(expectedOffset);
          expect(positionAt(doc, got, encoding), "positionAt-round-trips-offsetAt").toEqual({
            line: lineIdx,
            character: ch,
          });
        }
      }

      expect(
        () => offsetAt(doc, { line: lineIdx, character: maxChar + 1 }, encoding),
        "offsetAt-throws-past-eol"
      ).toThrow(RangeError);
    }
  })
);

propTest(
  "positionAt and offsetAt reject out-of-range offsets and lines",
  { seed: SEED },
  property(
    docLines,
    encodingGen,
    gen.constantFrom(-1, -10, 0.5, Number.NaN),
    (lines, encoding, bad) => {
      const doc = Text.of(lines);

      expect(() => positionAt(doc, bad, encoding), "positionAt-rejects-bad-offset").toThrow(
        RangeError
      );
      expect(
        () => positionAt(doc, doc.length + 1, encoding),
        "positionAt-rejects-past-eof"
      ).toThrow(RangeError);
      expect(
        () => offsetAt(doc, { line: bad, character: 0 }, encoding),
        "offsetAt-rejects-bad-line"
      ).toThrow(RangeError);
      expect(
        () => offsetAt(doc, { line: doc.lines, character: 0 }, encoding),
        "offsetAt-rejects-line-past-end"
      ).toThrow(RangeError);
    }
  )
);
