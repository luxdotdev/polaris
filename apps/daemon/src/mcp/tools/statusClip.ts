/**
 * Clipping a status outline to the text cap without hiding a Lead dismissal (ADR 0146): every
 * dismissal block is kept, and when they cannot all fit their rows go Severity-first (V-404).
 */
import { Severity, SEVERITY_RANK } from "@polaris/protocol";
import { leadDismissalHeadingIndent } from "../../constellation/loop/format.ts";

/** A tool's text stays under this many characters (`polaris/mcp-design`). */
export const TEXT_CAP = 16_000;

interface LineBlock {
  readonly start: number;
  readonly end: number;
}

const ROUND_LINE = /^ *Round \d+ read:/;

const LOOP_LINE = /^ *Loop · /;

const EVENT_LINE = /^\d+ · /;

/** A listed dismissal: `V-12 (High, Mitigated): …`, as `loop/format.ts` prints it. */
const ROW = /^ *V-\d+ \((Critical|High|Medium|Low)[,)]/;

/** Room kept for each block's own cut line when its rows must be cut. */
const CUT_LINE_ROOM = 240;

const joinedLength = (lines: ReadonlyArray<string>) =>
  lines.reduce((sum, line) => sum + line.length, 0) + Math.max(0, lines.length - 1);

/** Include the immediate Loop or event header above an indented Lead-dismissal block. */
const blockStart = (lines: ReadonlyArray<string>, index: number, indent: string): number => {
  if (indent.length === 0 || index === 0) return index;
  const prev = lines[index - 1]!;

  if (EVENT_LINE.test(prev)) return index - 1;

  if (!ROUND_LINE.test(prev)) return index;
  const loop = index >= 2 && LOOP_LINE.test(lines[index - 2]!) ? index - 2 : index - 1;

  return loop > 1 && lines[loop - 1]!.trim() !== "" ? loop - 1 : loop;
};

/** Line spans `[start, end)` of every Lead-dismissal block in `lines`. */
const dismissalBlocks = (lines: ReadonlyArray<string>): ReadonlyArray<LineBlock> => {
  const blocks: Array<LineBlock> = [];
  let i = 0;

  while (i < lines.length) {
    const indent = leadDismissalHeadingIndent(lines[i]!);

    if (indent === null) {
      i += 1;
      continue;
    }

    const prefix = `${indent}  `;
    let end = i + 1;

    while (end < lines.length && lines[end]!.startsWith(prefix)) end += 1;
    const start = Math.max(blocks.at(-1)?.end ?? 0, blockStart(lines, i, indent));

    blocks.push({ start, end });
    i = end;
  }

  return blocks;
};

/** Indexes of the lines that are never clipped: the first line and every dismissal block. */
const protectedIndexes = (lines: ReadonlyArray<string>, blocks: ReadonlyArray<LineBlock>) =>
  new Set([
    0,
    ...blocks.flatMap((b) => Array.from({ length: b.end - b.start }, (_, k) => b.start + k)),
  ]);

/** Characters the first line and every dismissal block take, joined. */
export const protectedChars = (outline: string) => {
  const lines = outline.split("\n");
  const blocks = dismissalBlocks(lines);

  if (blocks.length === 0) return 0;

  return joinedLength([...protectedIndexes(lines, blocks)].map((i) => lines[i]!));
};

/** The first lines of `lines` within `chars`, and how many were left out. */
const headLines = (lines: ReadonlyArray<string>, chars: number) => {
  const kept: Array<string> = [];
  let used = 0;

  for (const line of lines) {
    if (used + line.length + 1 > chars) break;
    kept.push(line);
    used += line.length + 1;
  }

  if (kept.length === 0 && lines.length > 0)
    kept.push(`${lines[0]!.slice(0, Math.max(0, chars - 1))}…`);

  return { text: kept.join("\n"), kept: kept.length, cut: lines.length - kept.length };
};

const title = (severity: Severity) => `${severity.charAt(0).toUpperCase()}${severity.slice(1)}`;

const severityOf = (line: string): Severity | null => {
  const word = ROW.exec(line)?.[1];

  return Severity.literals.find((severity) => title(severity) === word) ?? null;
};

interface Row {
  readonly index: number;
  readonly block: number;
  readonly severity: Severity;
}

