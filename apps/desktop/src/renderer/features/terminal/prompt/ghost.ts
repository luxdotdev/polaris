/**
 * Autosuggestion ghost text (ADR 0144): grey text a shell draws after the cursor
 * that isn't in its buffer, as fish and zsh-autosuggestions do.
 */
import type { IBuffer, IBufferCell } from "@xterm/xterm";

/** The 256-colour greys: the ramp 232–255 and the cube's diagonal 59, 102, 145. */
const isGreyIndex = (index: number) =>
  index === 8 || (index >= 232 && index <= 255) || index === 59 || index === 102 || index === 145;

/** Channels within this of each other read as grey. */
const RGB_GREY_SPREAD = 0x18;

/** Mid to low lightness: not black, which some themes type in, and not near white. */
const RGB_GREY_MIN = 0x30;

const RGB_GREY_MAX = 0xc0;

const isGreyRgb = (rgb: number) => {
  const channels = [(rgb >> 16) & 0xff, (rgb >> 8) & 0xff, rgb & 0xff];
  const high = Math.max(...channels);

  return (
    high - Math.min(...channels) <= RGB_GREY_SPREAD && high >= RGB_GREY_MIN && high <= RGB_GREY_MAX
  );
};

const looksGhostly = (cell: IBufferCell) => {
  if (cell.isDim() !== 0) return true;

  if (cell.isFgPalette()) return isGreyIndex(cell.getFgColor());

  return cell.isFgRGB() && isGreyRgb(cell.getFgColor());
};

const styleOf = (cell: IBufferCell) =>
  [
    cell.getFgColorMode(),
    cell.getFgColor(),
    cell.isDim(),
    cell.isBold(),
    cell.isItalic(),
    cell.isUnderline(),
    cell.isInverse(),
  ].join(":");

/** The cell before `(line, col)` that holds a character, skipping a wide character's second half. */
const cellBefore = (buffer: IBuffer, cols: number, line: number, col: number) => {
  const y = col > 0 ? line : line - 1;
  const x = col > 0 ? col - 1 : cols - 1;
  const cell = buffer.getLine(y)?.getCell(x);

  if (cell?.getWidth() === 0 && x > 0) return buffer.getLine(y)?.getCell(x - 1);

  return cell;
};

const pointsIn = (text: string) => {
  let count = 0;

  for (const _ of text) count++;

  return count;
};

/** The styles of the cells holding `count` code points from `(line, col)` on. */
const stylesFrom = (buffer: IBuffer, cols: number, line: number, col: number, count: number) => {
  const cells: Array<IBufferCell> = [];
  let remaining = count;

  for (let y = line, x = col; remaining > 0; x++) {
    if (x >= cols) {
      y++;
      x = 0;
    }

    const cell = buffer.getLine(y)?.getCell(x);

    if (cell === undefined) return null;

    if (cell.getWidth() === 0) continue;
    cells.push(cell);
    remaining -= Math.max(1, pointsIn(cell.getChars()));
  }

  return cells;
};

/**
 * Whether the `count` code points from the cursor are ghost text: one style, grey
 * or dim, unlike the character before the cursor.
 */
export const isGhostAfterCursor = (buffer: IBuffer, cols: number, count: number) => {
  if (count === 0) return false;
  const line = buffer.baseY + buffer.cursorY;
  const before = cellBefore(buffer, cols, line, buffer.cursorX);
  const cells = stylesFrom(buffer, cols, line, buffer.cursorX, count);
  const first = cells?.[0];

  if (before === undefined || cells === null || first === undefined) return false;
  const style = styleOf(first);

  return (
    looksGhostly(first) &&
    style !== styleOf(before) &&
    cells.every((cell) => styleOf(cell) === style)
  );
};
