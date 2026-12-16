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
import { ACCEPT_PAIRS } from "../review/accept/colourPairs.ts";
import { REVIEW_TAB_PAIRS } from "../review/ReviewTab/colourPairs.ts";
import { HOME_PAIRS } from "../home/ui/colourPairs.ts";
import { harnessWordHue } from "../thread/labels.ts";
import { themes } from "./appearance.ts";
import { coloursUsed, GUARDED_FILES, SRC } from "./colourUse.testing.ts";
import { contrast, TEXT_CONTRAST } from "./contrast.ts";
import { type ColourPair, MINIMUM, measure, type PairKind } from "./pairs.ts";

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

/** Every pair the guarded components draw, declared beside them. */
const REGISTRY: ReadonlyArray<ColourPair> = [...REVIEW_TAB_PAIRS, ...ACCEPT_PAIRS, ...HOME_PAIRS];

describe("the colour-pair registry", () => {
  test.each(THEMES)("every registered pair clears its minimum in %s", (_name, colours) => {
    const failing = REGISTRY.flatMap((pair) => {
      const ratio = measure(colours, pair);

      if (ratio === null) return [`${pair.file} ${pair.where}: ${pair.on} needs an \`under\``];

      return ratio < MINIMUM[pair.kind]
        ? [`${pair.file} ${pair.where}: ${pair.fg} on ${pair.on} ${ratio.toFixed(2)}`]
        : [];
    });

    expect(failing).toEqual([]);
  });

  test("an exempt pair says why", () => {
    expect(REGISTRY.filter((p) => p.kind === "exempt" && !p.reason)).toEqual([]);
  });

  test.each([...GUARDED_FILES])("%s draws no colour the registry lacks", (file) => {
    const used = coloursUsed(readFileSync(join(SRC, file), "utf8"));
    const mine = REGISTRY.filter((pair) => pair.file === file);

    const drawn = (kinds: ReadonlyArray<PairKind>) =>
      new Set<string>(mine.flatMap((pair) => (kinds.includes(pair.kind) ? [pair.fg] : [])));

    const asText = drawn(["text", "large-text", "exempt"]);
    const asMark = drawn(["symbol", "exempt"]);

    const grounds = new Set<string>(
      mine.flatMap((pair) => [pair.fg, pair.on, ...(pair.under === undefined ? [] : [pair.under])])
    );

    expect({
      texts: [...used.texts].filter((paint) => !asText.has(paint)),
      marks: [...used.marks].filter((paint) => !asMark.has(paint)),
      backgrounds: [...used.backgrounds].filter((paint) => !grounds.has(paint)),
    }).toEqual({ texts: [], marks: [], backgrounds: [] });
  });

  test("names only files that exist", () => {
    expect(REGISTRY.filter((pair) => !GUARDED_FILES.includes(pair.file))).toEqual([]);
  });
});

describe("a stale Review row (its Host away)", () => {
  test("keeps its Severity shapes whole: no stale mark wraps a SeverityGlyph", () => {
    const root = join(SRC, "review/ReviewTab");

    const faded = [...new Glob("*.tsx").scanSync(root)].filter((file) =>
      /staleMark\([^)]*\)\}>\s*<SeverityGlyph/.test(readFileSync(join(root, file), "utf8"))
    );

    expect(faded).toEqual([]);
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
