import { expect } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { readLines } from "./lines.ts";

const text = gen
  .array(gen.constantFrom("a", "\n", "\r", "é", "😀", " "), { maxLength: 16 })
  .map((cs) => cs.join(""));

const cuts = gen.array(gen.int({ min: 0, max: 40 }), { maxLength: 6 });

async function* chunks(bytes: Uint8Array, at: ReadonlyArray<number>) {
  const points = [...new Set(at.map((c) => Math.min(c, bytes.length)))].sort((a, b) => a - b);
  let from = 0;

  for (const p of [...points, bytes.length]) {
    yield bytes.slice(from, p);
    from = p;
  }
}

propTest(
  "readLines over any chunking equals splitting the whole text",
  property(text, cuts, async (t, at) => {
    const got: Array<string> = [];

    for await (const line of readLines(chunks(new TextEncoder().encode(t), at), {
      unterminated: true,
    }))
      got.push(line);
    const want = t.split("\n");

    if (want.at(-1) === "") want.pop();
    expect(got, "lines").toEqual(want);
  })
);
