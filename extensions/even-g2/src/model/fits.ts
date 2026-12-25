/** Whether text shows whole on the glasses: measured on the Even Hub simulator, rounded up. */
import { WIDTH } from "./page.ts";

/** 27 px rows: an eleventh is cut in half, and text past it waits for a scroll. */
export const VISIBLE_ROWS = 10;

const ROW_WIDTH = WIDTH - 16;

const WIDE = /[mwMW@]|[^ -~]/u;

const widthOf = (text: string) => {
  let width = 0;

  for (const char of text) width += WIDE.test(char) ? 17 : 14;

  return width;
};

/** ASCII, accented Latin letters and Polaris's punctuation. The font leaves some scripts blank. */
const DRAWN = /^[\n\x20-\x7EÀ-ÿ·…—–‘’“”‹›]*$/u;

export const drawsAll = (text: string) => DRAWN.test(text);

/** Rows wrap at spaces; a word wider than a row starts its own and runs over. */
const rowsOfLine = (line: string): number => {
  let rows = 1;
  let used = 0;

  for (const word of line.split(/(?<= )/u)) {
    const width = widthOf(word);

    if (used > 0 && used + width > ROW_WIDTH) {
      rows += 1;
      used = 0;
    }

    // A glyph isn't split, so each full row of a long word may leave one glyph's room.
    const over = width > ROW_WIDTH ? Math.ceil(width / (ROW_WIDTH - 17)) - 1 : 0;

    rows += over;
    used = over > 0 ? ROW_WIDTH : used + width;
  }

  return rows;
};

export const rowsOf = (text: string) =>
  text.split("\n").reduce((rows, line) => rows + rowsOfLine(line), 0);
