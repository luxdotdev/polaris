/**
 * What a component's source draws with, for the registry's guard: the tokens set as a colour, a fill
 * or a stroke, as a background (with any hex alpha appended, `token@14`), and any other use.
 */
import { Glob } from "bun";
import { SEVERITY_MARK } from "../review/ReviewTab/colourPairs.ts";
import { themes } from "./appearance.ts";
import { importsOf, sourceOf, SRC } from "./modules.testing.ts";

/** Every component in the Mobile App. */
export const GUARDED_FILES: ReadonlyArray<string> = [...new Glob("**/*.tsx").scanSync(SRC)].sort();

const KEYS = new Set(Object.keys(themes.light));

const PAINT = /(?:\bc|colours)\.(\w+)(?:\}([\da-f]{2}))?/g;

/** A call by its local name, and every token it can give. */
type Helper = readonly [call: RegExp, paints: ReadonlyArray<string>];

/** The tokens written in `text`: `colours.x`, with any hex alpha appended. */
const written = (text: string): ReadonlyArray<string> =>
  [...text.matchAll(PAINT)].flatMap(([, key = "", alpha]) =>
    KEYS.has(key) ? [alpha === undefined ? key : `${key}@${alpha}`] : []
  );

/** The top-level `name` in `source`, up to the next one. */
const declaration = (source: string, name: string): string =>
  new RegExp(
    `^(?:export )?(?:const|function) ${name}\\b[\\s\\S]*?(?=\\n\\n(?:/\\*\\*|export|const|function|interface|type|import)|(?![\\s\\S]))`,
    "m"
  ).exec(source)?.[0] ?? "";

/** A function of the theme's colours that answers with one. */
const PICKS_COLOUR = /colours: MobileColours[\s\S]*?\): string\b/;

/** What the helper `name` in `file` can give: its own tokens, a lookup's, and other helpers'. */
const helperPaints = (file: string, name: string, depth = 0): ReadonlyArray<string> => {
  const source = sourceOf(file);
  const body = declaration(source, name);

  if (depth > 4 || !PICKS_COLOUR.test(body)) return [];

  const looked = [...body.matchAll(/\b(?:c|colours)\[(\w+)\[/g)].flatMap(([, table = ""]) =>
    [...declaration(source, table).matchAll(/"(\w+)"/g)].flatMap(([, key = ""]) =>
      KEYS.has(key) ? [key] : []
    )
  );

  const nested = [
    ...importsOf(file),
    ...[...source.matchAll(/^(?:export )?const ([a-z]\w*) = \(/gm)].map(([, local = ""]) => ({
      local,
      name: local,
      file,
    })),
  ].flatMap((helper) =>
    helper.name !== name && new RegExp(`\\b${helper.local}\\(`).test(body)
      ? helperPaints(helper.file, helper.name, depth + 1)
      : []
  );

  return [...new Set([...written(body), ...looked, ...nested])];
};

/** The colour helpers `file` imports, whichever file defines them. */
const helpersOf = (file: string): ReadonlyArray<Helper> =>
  importsOf(file).flatMap(({ local, name, file: defined }) => {
    const paints = /^[a-z]/.test(name) ? helperPaints(defined, name) : [];

    return paints.length === 0 ? [] : [[new RegExp(`\\b${local}\\(`), paints] as const];
  });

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
const bindings = (lines: ReadonlyArray<string>, paintsOf: PaintsOf) => {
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
      if (kind !== "edge") for (const paint of paintsOf(part)) current.add(paint);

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
  spent: Set<string>,
  paintsOf: PaintsOf
) => {
  for (const paint of paintsOf(part)) used[kind].add(paint);

  if (kind === "others") return;

  for (const [name, paints] of found) {
    if (!uses(part, name) || part.includes(`const ${name}`)) continue;

    spent.add(name);

    for (const paint of paints) used[kind].add(paint);
  }
};

/** The tokens a part of a line gives, its own and its helpers'. */
type PaintsOf = (part: string) => ReadonlyArray<string>;

export const coloursUsed = (file: string): ColoursUsed => {
  const source = sourceOf(file);
  const helpers = helpersOf(file);

  const paintsOf: PaintsOf = (part) => [
    ...written(part),
    ...helpers.flatMap(([call, paints]) => (call.test(part) ? paints : [])),
  ];

  const { found, inside } = bindings(source.split("\n"), paintsOf);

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
        addPart(part, kind, found, used, spent, paintsOf);
  });

  for (const [name, paints] of found)
    if (!spent.has(name)) for (const paint of paints) used.others.add(paint);

  return used;
};

const placedIn = (file: string): ReadonlySet<string> =>
  new Set(
    importsOf(file).flatMap((imported) =>
      /^[A-Z]/.test(imported.name) && new RegExp(`<${imported.local}[\\s/>]`).test(sourceOf(file))
        ? [imported.file]
        : []
    )
  );

const placements = new Map<string, ReadonlySet<string>>();

/** The components `file` renders from other files, as each one's defining file. */
export const placedComponents = (file: string): ReadonlySet<string> => {
  const known = placements.get(file);

  if (known !== undefined) return known;

  const placed = placedIn(file);

  placements.set(file, placed);

  return placed;
};
