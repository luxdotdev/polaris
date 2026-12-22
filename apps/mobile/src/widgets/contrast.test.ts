/**
 * W2's colour pairs (ENG-1667): every palette colour HomeWidgetView.swift and Glyphs.swift draw is
 * registered here and measured on the widget's panel, in Theme.swift's three palettes, at the app's minimums.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { composite, contrast } from "../theme/contrast.ts";
import { MINIMUM, type PairKind } from "../theme/pairs.ts";

const TARGET = join(import.meta.dir, "../../targets/widgets");

const read = (file: string) => readFileSync(join(TARGET, file), "utf8");

const THEMES = ["midnight", "moonlit", "light"] as const;

/** Each `name: ThemeColour(0xRRGGBB)` in one of Theme.swift's palettes, as #rrggbb. */
const palette = (name: (typeof THEMES)[number]): Readonly<Record<string, string>> => {
  const source = read("Theme.swift");
  const start = source.indexOf(`static let ${name} = ThemePalette(`);

  if (start === -1) throw new Error(`no ${name} palette in Theme.swift`);

  const block = source.slice(start, source.indexOf("\n  )", start));

  return Object.fromEntries(
    [...block.matchAll(/(\w+): ThemeColour\(0x([0-9A-F]{6})\)/g)].map(([, key, hex]) => [
      key ?? "",
      `#${hex ?? ""}`.toLowerCase(),
    ])
  );
};

const HARNESS = [
  "harnessClaudeCode",
  "harnessCodex",
  "harnessOpencode",
  "harnessAntigravity",
  "harnessCursor",
  "harnessFx",
  "harnessCopilot",
  "harnessMuse",
  "textSubtle",
];

type WidgetPair = {
  readonly file: string;
  readonly where: string;
  readonly fgs: ReadonlyArray<string>;
} & (
  | { readonly kind: Exclude<PairKind, "exempt"> }
  | { readonly kind: "exempt"; readonly reason: string }
);

/** Everything W2 draws sits on its container background, `panel` (Widgets.swift). */
const WIDGET_PAIRS: ReadonlyArray<WidgetPair> = [
  {
    file: "HomeWidgetView.swift",
    where: "summary, titles, ages, the empty line",
    kind: "text",
    fgs: ["textStrong", "textSubtle", "needsYouText"],
  },
  { file: "Glyphs.swift", where: "needs you's star", kind: "symbol", fgs: ["needsYou"] },
  { file: "Glyphs.swift", where: "working's dot", kind: "symbol", fgs: HARNESS },
  {
    file: "Glyphs.swift",
    where: "failed and done dots",
    kind: "symbol",
    fgs: ["failed", "textSubtle"],
  },
  {
    file: "Glyphs.swift",
    where: "the summary's star mark",
    kind: "exempt",
    fgs: ["starlight"],
    reason: "decoration beside the summary's words",
  },
];

/** The palette colours a Swift file draws: `palette.x.color`, and `palette.harness(…)`'s hues. */
const drawn = (source: string): ReadonlySet<string> =>
  new Set([
    ...[...source.matchAll(/palette\.(\w+)\.color/g)].map(([, key]) => key ?? ""),
    ...(source.includes("palette.harness(") ? HARNESS : []),
  ]);

describe("W2's colour pairs", () => {
  test("the widget draws on panel", () => {
    expect(read("Widgets.swift")).toContain(".containerBackground(entry.theme.palette.panel.color");
  });

  test.each(["HomeWidgetView.swift", "Glyphs.swift"])(
    "%s registers every colour it draws, and fades none of them",
    (file) => {
      const source = read(file);
      const registered = new Set(WIDGET_PAIRS.filter((p) => p.file === file).flatMap((p) => p.fgs));

      expect([...drawn(source)].sort()).toEqual([...registered].sort());
      expect(source.match(/\.opacity\(/g) ?? []).toEqual([]);
    }
  );

  test.each([...THEMES])("every pair clears its minimum in %s", (name) => {
    const colours = palette(name);

    const colour = (key: string) => {
      const hex = colours[key];

      if (hex === undefined) throw new Error(`no ${key} in Theme.swift's ${name} palette`);

      return hex;
    };

    const panel = colour("panel");

    const failures = WIDGET_PAIRS.flatMap((pair) =>
      pair.fgs.flatMap((fg) => {
        const ratio = contrast(composite(colour(fg), panel), panel);

        return ratio < MINIMUM[pair.kind]
          ? [`${pair.file} ${pair.where}: ${fg} ${ratio.toFixed(2)}`]
          : [];
      })
    );

    expect(failures).toEqual([]);
  });
});
