/**
 * WCAG AA over the pairs mobile actually renders: information text on every surface, and the
 * diff's changed tokens on their fill, in Light, Midnight and Moonlit (DESIGN.md, rule/faint-is-not-content).
 */
import { describe, expect, test } from "bun:test";
import { HUED_HARNESS_KINDS } from "@polaris/ui/tokens";
import { Glob } from "bun";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { diffPalette } from "../review/palette.ts";
import { harnessWordHue } from "../thread/labels.ts";
import { themes } from "./appearance.ts";
import { contrast, TEXT_CONTRAST } from "./contrast.ts";

const THEMES = Object.entries(themes);

const SURFACES = ["ground", "panel", "raised", "well"] as const;

describe("information text", () => {
  test.each(THEMES)("text-subtle clears 4.5:1 on every surface in %s", (_name, colours) => {
    const worst = Math.min(
      ...SURFACES.map((surface) => contrast(colours.textSubtle, colours[surface]))
    );

    expect(worst).toBeGreaterThanOrEqual(TEXT_CONTRAST);
  });

  test.each(THEMES)(
    "the Working label's words clear 4.5:1 on the panel in %s",
    (_name, colours) => {
      for (const harness of HUED_HARNESS_KINDS)
        expect([
          harness,
          contrast(harnessWordHue(colours, harness), colours.panel) >= TEXT_CONTRAST,
        ]).toEqual([harness, true]);
    }
  );
});

describe("the diff's changed tokens", () => {
  const cases = THEMES.flatMap(([name, colours]) =>
    [false, true].map(
      (colourblind) =>
        [name, colourblind ? "colourblind" : "standard", colours, colourblind] as const
    )
  );

  test.each(cases)(
    "%s %s: line and emphasised text clear 4.5:1",
    (_name, _kind, colours, colourblind) => {
      const palette = diffPalette(colours, colourblind);

      expect({
        added: contrast(palette.addedText, palette.addedBg) >= TEXT_CONTRAST,
        removed: contrast(palette.removedText, palette.removedBg) >= TEXT_CONTRAST,
        addedEmphasis: contrast(palette.addedEmphasisText, palette.addedEmphasis) >= TEXT_CONTRAST,
        removedEmphasis:
          contrast(palette.removedEmphasisText, palette.removedEmphasis) >= TEXT_CONTRAST,
      }).toEqual({ added: true, removed: true, addedEmphasis: true, removedEmphasis: true });
    }
  );

  test.each(cases)(
    "%s %s: the emphasis stays a visible step over the line's fill",
    (_n, _k, colours, colourblind) => {
      const palette = diffPalette(colours, colourblind);

      expect(contrast(palette.addedEmphasis, palette.addedBg)).toBeGreaterThan(1.1);
      expect(contrast(palette.removedEmphasis, palette.removedBg)).toBeGreaterThan(1.1);
    }
  );
});

/** Text set in text-faint that is decoration or a disabled control, never content. */
const FAINT_ALLOWED: ReadonlyArray<readonly [file: string, key: string]> = [
  ["visualization/VisualizationCard.tsx", "chevron"],
  ["thread/Row.tsx", "chevron"],
  ["constellation/composer.tsx", "arrow"],
  ["review/ActionBar.tsx", "sendTextOff"],
  ["composer/ControlRow.tsx", "chipLabel"],
];

describe("text-faint", () => {
  test("colours no text but decoration and disabled controls", () => {
    const root = join(import.meta.dir, "..");
    const found: string[] = [];

    for (const file of new Glob("**/*.tsx").scanSync(root)) {
      const lines = readFileSync(join(root, file), "utf8").split("\n");

      lines.forEach((line, index) => {
        if (!/(^|[\s{,])color: \w+\.textFaint\b/.test(line)) return;

        const allowed = FAINT_ALLOWED.some(
          ([path, key]) =>
            file === path && (line.includes(`${key}:`) || line.includes(`styles.${key}`))
        );

        if (!allowed) found.push(`${file}:${index + 1}`);
      });
    }

    expect(found).toEqual([]);
  });
});