/** "1 High, 2 Low", highest first. */
const countText = (rows: ReadonlyArray<Row>) =>
  Severity.literals
    .toSorted((a, b) => SEVERITY_RANK[a] - SEVERITY_RANK[b])
    .map((severity) => [severity, rows.filter((row) => row.severity === severity).length] as const)
    .filter(([, n]) => n > 0)
    .map(([severity, n]) => `${n} ${title(severity)}`)
    .join(", ");

/** The dismissal rows kept within `room`, highest Severity first, newest block first; the rest cut. */
const keptRows = (rows: ReadonlyArray<Row>, lines: ReadonlyArray<string>, room: number) => {
  const order = rows.toSorted(
    (a, b) =>
      SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
      b.block - a.block ||
      a.index - b.index
  );

  const kept = new Set<number>();
  let used = 0;

  // Stop at the first that does not fit, so a lower Severity never shows in place of a higher.
  for (const row of order) {
    const cost = lines[row.index]!.length + 1;

    if (used + cost > room) break;
    kept.add(row.index);
    used += cost;
  }

  return kept;
};

/** Every dismissal block within `budget`, its rows cut Severity-first, each cut said per Severity. */
const trimmedBlocks = (
  lines: ReadonlyArray<string>,
  blocks: ReadonlyArray<LineBlock>,
  budget: number
) => {
  const rows: Array<Row> = [];
  const skeleton: Array<string> = [];

  blocks.forEach((b, block) => {
    for (let index = b.start; index < b.end; index += 1) {
      const severity = severityOf(lines[index]!);

      if (severity === null) skeleton.push(lines[index]!);
      else rows.push({ index, block, severity });
    }
  });
  const room = budget - joinedLength([lines[0]!, ...skeleton]) - blocks.length * CUT_LINE_ROOM;
  const kept = keptRows(rows, lines, Math.max(0, room));
  const out: Array<string> = [];
  let shown = 0;

  blocks.forEach((b, block) => {
    const indent =
      lines
        .slice(b.start, b.end)
        .map(leadDismissalHeadingIndent)
        .find((i) => i !== null) ?? "";

    const cut = rows.filter((row) => row.block === block && !kept.has(row.index));

    for (let index = b.start; index < b.end; index += 1)
      if (severityOf(lines[index]!) === null || kept.has(index)) {
        out.push(lines[index]!);
        shown += 1;
      }

    if (cut.length > 0)
      out.push(
        `${indent}  … and ${cut.length} more cut to stay under ${TEXT_CAP} characters (${countText(cut)}): vulnerabilities { status: "dismissed", checkout: "all" } lists the standing ones.`
      );
  });

  // Only past dozens of blocks does the skeleton alone pass the budget: then it is cut too.
  const fitted = headLines(out, budget);

  return { text: fitted.text, shown: Math.min(shown, fitted.kept) };
};

/**
 * Clip `outline` to `budget`. Every Lead-dismissal block is reserved first; clippable lines fill
 * what is left in order. If the blocks alone pass `budget`, their rows are cut Severity-first.
 */
export const clipOutline = (outline: string, budget: number) => {
  const lines = outline.split("\n");
  const blocks = dismissalBlocks(lines);

  if (blocks.length === 0) {
    const initial = headLines(lines, budget);

    return { head: initial.text, cut: initial.cut, tail: "" };
  }

  const reserved = protectedIndexes(lines, blocks);
  const reservedLen = joinedLength([...reserved].map((i) => lines[i]!));

  if (reservedLen > budget) {
    const trimmed = trimmedBlocks(lines, blocks, budget - lines[0]!.length - 1);

    return { head: lines[0]!, cut: lines.length - 1 - trimmed.shown, tail: trimmed.text };
  }

  // The head runs until the first clippable line that no longer fits beside every block.
  let used = reservedLen;
  let stop = 0;

  while (stop < lines.length) {
    if (!reserved.has(stop)) {
      if (used + lines[stop]!.length + 1 > budget) break;
      used += lines[stop]!.length + 1;
    }

    stop += 1;
  }

  const tail = lines.slice(stop).filter((_, k) => reserved.has(stop + k));

  return {
    head: lines.slice(0, stop).join("\n"),
    cut: lines.length - stop - tail.length,
    tail: tail.join("\n"),
  };
};
