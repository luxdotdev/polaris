/**
 * A parsed diff flattened into fixed-height rows for the virtualized Changes
 * list: each file is a header, its hunks and lines (unless folded) and a foot.
 */
import type { DiffFile, DiffLine } from "./model/diff.ts";
import { alsoChangedText } from "./model/otherChanges.ts";

export type DiffRow =
  | {
      readonly kind: "file";
      readonly key: string;
      readonly file: DiffFile;
      readonly folded: boolean;
    }
  | { readonly kind: "hunk"; readonly key: string; readonly header: string }
  | { readonly kind: "line"; readonly key: string; readonly line: DiffLine }
  | { readonly kind: "note"; readonly key: string; readonly text: string }
  | { readonly kind: "foot"; readonly key: string }
  | {
      readonly kind: "comments";
      readonly key: string;
      readonly side: "new" | "old";
      readonly line: number;
    }
  | { readonly kind: "gap"; readonly key: string };

export const ROW_HEIGHT: Record<DiffRow["kind"], number> = {
  file: 36,
  hunk: 24,
  line: 20,
  note: 28,
  foot: 6,
  comments: 120,
  gap: 12,
};

/** A line's place for Comments: the new side, or the old for a removed line. */
export const lineSide = (line: DiffLine): { side: "new" | "old"; line: number } | null => {
  if (line.newNumber !== null) return { side: "new", line: line.newNumber };

  return line.oldNumber === null ? null : { side: "old", line: line.oldNumber };
};

/** Where Comment rows go: "path\0side\0line" of each thread's or draft's last line. */
export const commentMark = (path: string, side: "new" | "old", line: number) =>
  `${path}\u0000${side}\u0000${line}`;

const commentsAfter = (
  file: DiffFile,
  line: DiffLine,
  marks: ReadonlySet<string>
): ReadonlyArray<DiffRow> => {
  const at = lineSide(line);

  if (at === null || !marks.has(commentMark(file.path, at.side, at.line))) return [];

  return [{ kind: "comments", key: `comments:${commentMark(file.path, at.side, at.line)}`, ...at }];
};

const fileBody = (file: DiffFile, marks: ReadonlySet<string>): ReadonlyArray<DiffRow> => {
  if (file.binary) return [{ kind: "note", key: `${file.path}:binary`, text: "Binary file" }];

  if (file.hunks.length === 0)
    return [{ kind: "note", key: `${file.path}:empty`, text: "No line changes" }];

  return file.hunks.flatMap((hunk, h) => [
    { kind: "hunk" as const, key: `${file.path}:${h}`, header: hunk.header },
    ...hunk.lines.flatMap((line, n) => [
      { kind: "line" as const, key: `${file.path}:${h}:${n}`, line },
      ...(marks.size === 0 ? [] : commentsAfter(file, line, marks)),
    ]),
  ]);
};

/** Says the file holds others' changes too, before any of them is read as this session's. */
const sharedNote = ({ path, alsoChangedBy }: DiffFile): ReadonlyArray<DiffRow> =>
  alsoChangedBy === undefined
    ? []
    : [{ kind: "note", key: `${path}:shared`, text: alsoChangedText(alsoChangedBy) }];

export const diffRows = (
  files: ReadonlyArray<DiffFile>,
  folded: ReadonlySet<string>,
  marks: ReadonlySet<string> = new Set()
): ReadonlyArray<DiffRow> =>
  files.flatMap((file, n) => {
    const isFolded = folded.has(file.path);
    const head: DiffRow = { kind: "file", key: `file:${file.path}`, file, folded: isFolded };
    const gap: ReadonlyArray<DiffRow> = n === 0 ? [] : [{ kind: "gap", key: `gap:${file.path}` }];

    if (isFolded) return [...gap, head];

    return [
      ...gap,
      head,
      ...sharedNote(file),
      ...fileBody(file, marks),
      { kind: "foot", key: `foot:${file.path}` },
    ];
  });

/** The tab stop `white-space: pre` uses (CSS `tab-size`'s default). */
const TAB_SIZE = 8;

// East Asian wide and fullwidth ranges and emoji drawn as emoji: two monospace cells each.
const WIDE =
  /[ᄀ-ᅟ⺀-〾ぁ-㏿㐀-䶿一-鿿ꀀ-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦\u{20000}-\u{3FFFD}]|\p{Emoji_Presentation}/u;

/** The monospace cells a line takes unwrapped: tabs to their stop, wide characters as two. */
export const lineColumns = (text: string): number => {
  let columns = 0;

  for (const char of text) {
    if (char === "\t") columns += TAB_SIZE - (columns % TAB_SIZE);
    else columns += WIDE.test(char) ? 2 : 1;
  }

  return columns;
};

/** A file's widest line in cells: how far its card scrolls sideways. */
export const fileColumns = (file: DiffFile): number =>
  file.hunks.reduce(
    (widest, hunk) =>
      hunk.lines.reduce((wide, line) => Math.max(wide, lineColumns(line.text)), widest),
    0
  );
