/**
 * Clipping a status outline to the text cap without hiding a Lead dismissal (ADR 0146, V-404,
 * V-416). Once an outline must be clipped, every Lead-dismissal block in it is merged into one
 * deduplicated section, laid out first against all of the budget but `HEAD_ROOM`; every other
 * line is cut to `LINE_MAX` and fills what is left, so no name, title or history displaces it.
 */
import { Severity, SEVERITY_RANK } from "@polaris/protocol";
import { leadDismissalHeadingIndent } from "../../constellation/loop/format.ts";

/** A tool's text stays under this many characters (`polaris/mcp-design`). */
export const TEXT_CAP = 16_000;

export const NARROW = "narrow it with task, openOnly or since";

/** The longest any single line of a clipped outline may be; longer ones end in "…". */
export const LINE_MAX = 600;

/** The longest a result's Next line may be. */
export const NEXT_MAX = 1_000;

/** The longest the "lines left out" notice can be. */
const NOTICE_MAX = 160;

/** What the dismissal section leaves for the outline's first line and the notice. */
export const HEAD_ROOM = LINE_MAX + NOTICE_MAX + 2;

/** Room kept for the section's own cut line. */
const CUT_LINE_MAX = 260;

/** The longest a row's source label ("L2: exited after round 45") may be. */
const LABEL_MAX = 60;

const ROUND_LINE = /^ *Round (\d+) read:/;

const LOOP_LINE = /^ *Loop · /;

const EVENT_LINE = /^\d+ · /;

/** A listed dismissal: `V-12 (High, Mitigated): …`, as `loop/format.ts` prints it. */
const ROW = /^ *(V-\d+) \((Critical|High|Medium|Low)[,)]/;

/** A list's own "… and N more left out (1 High, 2 Low): …" line. */
const LEFT_OUT = /^ *… and (\d+) more left out(?: \(([^)]*)\))?:/;

const title = (severity: Severity) => `${severity.charAt(0).toUpperCase()}${severity.slice(1)}`;

const SEVERITIES = Severity.literals.toSorted((a, b) => SEVERITY_RANK[a] - SEVERITY_RANK[b]);

/** `text` cut to `max` characters, ending in "…" when cut, never splitting a surrogate pair. */
export const boundedLine = (text: string, max: number) => {
  if (text.length <= max) return text;
  let end = Math.max(0, max - 1);

  if (end > 0 && text.charCodeAt(end - 1) >= 0xd800 && text.charCodeAt(end - 1) <= 0xdbff) end -= 1;

  return `${text.slice(0, end)}…`;
};

interface Row {
  readonly id: string;
  readonly severity: Severity;
  readonly text: string;
  readonly label: string;
  /** Later blocks are newer; the completion list is newest of all. */
  readonly age: number;
  readonly position: number;
}

interface Parsed {
  readonly rows: ReadonlyArray<Row>;
  /** Per Severity (and `unknown`), the most any one list said it left out. */
  readonly leftOut: ReadonlyMap<Severity | "unknown", number>;
  /** Indexes of the outline lines that belong to a dismissal block. */
  readonly inBlocks: ReadonlySet<number>;
}

/** Where a block at heading `index` comes from, for the merged section's rows. */
const labelOf = (lines: ReadonlyArray<string>, index: number, indent: string) => {
  if (indent === "") return "completion";
  const prev = lines[index - 1] ?? "";

  if (EVENT_LINE.test(prev)) return (prev.split(" · ")[2] ?? prev).replace(/\.$/, "");
  const round = ROUND_LINE.exec(prev)?.[1];

  if (round === undefined) return "status";
  const task = LOOP_LINE.test(lines[index - 2] ?? "") ? lines[index - 3] : lines[index - 2];

  return `${task?.trim().split(" ")[0] ?? "Loop"} round ${round}`;
};

const severityWord = (word: string) =>
  SEVERITIES.find((severity) => title(severity) === word.trim());

/** Folds a list's "left out" counts into `into`, keeping the most any one list left out. */
const foldLeftOut = (into: Map<Severity | "unknown", number>, line: string) => {
  const match = LEFT_OUT.exec(line);

  if (match === null) return;
  const parts = match[2]?.split(", ") ?? [`${match[1]} not counted by Severity`];

  for (const part of parts) {
    const [n, ...rest] = part.split(" ");
    const key = severityWord(rest.join(" ")) ?? "unknown";

    into.set(key, Math.max(into.get(key) ?? 0, Number(n) || 0));
  }
};

interface Parsing {
  readonly rows: Array<Row>;
  readonly leftOut: Map<Severity | "unknown", number>;
  readonly inBlocks: Set<number>;
}

/** Reads the block whose heading is at `start` into `into`; answers the line after it. */
const readBlock = (lines: ReadonlyArray<string>, start: number, indent: string, into: Parsing) => {
  const label = boundedLine(labelOf(lines, start, indent), LABEL_MAX);
  const age = indent === "" ? Number.MAX_SAFE_INTEGER : start;
  const prefix = `${indent}  `;
  let i = start + 1;

  into.inBlocks.add(start);

  while (i < lines.length && lines[i]!.startsWith(prefix)) {
    const line = lines[i]!;
    const row = ROW.exec(line);
    const severity = row === null ? undefined : severityWord(row[2]!);

    if (row !== null && severity !== undefined)
      into.rows.push({ id: row[1]!, severity, text: line.trim(), label, age, position: i });
    else foldLeftOut(into.leftOut, line);
    into.inBlocks.add(i);
    i += 1;
  }

  return i;
};

