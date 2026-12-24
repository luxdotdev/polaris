/**
 * A file's change as edits: runs of removed lines and the lines that took their place. Evidence
 * (an item's patch) and the diff shown are both read as edits, so they can be matched (ADR 0153).
 */

export interface LineEdit {
  readonly removed: ReadonlyArray<string>;
  readonly added: ReadonlyArray<string>;
}

/** An edit where a `-U0` hunk puts it; a side with no lines names the line before it. */
export interface PlacedEdit extends LineEdit {
  readonly oldStart: number;
  readonly oldLines: number;
  readonly newStart: number;
  readonly newLines: number;
}

/** Harnesses read a checkout's CRLF lines, git diffs what it stored: an ending is no difference. */
const withoutCr = (line: string) => (line.endsWith("\r") ? line.slice(0, -1) : line);

/** The edits of a `FilePatch.diff`: its hunks without their context. */
export const patchEdits = (diff: string): ReadonlyArray<LineEdit> => {
  const edits: Array<{ removed: Array<string>; added: Array<string> }> = [];
  let open: { removed: Array<string>; added: Array<string> } | null = null;

  for (const line of diff.split("\n")) {
    const sign = line[0];

    if (sign === "\\") continue;

    if (sign !== "-" && sign !== "+") {
      open = null;
      continue;
    }

    if (open === null || (sign === "-" && open.added.length > 0)) {
      open = { removed: [], added: [] };
      edits.push(open);
    }

    (sign === "-" ? open.removed : open.added).push(withoutCr(line.slice(1)));
  }

  return edits;
};

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

const count = (text: string | undefined) => (text === undefined ? 1 : Number(text));

/** The edits of one file's `git diff -U0`, read by its hunks' counts: a line may look like a header. */
export const placedEdits = (patch: string): ReadonlyArray<PlacedEdit> => {
  const lines = patch.split("\n");
  const edits: Array<PlacedEdit> = [];

  for (let at = 0; at < lines.length; at++) {
    const match = HUNK.exec(lines[at]!);

    if (match === null) continue;
    const oldLines = count(match[2]);
    const newLines = count(match[4]);
    const body: Array<string> = [];

    while (body.length < oldLines + newLines && at + 1 < lines.length) {
      const line = lines[++at]!;

      if (!line.startsWith("\\")) body.push(withoutCr(line.slice(1)));
    }

    edits.push({
      oldStart: Number(match[1]),
      oldLines,
      newStart: Number(match[3]),
      newLines,
      removed: body.slice(0, oldLines),
      added: body.slice(oldLines),
    });
  }

  return edits;
};

/** Each line with its `\n`, so joining them gives the text back. */
const wholeLines = (text: string): Array<string> => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];

/** `after` with `edits` undone, from `before`'s lines: the file as everyone else left it. */
export const withoutEdits = (
  before: string,
  after: string,
  edits: ReadonlyArray<PlacedEdit>
): string => {
  const old = wholeLines(before);
  const now = wholeLines(after);

  for (const edit of edits.toSorted((a, b) => b.newStart - a.newStart)) {
    const from = edit.newLines === 0 ? edit.newStart : edit.newStart - 1;
    const back = edit.oldLines === 0 ? [] : old.slice(edit.oldStart - 1).slice(0, edit.oldLines);

    now.splice(from, edit.newLines, ...back);
  }

  return now.join("");
};

/** What a set of edits holds, to match others against. */
export interface EditSet {
  /** The edits a file tool made, whole: one of the diff's that is the same is that tool's. */
  readonly exact: ReadonlySet<string>;
  readonly removed: ReadonlySet<string>;
  readonly added: ReadonlySet<string>;
}

const keyOf = (edit: LineEdit) => JSON.stringify([edit.removed, edit.added]);

/**
 * `made` are a writer's own; `seen` only appeared while its command ran, so one can hold another's
 * lines too. A line both removed and added is only rewritten around, so it proves nothing.
 */
export const editSet = (
  made: ReadonlyArray<LineEdit>,
  seen: ReadonlyArray<LineEdit> = []
): EditSet => {
  const removed = new Set<string>();
  const added = new Set<string>();

  for (const edit of [...made, ...seen]) {
    const [before, after] = [new Set(edit.removed), new Set(edit.added)];

    for (const line of before) if (!after.has(line)) removed.add(line);

    for (const line of after) if (!before.has(line)) added.add(line);
  }

  return { exact: new Set(made.map(keyOf)), removed, added };
};

/** Braces and blank lines are in everyone's edits. */
const telling = (line: string) => /[\p{L}\p{N}]/u.test(line);

const lineCovered = (edit: LineEdit, set: EditSet) =>
  [...edit.removed, ...edit.added].some(telling) &&
  edit.removed.every((line) => set.removed.has(line)) &&
  edit.added.every((line) => set.added.has(line));

/** Whether `set` accounts for all of `edit`: the same edit, or one whose every line it holds. */
export const covers = (set: EditSet, edit: LineEdit): boolean =>
  set.exact.has(keyOf(edit)) || lineCovered(edit, set);

/** Whether `edit` puts in a line that `set` put in somewhere. */
export const addsAny = (set: EditSet, edit: LineEdit): boolean =>
  edit.added.some((line) => telling(line) && set.added.has(line));

const touches = (set: EditSet, edit: LineEdit) =>
  edit.removed.some((line) => telling(line) && set.removed.has(line)) || addsAny(set, edit);

/** Whether `edit` is `mine`'s and can't be `theirs`. */
export const proves = (mine: EditSet, theirs: EditSet, edit: LineEdit): boolean =>
  (mine.exact.has(keyOf(edit)) && !covers(theirs, edit)) ||
  (lineCovered(edit, mine) && !touches(theirs, edit));
