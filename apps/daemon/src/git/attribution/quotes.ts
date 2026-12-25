/** The quoted strings of a program's text, whichever its language, in linear time. Pure. */

const QUOTE = /'''|"""|['"`]/g;

const LINE_END = /[\n\r\u2028\u2029]/;

/** For each place in `code`, where a string open there with `quote` closes, or -1. */
const closings = (code: string, quote: string): Int32Array => {
  const closes = new Int32Array(code.length + 2).fill(-1);

  for (let at = code.length - 1; at >= 0; at -= 1) {
    const char = code[at]!;

    if (char === quote) closes[at] = at;
    else if (char === "\\") closes[at] = LINE_END.test(code[at + 1] ?? "\n") ? -1 : closes[at + 2]!;
    else closes[at] = char === "\n" && quote !== "`" ? -1 : closes[at + 1]!;
  }

  return closes;
};

/** What stands inside each string of `code`, in order. A quote nothing closes is passed over. */
export const strings = (code: string): ReadonlyArray<string> => {
  const found: Array<string> = [];
  const known = new Map<string, Int32Array>();
  const unclosed = new Set<string>();

  const closing = (quote: string, from: number): number => {
    if (quote.length === 3) return unclosed.has(quote) ? -1 : code.indexOf(quote, from);
    const closes = known.get(quote) ?? closings(code, quote);
    known.set(quote, closes);

    return closes[from]!;
  };

  QUOTE.lastIndex = 0;

  for (let open = QUOTE.exec(code); open !== null; open = QUOTE.exec(code)) {
    let quote = open[0];
    let end = closing(quote, open.index + quote.length);

    if (end < 0 && quote.length === 3) {
      unclosed.add(quote);
      quote = quote[0]!;
      end = closing(quote, open.index + 1);
    }

    if (end >= 0) found.push(code.slice(open.index + quote.length, end));
    QUOTE.lastIndex = end < 0 ? open.index + 1 : end + quote.length;
  }

  return found;
};
