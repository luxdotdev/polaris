import { expect } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { callHeading, framedCallTexts, rewriteSizedCallTexts } from "./callFrames.ts";

// Blocks that can look like headings and separators, with `S` standing for a secret.
const blockChar = gen.constantFrom("a", "S", "\n", "#", "1", "2", " ", "o", "k", ":", "[", "]");

const block = gen.array(blockChar, { maxLength: 12 }).map((chars) => chars.join(""));

const frames = gen.array(gen.array(block, { maxLength: 3 }), { minLength: 1, maxLength: 3 });

/** Whether each piece starts a new text or is flattened onto the one before. */
const cuts = gen.array(gen.constantFrom(true, false), { minLength: 12, maxLength: 12 });

const replacement = gen.constantFrom("", "[secret]", "SS");

propTest(
  "a rewritten batch reads as the same frames with every block changed, in the layout it came in",
  property(frames, cuts, replacement, (blocks, cut, marker) => {
    const tools = blocks.map((_, index) => `server.tool${index}`);
    const change = (text: string) => text.replaceAll("S", marker);

    const pieces = blocks.flatMap((texts, index) => [
      callHeading(
        index,
        tools[index]!,
        index % 2 === 0,
        texts.map((text) => text.length)
      ),
      ...texts,
    ]);

    const texts: string[] = [];

    for (const [index, piece] of pieces.entries()) {
      if (index === 0 || cut[index % cut.length] === true) texts.push(piece);
      else texts.push(`${texts.pop()!}\n${piece}`);
    }

    const rewritten = rewriteSizedCallTexts(tools, texts, change);

    expect(rewritten?.length, "layout-kept").toBe(texts.length);
    expect(framedCallTexts(tools, rewritten ?? []), "frames-changed").toEqual(
      blocks.map((frame) => frame.map(change))
    );
  })
);
