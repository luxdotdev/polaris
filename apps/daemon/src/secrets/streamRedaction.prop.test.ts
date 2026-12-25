/** What a stream shows, against what the whole-text redactor hides, after a long run (V-565). */
import { expect, test } from "bun:test";
import { SECRET_MAX_BYTES } from "@polaris/protocol";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { streamRedactor } from "./redaction.ts";
import { sessionRedaction } from "./sessionRedaction.ts";

const base64 = (text: string) => Buffer.from(text, "utf8").toString("base64");

const percent = (text: string) =>
  [...Buffer.from(text, "utf8")].map((byte) => `%${byte.toString(16).padStart(2, "0")}`).join("");

const LAYERS = { base64, percent, escaped: encodeURIComponent };

const secret = gen
  .array(gen.constantFrom(...Array.from("abkzQRX0479_-+/!'")), { minLength: 12, maxLength: 60 })
  .map((chars) => `s7${chars.join("")}`);

const layers = gen.array(gen.constantFrom("base64", "percent", "escaped"), {
  minLength: 0,
  maxLength: 3,
});

/** Longer than the run a stream holds whole. */
const PADDING = 17_000;

const paddings = gen.constantFrom("A", "QUJD", "x9/+", "%41", "0", "Zm9v\n");

const PIECE = 12;

/** Pieces of `payload` that `shown` holds and the padding alone doesn't. */
const pieces = (shown: string, payload: string, padding: string) =>
  Array.from({ length: Math.max(1, payload.length - PIECE + 1) }, (_, at) =>
    payload.slice(at, at + PIECE)
  ).filter((piece) => !padding.includes(piece) && shown.includes(piece));

function streamed(
  live: NonNullable<ReturnType<typeof sessionRedaction>>,
  chunks: ReadonlyArray<string>
) {
  const stream = streamRedactor(() => live);

  return chunks.map((chunk) => stream.push(["s"], chunk)).join("");
}

propTest(
  "a stream shows no piece of a secret the whole text hides, however long the run before it",
  { timeout: 120_000 },
  property(
    secret,
    layers,
    paddings,
    gen.int({ min: 0, max: 3000 }),
    gen.array(gen.int({ min: 0, max: 1000 }), { minLength: 1, maxLength: 4 }),
    (value, applied, unit, extra, cuts) => {
      const live = sessionRedaction([value])!;
      const payload = applied.reduce((text, layer) => LAYERS[layer](text), value);
      const length = PADDING + extra;
      const padding = unit.repeat(Math.ceil(length / unit.length)).slice(0, length);

      if (pieces(live.text(padding + payload), payload, padding).length > 0) return;

      const at = [...new Set(cuts.map((cut) => Math.floor((cut / 1000) * payload.length)))].sort(
        (a, b) => a - b
      );

      const chunks = [
        padding + payload.slice(0, at[0]),
        ...at.map((from, i) => payload.slice(from, at[i + 1])),
        " done\n",
      ];

      expect(pieces(streamed(live, chunks), payload, padding)).toEqual([]);
    }
  )
);

test("a secret in two layers of base64 stays held at every cut after a long run (V-565)", () => {
  const live = sessionRedaction(["s7-kQ4z9XbR0a_7kzQ47Xa0b9zR4kQa7X0z9bRkQ4"])!;
  const payload = base64(base64("s7-kQ4z9XbR0a_7kzQ47Xa0b9zR4kQa7X0z9bRkQ4"));
  const padding = "A".repeat(PADDING);

  for (let cut = 1; cut < payload.length; cut++) {
    const shown = streamed(live, [padding + payload.slice(0, cut), payload.slice(cut), " done\n"]);
    expect(pieces(shown, payload, padding), `cut at ${cut}`).toEqual([]);
    expect(shown).toContain("[secret]");
  }
});

test("a secret whose layered form is longer than the usual run is held too (V-565)", () => {
  const value = Array.from({ length: 1700 }, (_, i) => `k${(i * 7919) % 9973}-`).join("");
  const live = sessionRedaction([value])!;
  const payload = base64(base64(value));
  const padding = "A".repeat(PADDING);
  const at = payload.length - 5;

  expect(payload.length).toBeGreaterThan(16 * 1024);
  expect(live.text(padding + payload)).toBe("[secret]");

  const shown = streamed(live, [padding + payload.slice(0, at), payload.slice(at), " done\n"]);
  expect(pieces(shown, payload, padding)).toEqual([]);
});

test("an endless run still streams, all but a bounded tail (V-565)", () => {
  const live = sessionRedaction(["s7-kQ4z9XbR0a"])!;
  const stream = streamRedactor(() => live);
  const run = "QUJD".repeat(16 * 1024);
  const shown = stream.push(["s"], run);

  expect(run.startsWith(shown)).toBe(true);
  expect(run.length - shown.length).toBe(16 * 1024);
  expect(shown + stream.push(["s"], " done\n")).toBe(`${run} done\n`);
});

/** How a command may spread a secret out, each longer than the run a small secret needs held. */
const SPREAD = {
  "folded at 76 columns": (text: string) => text.match(/.{1,76}/g)!.join("\n"),
  "spaced hex bytes": (text: string) => Buffer.from(text).toString("hex").match(/../g)!.join(" "),
  "a C array": (text: string) =>
    [...Buffer.from(text)].map((byte) => `0x${byte.toString(16).padStart(2, "0")}`).join(", "),
  "decimal bytes, one a line": (text: string) => [...Buffer.from(text)].join("\n"),
};

test.each(Object.entries(SPREAD))(
  "a secret of the largest size is held to its end when it arrives as %s (ENG-1806)",
  (_, spread) => {
    const value = Array.from({ length: 2400 }, (_, i) => `k:${(i * 7919) % 9973}!-`)
      .join("")
      .slice(0, SECRET_MAX_BYTES);

    const live = sessionRedaction([value])!;
    const payload = spread(value);
    expect(payload.length).toBeGreaterThan(16 * 1024);
    expect(live.text(`$ x\n${payload}\n`)).toBe("$ x\n[secret]\n");

    for (const cut of [payload.length >> 1, payload.length - 5]) {
      const chunks = [`$ x\n${payload.slice(0, cut)}`, payload.slice(cut), "\ndone\n"];

      expect(streamed(live, chunks), `cut at ${cut}`).toBe("$ x\n[secret]\ndone\n");
    }
  },
  60_000
);