/** Every Lead-dismissal block's rows, its lists' left-out counts, and the lines it spans. */
const parse = (lines: ReadonlyArray<string>): Parsed => {
  const into: Parsing = { rows: [], leftOut: new Map(), inBlocks: new Set() };
  let i = 0;

  while (i < lines.length) {
    const indent = leadDismissalHeadingIndent(lines[i]!);

    i = indent === null ? i + 1 : readBlock(lines, i, indent, into);
  }

  return into;
};

/** One row per record, from its newest list, highest Severity first, then newest first. */
const ordered = (rows: ReadonlyArray<Row>) => {
  const newest = new Map<string, Row>();

  for (const row of rows) {
    const seen = newest.get(row.id);

    if (seen === undefined || row.age > seen.age) newest.set(row.id, row);
  }

  return [...newest.values()].toSorted(
    (a, b) =>
      SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
      b.age - a.age ||
      a.position - b.position
  );
};

/** "1 High, 2 Low", highest first; `unknown` last. */
const countText = (counts: ReadonlyMap<Severity | "unknown", number>) =>
  [
    ...SEVERITIES.flatMap((s) => {
      const n = counts.get(s) ?? 0;

      return n > 0 ? [`${n} ${title(s)}`] : [];
    }),
    ...((counts.get("unknown") ?? 0) > 0
      ? [`${counts.get("unknown")} not counted by Severity`]
      : []),
  ].join(", ");

const rowLine = (row: Row) => boundedLine(`  ${row.label} · ${row.text}`, LINE_MAX);

/**
 * The merged dismissal section within `room`: rows kept until the first that does not fit, so a
 * lower Severity never shows while a higher one is cut, and a per-Severity line for the rest.
 */
const section = (parsed: Parsed, room: number): ReadonlyArray<string> => {
  const rows = ordered(parsed.rows);

  if (rows.length === 0 && parsed.leftOut.size === 0) return [];
  const heading = `Dismissed by the lead, not the user (${rows.length}):`;

  const listsLeftOut =
    parsed.leftOut.size === 0
      ? []
      : [
          `  … the lists also left out up to ${countText(parsed.leftOut)} in one list: vulnerabilities { status: "dismissed", checkout: "all" } lists every one.`,
        ];

  let free = room - heading.length - 1 - CUT_LINE_MAX - 1;

  free -= listsLeftOut.reduce((sum, line) => sum + line.length + 1, 0);
  const kept: Array<string> = [];

  for (const row of rows) {
    const line = rowLine(row);

    if (line.length + 1 > free) break;
    kept.push(line);
    free -= line.length + 1;
  }

  const cut = new Map<Severity | "unknown", number>();

  for (const row of rows.slice(kept.length))
    cut.set(row.severity, (cut.get(row.severity) ?? 0) + 1);

  const cutLine =
    cut.size === 0
      ? []
      : [
          `  … and ${rows.length - kept.length} more cut to stay under ${TEXT_CAP} characters (${countText(cut)}): vulnerabilities { status: "dismissed", checkout: "all" } lists the standing ones.`,
        ];

  return [heading, ...kept, ...cutLine, ...listsLeftOut];
};

/** The budget the outline needs for its dismissal section to be laid out uncut; 0 with none. */
export const protectedChars = (outline: string) => {
  const lines = section(parse(outline.split("\n")), Number.MAX_SAFE_INTEGER);

  return lines.length === 0 ? 0 : lines.join("\n").length + 1 + HEAD_ROOM + CUT_LINE_MAX + 1;
};

/**
 * `outline` within `budget` characters, ending in a newline. The merged dismissal section is laid
 * out first in `budget - HEAD_ROOM`; the first line, then every other line in order, each cut to
 * `LINE_MAX`, fill what is left, followed by a notice of how many were left out.
 */
export const clipOutline = (outline: string, budget: number): string => {
  const lines = outline.split("\n");
  const parsed = parse(lines);
  const dismissals = section(parsed, Math.max(0, budget - HEAD_ROOM));
  const tail = dismissals.length === 0 ? "" : `${dismissals.join("\n")}\n`;

  const others = lines.flatMap((line, i) =>
    parsed.inBlocks.has(i) ? [] : [boundedLine(line, LINE_MAX)]
  );

  let free = Math.max(0, budget - tail.length - NOTICE_MAX - 1);
  const head: Array<string> = [];

  for (const line of others) {
    if (line.length + 1 > free && head.length > 0) break;
    head.push(line);
    free -= line.length + 1;
  }

  const cut = others.length - head.length;

  const notice =
    cut === 0
      ? ""
      : `… ${cut} more lines left out to stay under ${TEXT_CAP} characters; ${NARROW}.\n`;

  const text = `${head.join("\n")}\n${notice}${tail}`;

  // Only a budget below `HEAD_ROOM` reaches here; status's budget never is.
  return text.length <= budget ? text : `${boundedLine(text, Math.max(1, budget - 1))}\n`;
};
