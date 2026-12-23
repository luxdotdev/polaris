import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { midnight, moonlit } from "./index";

const channel = (value: number) => {
  const normalized = value / 255;

  return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
};

const rgb = (hex: string) =>
  [1, 3, 5].map((start) => Number.parseInt(hex.slice(start, start + 2), 16));

const luminance = (hex: string) => {
  const [r = 0, g = 0, b = 0] = rgb(hex).map(channel);

  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const composite = (foreground: string, background: string, alpha: number) =>
  `#${rgb(background)
    .map((component, index) => {
      const foregroundComponent = rgb(foreground)[index] ?? 0;

      return Math.round(foregroundComponent * alpha + component * (1 - alpha))
        .toString(16)
        .padStart(2, "0");
    })
    .join("")}`;

const contrast = (foreground: string, background: string) => {
  const values = [luminance(foreground), luminance(background)].sort((a, b) => b - a);

  return ((values[0] ?? 0) + 0.05) / ((values[1] ?? 0) + 0.05);
};

const composer = readFileSync(
  new URL("../components/polaris/composer.tsx", import.meta.url),
  "utf8"
);

/** The white overlay's alpha on the composer's chip in dark themes, for one state's class prefix. */
const chipOverlay = (prefix: string) => {
  const chip = /export const CHIP =\s*"([^"]*)"/.exec(composer)?.[1] ?? "";
  const start = `${prefix}bg-[light-dark(`;
  const fill = chip.split(" ").find((name) => name.startsWith(start));
  const alpha = /,#ffffff([0-9a-f]{2})\)\]$/.exec(fill ?? "")?.[1];

  if (alpha === undefined) throw new Error(`no ${start} overlay on the composer's chip`);

  return Number.parseInt(alpha, 16) / 255;
};

describe("Muse text on the Working composer chip", () => {
  test.each([
    ["Moonlit", moonlit],
    ["Midnight", midnight],
  ])("clears 4.5:1 in rest and hover/open in %s", (_theme, tokens) => {
    for (const state of ["", "hover:", "data-[state=open]:"]) {
      const chip = composite("#ffffff", tokens.surfaceRaised, chipOverlay(state));

      expect(contrast(tokens.harnessMuseText, chip)).toBeGreaterThanOrEqual(4.5);
    }
  });
});
