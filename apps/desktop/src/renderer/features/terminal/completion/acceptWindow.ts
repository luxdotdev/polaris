/**
 * Which input leaves the shell's line editor reading the line, so an accept request sent after
 * it still reaches the editor (ADR 0144, Security boundary).
 */

/** Ctrl keys every supported shell binds to a line edit, a history step or its own completion. */
const EDITING_CONTROLS = new Set("\x01\x02\x05\x06\x08\x09\x0b\x0c\x0e\x10\x15\x17\x19\x1f\x7f");

const ESC = "\\x1b";

/** Arrows, Home, End and Shift+Tab; Ins, Del and Page keys; Alt+B, D, F and Backspace. */
const EDITING_KEY = new RegExp(
  `^${ESC}(?:\\[[\\d;]*[A-DFHZ]|\\[[1-8](?:;\\d+)?~|O[A-DFH]|[bdfBDF\\x7f])$`
);

/** What the terminal answers by itself: focus, mouse, cursor, device, mode and colour reports. */
const REPORT = new RegExp(
  `^${ESC}(?:\\[[IO]|\\[<[\\d;]+[Mm]|\\[[?>]?[\\d;]*(?:[cRn]|\\$y)|\\[M[^]{3}|[\\]P][^]*(?:\\x07|${ESC}\\\\))$`
);

const PASTE = new RegExp(`^${ESC}\\[200~[^\\r\\n\\x1b]*${ESC}\\[201~$`);

const isText = (data: string) => !/\p{Cc}/u.test(data);

/**
 * True for text and the keys above. Any other key may submit the line (Ctrl+O, a CSI-u Enter),
 * start a program on the terminal (fzf's Ctrl+T, `bind -x`), or take the next byte literally
 * (Ctrl+V), so no accept request may follow it at this prompt (V-170, V-172). A lone Esc closes
 * too: the text after it may complete a Meta binding, as Esc then C does for fzf's Alt+C.
 */
export const keepsLineEditor = (data: string): boolean =>
  isText(data) ||
  EDITING_CONTROLS.has(data) ||
  EDITING_KEY.test(data) ||
  REPORT.test(data) ||
  PASTE.test(data);
