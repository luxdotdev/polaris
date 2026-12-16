/**
 * What a component's source draws with, for the registry's guard: the tokens set as a colour, a fill
 * or a stroke, as a background (with any hex alpha appended, `token@14`), and any other use.
 */
import { Glob } from "bun";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { SEVERITY_FILL, SEVERITY_MARK, SEVERITY_TEXT } from "../review/ReviewTab/colourPairs.ts";
import { themes } from "./appearance.ts";

export const SRC = join(import.meta.dir, "..");

/** Every component in the Mobile App. */
export const GUARDED_FILES: ReadonlyArray<string> = [...new Glob("**/*.tsx").scanSync(SRC)].sort();

const KEYS = new Set(Object.keys(themes.light));

const PAINT = /(?:\bc|colours)\.(\w+)(?:\}([\da-f]{2}))?/g;

/** The severity helpers in review/severity.tsx and what each gives. */
const HELPERS: ReadonlyArray<readonly [RegExp, ReadonlyArray<string>]> = [
  [/\bseverityText\(/, SEVERITY_TEXT],
  [/\bseverityColour\(/, SEVERITY_MARK],
  [/\bseverityFill\(/, SEVERITY_FILL],
];

const directPaints = (line: string): ReadonlyArray<string> => [
  ...[...line.matchAll(PAINT)].flatMap(([, key = "", alpha]) =>
    KEYS.has(key) ? [alpha === undefined ? key : `${key}@${alpha}`] : []
  ),
  ...HELPERS.flatMap(([call, paints]) => (call.test(line) ? paints : [])),
];

/** A style's `color`, or a `color` prop on anything but a drawn mark, sets text. */
const TEXT = /\bcolor\s*:|\bplaceholderTextColor\s*[:=]|\bcolor=\{/;

const MARK =
  /\b(?:fill|stroke|colour)=\{|<\w*(?:Chevron|Diamond|Pixels|Glyph|Mark|Star|Icon|Dot|StatusItem)\b[^>]*\bcolor=\{/;

const BACKGROUND = /backgroundColor/;

/** Edges a hairline draws; they carry no content. */
const EDGE = /\b(?:border\w*Color|shadowColor)\b/;

/** Components from sheet/parts.tsx that paint the surface their children sit on. */
const WRAPPERS = { HeroWell: "raised", Well: "well" } as const;

const SHEET_PARTS = String.raw`(?:(?:\.\.?\/)+sheet(?:\/index\.tsx|\/parts\.tsx)?|\.\/parts\.tsx)`;

export interface ColoursUsed {
  /** Tokens set as a text colour. */
  readonly texts: ReadonlySet<string>;
  /** Tokens a shape is drawn in. */
  readonly marks: ReadonlySet<string>;
  readonly backgrounds: ReadonlySet<string>;
  /** Tokens picked anywhere else (a lookup, a prop), which the registry must still name. */
  readonly others: ReadonlySet<string>;
}

type Kind = "backgrounds" | "edge" | "marks" | "texts" | "others";

const keywordKind = (part: string): Kind | null => {
  if (BACKGROUND.test(part)) return "backgrounds";

  if (EDGE.test(part) && !TEXT.test(part)) return "edge";

  if (MARK.test(part)) return "marks";

  if (TEXT.test(part)) return "texts";

  return null;
};

/** The line split at its commas, each part with the kind its own key gives or else the line's. */
const parts = (line: string): ReadonlyArray<readonly [string, Kind]> => {
  const whole = keywordKind(line) ?? "others";

  return line.split(",").map((part) => [part, keywordKind(part) ?? whole] as const);
};

/** Lowercase `const name = …` bindings whose value names a colour, mapped to what they can give. */
const bindings = (lines: ReadonlyArray<string>) => {
  const found = new Map<string, Set<string>>();
  const inside = new Set<number>();
  let current: Set<string> | null = null;

  lines.forEach((line, index) => {
    const opened = /^\s*(?:export\s+)?const ([a-z]\w*)\s*=/.exec(line);

    if (opened?.[1] !== undefined && !/themedStyles|StyleSheet\.create/.test(line)) {
      current = new Set<string>();
      found.set(opened[1], current);
    }

    if (current === null) return;
    inside.add(index);

    for (const [part, kind] of parts(line))
      if (kind !== "edge") for (const paint of directPaints(part)) current.add(paint);

    if (/;\s*$|^\s*$/.test(line)) current = null;
  });

  for (const [name, paints] of found) if (paints.size === 0) found.delete(name);

  return { found, inside };
};

const uses = (line: string, name: string) => new RegExp(`\\b${name}\\b(?!\\s*=[^=>])`).test(line);

type Used = Record<keyof ColoursUsed, Set<string>>;

type Bindings = ReturnType<typeof bindings>["found"];

/** Each line with a multi-line JSX tag's name carried onto the lines of its props. */
const withTags = (lines: ReadonlyArray<string>): ReadonlyArray<string> => {
  let tag = "";

  return lines.map((source) => {
    const opened = /<([A-Z]\w*)[^>]*$/.exec(source);
    const line = opened === null && tag !== "" ? `<${tag} ${source}` : source;

    if (opened?.[1] !== undefined) tag = opened[1];
    else if (/^\s*\/?>/.test(source) || /\/>\s*$/.test(source)) tag = "";

    return line;
  });
};

/** A part's paints, its own and those of the bindings it names; `spent` collects the names. */
const addPart = (
  part: string,
  kind: keyof ColoursUsed,
  found: Bindings,
  used: Used,
  spent: Set<string>
) => {
  for (const paint of directPaints(part)) used[kind].add(paint);

  if (kind === "others") return;

  for (const [name, paints] of found) {
    if (!uses(part, name) || part.includes(`const ${name}`)) continue;

    spent.add(name);

    for (const paint of paints) used[kind].add(paint);
  }
};

export const coloursUsed = (source: string): ColoursUsed => {
  const { found, inside } = bindings(source.split("\n"));

  const used: Used = {
    texts: new Set(),
    marks: new Set(),
    backgrounds: new Set(),
    others: new Set(),
  };

  const spent = new Set<string>();

  const wrappers = Object.entries(WRAPPERS).filter(([wrapper]) =>
    new RegExp(`import \\{[^}]*\\b${wrapper}\\b[^}]*\\}\\s*from "${SHEET_PARTS}"`).test(source)
  );

  withTags(source.split("\n")).forEach((line, index) => {
    if (/<SeverityGlyph\b|<LeadGlyph\b/.test(line))
      for (const p of SEVERITY_MARK) used.marks.add(p);

    for (const [wrapper, surface] of wrappers)
      if (new RegExp(`<${wrapper}[\\s/>]`).test(line)) used.backgrounds.add(surface);

    for (const [part, kind] of parts(line))
      if (kind !== "edge" && !(kind === "others" && inside.has(index)))
        addPart(part, kind, found, used, spent);
  });

  for (const [name, paints] of found)
    if (!spent.has(name)) for (const paint of paints) used.others.add(paint);

  return used;
};

const IMPORT = /import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+"(\.[^"]+)"/g;

const sources = new Map<string, string>();

const sourceOf = (file: string): string => {
  const known = sources.get(file);

  if (known !== undefined) return known;

  const source = readFileSync(join(SRC, file), "utf8");

  sources.set(file, source);

  return source;
};

const resolveModule = (from: string, specifier: string): string | null => {
  const base = join(dirname(from), specifier);
  const candidates = [base, `${base}.tsx`, `${base}.ts`, `${base}/index.ts`, `${base}/index.tsx`];
  const hit = candidates.find((path) => /\.tsx?$/.test(path) && existsSync(join(SRC, path)));

  return hit === undefined ? null : relative(SRC, join(SRC, hit));
};

/** The file that defines `name` as exported by `module`, through any barrels. */
const definingFile = (module: string, name: string, depth = 0): string | null => {
  const source = sourceOf(module);

  if (new RegExp(`export (?:const|function) ${name}\\b`).test(source)) return module;

  if (depth > 4) return null;

  for (const [, names = "", specifier = ""] of source.matchAll(
    /export\s+\{([^}]*)\}\s+from\s+"(\.[^"]+)"/g
  )) {
    const listed = names.split(",").some((part) => part.trim().replace(/^type\s+/, "") === name);
    const target = listed ? resolveModule(module, specifier) : null;

    if (target !== null) return definingFile(target, name, depth + 1);
  }

  return null;
};

const placedIn = (file: string): ReadonlySet<string> => {
  const source = sourceOf(file);
  const placed = new Set<string>();

  for (const [, names = "", specifier = ""] of source.matchAll(IMPORT)) {
    const module = resolveModule(file, specifier);

    if (module === null) continue;

    for (const part of names.split(",")) {
      const [imported = "", local = imported] = part
        .trim()
        .replace(/^type\s+/, "")
        .split(/\s+as\s+/);

      const defined = /^[A-Z]/.test(imported) ? definingFile(module, imported) : null;

      if (defined !== null && new RegExp(`<${local}[\\s/>]`).test(source)) placed.add(defined);
    }
  }

  return placed;
};

const placements = new Map<string, ReadonlySet<string>>();

/** The components `file` renders from other files, as each one's defining file. */
export const placedComponents = (file: string): ReadonlySet<string> => {
  const known = placements.get(file);

  if (known !== undefined) return known;

  const placed = placedIn(file);

  placements.set(file, placed);

  return placed;
};
