/** Reads the command line at a prompt out of the xterm buffer, after the OSC 133;B position. */
import type { IBuffer } from "@xterm/xterm";
import { isGhostAfterCursor } from "./ghost.ts";

/** A buffer cell: `line` is absolute (scrollback included), `col` zero-based. */
export interface CellPosition {
  readonly line: number;
  readonly col: number;
}

/** The text typed at the prompt, and the cursor in it in Unicode code points. */
export interface BufferLine {
  readonly text: string;
  readonly cursor: number;
}

/** Unicode code points in `text`: the unit of the buffer report's cursor. */
export const codePoints = (text: string) => {
  let count = 0;

  for (const _ of text) count++;

  return count;
};

/** The row of `start` and the soft-wrapped rows after it: one logical line. */
const logicalRows = (buffer: IBuffer, start: number) => {
  let last = start;

  while (buffer.getLine(last + 1)?.isWrapped === true) last++;

  return last;
};

/** A run of 2+ spaces, then text reaching the right edge: a right prompt such as zsh's RPROMPT. */
const RIGHT_PROMPT = / {2,}\S+(?: \S+)* ?$/u;

/**
 * Text after the cursor, without trailing blanks and, on a one-row input that
 * reaches the right edge, without the right prompt drawn there.
 */
const afterCursor = (text: string, oneRow: boolean, cols: number, rowLength: number) => {
  if (oneRow && rowLength >= cols - 1) {
    const match = RIGHT_PROMPT.exec(text);

    if (match !== null) return text.slice(0, match.index);
  }

  return text.trimEnd();
};

/**
 * The text of cells `[from, to)` of row `y`, leaving out the empty last cell xterm
 * skips when a wide character doesn't fit and wraps to the next row.
 */
const rowText = (buffer: IBuffer, y: number, cols: number, from: number, to: number) => {
  const row = buffer.getLine(y);

  if (row === undefined) return "";
  const text = row.translateToString(false, from, to);

  if (to < cols || from >= cols - 1) return text;

  const next = buffer.getLine(y + 1);

  const padding =
    next?.isWrapped === true &&
    next.getCell(0)?.getWidth() === 2 &&
    row.getCell(cols - 1)?.getChars() === "";

  return padding ? text.slice(0, -1) : text;
};

const readRows = (
  buffer: IBuffer,
  cols: number,
  start: CellPosition,
  last: number
): BufferLine | null => {
  const cursorLine = buffer.baseY + buffer.cursorY;

  if (cursorLine < start.line || cursorLine > last) return null;

  if (cursorLine === start.line && buffer.cursorX < start.col) return null;
  let before = "";
  let after = "";

  for (let y = start.line; y <= last; y++) {
    const row = buffer.getLine(y);

    if (row === undefined) return null;
    const from = y === start.line ? start.col : 0;

    if (y < cursorLine) before += rowText(buffer, y, cols, from, cols);
    else if (y > cursorLine) after += rowText(buffer, y, cols, from, cols);
    else {
      before += row.translateToString(false, from, buffer.cursorX);
      after += rowText(buffer, y, cols, Math.max(from, buffer.cursorX), cols);
    }
  }

  const rowLength = buffer.getLine(start.line)?.translateToString(true).length ?? 0;
  const text = before + afterCursor(after, last === start.line, cols, rowLength);

  return { text, cursor: codePoints(before) };
};

/** zsh can draw a wrapped line across rows xterm doesn't mark as wrapped. */
const reportedLastRow = (buffer: IBuffer, start: CellPosition, text: string): number | null => {
  let remaining = text;

  for (let y = start.line; remaining !== ""; y++) {
    const row = buffer.getLine(y);

    if (row === undefined) return null;
    const drawn = row.translateToString(false, y === start.line ? start.col : 0);

    if (drawn.trimEnd() === remaining.trimEnd()) return y;

    if (drawn === "" || !remaining.startsWith(drawn)) return null;
    remaining = remaining.slice(drawn.length);
  }

  return null;
};

/** The report, when the drawn line is it plus text after a cursor at its end: ghost text. */
const reportBeforeGhost = (drawn: BufferLine | null, report: BufferLine) =>
  drawn !== null &&
  report.cursor === codePoints(report.text) &&
  drawn.cursor === report.cursor &&
  drawn.text.length > report.text.length &&
  drawn.text.startsWith(report.text);

/** The drawn line up to the cursor when what follows it looks like ghost text. */
const withoutGhost = (buffer: IBuffer, cols: number, read: BufferLine | null) => {
  if (read === null || read.cursor === 0) return read;
  let before = "";
  let points = 0;

  for (const char of read.text) {
    if (points++ === read.cursor) break;
    before += char;
  }

  return isGhostAfterCursor(buffer, cols, codePoints(read.text) - read.cursor)
    ? { text: before, cursor: read.cursor }
    : read;
};

/** Prefer the rendered input; a report can explain otherwise ambiguous row boundaries. */
export const readBufferLine = (
  buffer: IBuffer,
  cols: number,
  start: CellPosition,
  report: BufferLine | null
): BufferLine | null => {
  const last = logicalRows(buffer, start.line);
  const drawn = readRows(buffer, cols, start, last);

  if (report === null) return withoutGhost(buffer, cols, drawn);

  if (report.text === drawn?.text) return drawn;

  if (reportBeforeGhost(drawn, report)) return report;

  if (report.text.includes("\n")) return drawn ?? report;
  const end = reportedLastRow(buffer, start, report.text);

  return withoutGhost(
    buffer,
    cols,
    end !== null && end > last ? readRows(buffer, cols, start, end) : drawn
  );
};
