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
import { STALE } from "../review/ReviewTab/stale.ts";
import { harnessWordHue } from "../thread/labels.ts";
import { themes } from "./appearance.ts";
import { contrast, TEXT_CONTRAST } from "./contrast.ts";
import type { MobileColours } from "./appearance.ts";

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

/** `fg` (its own alpha too) at `alpha` over opaque `bg`, as the compositor blends a faded view. */
const over = (fg: string, bg: string, alpha: number): string => {
  const own = fg.length === 9 ? Number.parseInt(fg.slice(7), 16) / 255 : 1;

  const blend = (at: number) =>
    Math.round(
      alpha * own * Number.parseInt(fg.slice(at, at + 2), 16) +
        (1 - alpha * own) * Number.parseInt(bg.slice(at, at + 2), 16)
    )
      .toString(16)
      .padStart(2, "0");

  return `#${[1, 3, 5].map(blend).join("")}`;
};

describe("a stale Review row (its Host offline)", () => {
  /** Each surface a stale row's text sits on, over what shows through it, and that text's tokens. */
  const pairs = (c: MobileColours) => {
    const severities = [
      c.severityCriticalText,
      c.severityHighText,
      c.severityMediumText,
      c.severityLowText,
    ];

    return [
      {
        where: "hero on raised",
        surface: c.raised,
        under: c.raised,
        texts: [c.textStrong, c.textSubtle, c.diffAddedText, c.diffRemovedText],
      },
      {
        where: "hero well",
        surface: c.wellRaised,
        under: c.raised,
        texts: [c.textStrong, c.textSubtle, ...severities],
      },
      {
        where: "critical cell",
        surface: c.severityCriticalFill,
        under: c.raised,
        texts: [c.severityCriticalText],
      },
      {
        where: "well on ground",
        surface: c.well,
        under: c.ground,
        texts: [c.textStrong, c.textSubtle, ...severities],
      },
    ];
  };

  test.each(THEMES)("its text, as composed, clears 4.5:1 in %s", (_name, colours) => {
    const failing = pairs(colours).flatMap(({ where, surface, under, texts }) => {
      const ground = over(surface, under, STALE.textOpacity);

      return texts
        .map((text) => contrast(over(text, ground, STALE.textOpacity), ground))
        .filter((ratio) => ratio < TEXT_CONTRAST)
        .map((ratio) => `${where} ${ratio.toFixed(2)}`);
    });

    expect(failing).toEqual([]);
  });

  test("fades only its marks: no Review row view takes a stale opacity of its own", () => {
    const root = join(import.meta.dir, "../review/ReviewTab");

    const faded = [...new Glob("*.tsx").scanSync(root)].filter((file) =>
      /stale: \{ opacity|\.stale \? styles\./.test(readFileSync(join(root, file), "utf8"))
    );

    expect(faded).toEqual([]);
  });

  test("fades only its marks: Home's rows and the Needs you card take no stale opacity either", () => {
    const home = join(import.meta.dir, "../home/ui");

    const faded = ["rows.tsx", "NeedsYouCard.tsx"].filter((file) =>
      /stale: \{ opacity|\.stale \? styles\./.test(readFileSync(join(home, file), "utf8"))
    );

    expect(faded).toEqual([]);
  });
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
