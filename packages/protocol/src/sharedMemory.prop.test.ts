import { expect } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { visibleText } from "./sharedMemory.ts";

const VISIBLE = [
  "a",
  "1",
  " ",
  "\n",
  "\u0628",
  "\u0915",
  "\u1820",
  "\u1100",
  "\u1161",
  "\u845B",
  "\u0301",
  "\u20E3",
  "\u{1F3F4}",
  "\u2764",
  "\u{1F3FD}",
];

const HIDDEN = [
  "\u200B",
  "\u200C",
  "\u200D",
  "\u202E",
  "\u034F",
  "\u115F",
  "\u1160",
  "\u180B",
  "\u180E",
  "\uFE00",
  "\uFE0F",
  "\u{E0067}",
  "\u{E0062}",
  "\u{E007F}",
  "\u{E0100}",
  "\uFEFF",
];

const textGen = gen.stringOf(gen.constantFrom(...VISIBLE, ...HIDDEN), {
  minLength: 0,
  maxLength: 24,
});

const seen = (text: string) =>
  Array.from(text)
    .filter((c) => !HIDDEN.includes(c))
    .join("");

const prOptions = process.env.PBT_PROFILE === "nightly" ? {} : { seed: 0x1e55_0001n };

propTest(
  "cleaned lesson text can be saved again, and loses nothing a reader sees",
  prOptions,
  property(textGen, (text) => {
    const clean = visibleText(text);

    expect(visibleText(clean)).toBe(clean);
    expect(seen(clean)).toBe(seen(text));
  })
);
