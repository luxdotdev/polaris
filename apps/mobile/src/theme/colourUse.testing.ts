/**
 * What a component's source draws with, for the registry's guard: the tokens set as a colour, a fill
 * or a stroke (foregrounds), and as a background (with any hex alpha appended, `token@14`).
 */
import { Glob } from "bun";
import { join } from "node:path";
import { SEVERITY_MARK, SEVERITY_TEXT } from "../review/ReviewTab/colourPairs.ts";

export const SRC = join(import.meta.dir, "..");

/** The guarded directories: the Review tab, Accept, and Home. */
const GUARDED_DIRS = ["review/ReviewTab", "review/accept", "home/ui"];

/** Development-only screens. */
const UNGUARDED = new Set(["review/accept/demo.tsx", "home/ui/Gallery.tsx"]);

export const GUARDED_FILES: ReadonlyArray<string> = GUARDED_DIRS.flatMap((dir) =>
  [...new Glob("*.tsx").scanSync(join(SRC, dir))].map((file) => `${dir}/${file}`)
)
  .filter((file) => !UNGUARDED.has(file))
  .sort();

const PAINT = /(?:\bc|colours)\.(\w+)(?:\}([\da-f]{2}))?/g;

const paintsIn = (line: string): ReadonlyArray<string> =>
  [...line.matchAll(PAINT)].map(([, key, alpha]) =>
    alpha === undefined ? `${key}` : `${key}@${alpha}`
  );

/** A style's `color`, or a `color` prop on anything but a drawn mark, sets text. */
const TEXT = /\bcolor\s*:|\bplaceholderTextColor\s*[:=]|\bcolor=\{/;

const MARK_PROP =
  /\b(?:fill|stroke)=\{|<\w*(?:Chevron|Diamond|Pixels|Glyph|Mark|Star|Icon)\b[^>]*\bcolor=\{/;

export interface ColoursUsed {
  /** Tokens set as a text colour. */
  readonly texts: ReadonlySet<string>;
  /** Tokens a shape is drawn in. */
  readonly marks: ReadonlySet<string>;
  readonly backgrounds: ReadonlySet<string>;
}

const addAll = (set: Set<string>, paints: ReadonlyArray<string>) => {
  for (const paint of paints) set.add(paint);
};

export const coloursUsed = (source: string): ColoursUsed => {
  const texts = new Set<string>();
  const marks = new Set<string>();
  const backgrounds = new Set<string>();

  for (const line of source.split("\n")) {
    if (/backgroundColor/.test(line)) addAll(backgrounds, paintsIn(line));
    else if (MARK_PROP.test(line)) addAll(marks, paintsIn(line));
    else if (TEXT.test(line)) addAll(texts, paintsIn(line));

    if (/severityText\(/.test(line)) addAll(texts, SEVERITY_TEXT);

    if (/<SeverityGlyph\b/.test(line)) addAll(marks, SEVERITY_MARK);
  }

  return { texts, marks, backgrounds };
};
