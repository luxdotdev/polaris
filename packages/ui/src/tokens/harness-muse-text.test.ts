import { describe, expect, test } from "bun:test";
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

describe("Muse text on the Working composer chip", () => {
  test.each([
    ["Moonlit", moonlit],
    ["Midnight", midnight],
  ])("clears 4.5:1 in rest and hover/open in %s", (_theme, tokens) => {
    const resting = composite("#ffffff", tokens.surfaceRaised, 13 / 255);
    const hovered = composite("#ffffff", tokens.surfaceRaised, 23 / 255);

    expect(contrast(tokens.harnessMuseText, resting)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(tokens.harnessMuseText, hovered)).toBeGreaterThanOrEqual(4.5);
  });
});
