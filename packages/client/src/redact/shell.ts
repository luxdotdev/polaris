/** Shell text as scripts of commands and words: where a value ends and what in it runs (V-547). */
import * as names from "./keys.ts";
import { backtickEnd, endOf, pieces, type Span, unescapedIn } from "./scan.ts";

/** `$(…)`, `` `…` `` or `<(…)`, with the script inside it. */
export type Substitution = Span & { readonly script: Script; readonly backtick: boolean };

/** A quoted run of a word, or a here-document; `from` to `to` is what the quotes hold. */
export type Quote = Span & { readonly from: number; readonly to: number; readonly raw: boolean };

export type Word = Span & {
  readonly substitutions: ReadonlyArray<Substitution>;
  readonly quotes: ReadonlyArray<Quote>;
  /** `<`, `>` and the like. */
  readonly redirect: boolean;
};

/** A simple command, and where the separator after it ends. */
export type Command = Span & { readonly words: ReadonlyArray<Word>; readonly next: number };

export type Script = Span & { readonly commands: ReadonlyArray<Command> };

const MAX_DEPTH = 24;

const blanks = /(?:[ \t\r]|\\\r?\n)*/y;

const comment = /#[^\n]*/y;

const separator = /\n|;;&|;[;&]?|&&|&(?!>)|\|[|&]?|[()]/y;

const redirect = /&>>?|<<<|<<-?|<>|[<>]&|>[>|]?|</y;

const plainRun = /[^ \t\r\n\\'"`$;&|<>()]+/y;

const quotedRun = /[^\\"`$]+/y;

// By line: a run that went on past the body was read again for each here-document.
const heredocRun = /[^\\"`$\n]+/y;

const bracedRun = /[^\\'"`$}]+/y;

const arrayRun = /[^\\'"`$)]+/y;

const arrayStart = /^[A-Za-z_]\w*\+?=$/;

type Heredoc = { readonly delimiter: string; readonly raw: boolean; readonly tabs: boolean };

type Parts = { readonly substitutions: Substitution[]; readonly quotes: Quote[] };

type Reader = {
  readonly text: string;
  end: number;
  at: number;
  depth: number;
  /** A quote or a substitution never closed: the text may not be shell. */
  broken: boolean;
  heredocs: Heredoc[];
};

const skip = (reader: Reader, pattern: RegExp): boolean => {
  const end = Math.min(endOf(pattern, reader.text, reader.at), reader.end);
  const moved = end > reader.at;

  reader.at = end;

  return moved;
};

const char = (reader: Reader): string | undefined =>
  reader.at < reader.end ? reader.text[reader.at] : undefined;

// What never closes runs to the end of the text.
const breakOff = (reader: Reader) => {
  reader.broken = true;
  reader.at = reader.end;
};

const step = (reader: Reader, count = 1) => {
  reader.at = Math.min(reader.end, reader.at + count);
};

const readSubstitution = (reader: Reader, open: number, close: ")" | "`"): Substitution => {
  const start = reader.at;

  step(reader, open);
  reader.depth++;
  const { heredocs, end } = reader;

  reader.heredocs = [];

  if (reader.depth > MAX_DEPTH) breakOff(reader);
  else if (close === "`") reader.end = backtickEnd(reader.text, reader.at, end);
  const script = readScript(reader, close);

  reader.heredocs = heredocs;
  reader.end = end;
  reader.depth--;

  if (char(reader) === close) step(reader);
  else breakOff(reader);

  return { start, end: reader.at, script, backtick: close === "`" };
};

const readRaw = (reader: Reader, escapes: boolean): Quote => {
  const start = reader.at;

  step(reader);

  while (reader.at < reader.end && char(reader) !== "'") {
    if (escapes && char(reader) === "\\") step(reader, 2);
    else if (!escapes) {
      const close = reader.text.indexOf("'", reader.at);

      reader.at = close < 0 || close > reader.end ? reader.end : close;
    } else step(reader);
  }

  const to = reader.at;

  if (char(reader) === "'") step(reader);
  else breakOff(reader);

  return { start, end: reader.at, from: start + 1, to, raw: true };
};

const readDouble = (reader: Reader, parts: Parts): Quote => {
  const start = reader.at;

  step(reader);

  while (reader.at < reader.end && char(reader) !== '"') {
    if (!skip(reader, quotedRun)) readLive(reader, parts, false);
  }

  const to = reader.at;

  if (char(reader) === '"') step(reader);
  else breakOff(reader);

  return { start, end: reader.at, from: start + 1, to, raw: false };
};

// `${…}` and `NAME=(…)` hold quotes, blanks and substitutions, and stay one word.
const readEnclosed = (reader: Reader, parts: Parts, run: RegExp, close: string) => {
  reader.depth++;

  if (reader.depth > MAX_DEPTH) breakOff(reader);

  while (reader.at < reader.end && char(reader) !== close) {
    if (!skip(reader, run)) readLive(reader, parts, true);
  }

  reader.depth--;

  if (char(reader) === close) step(reader);
  else breakOff(reader);
};

/** One character that is not plain: an escape, a quote, a substitution or an expansion. */
const readLive = (reader: Reader, parts: Parts, quotes: boolean) => {
  const { text, at } = reader;
  const first = text[at];

  if (first === "\\") step(reader, text.startsWith("\\\r\n", at) ? 3 : 2);
  else if (first === "`") parts.substitutions.push(readSubstitution(reader, 1, "`"));
  else if (text.startsWith("$(", at)) parts.substitutions.push(readSubstitution(reader, 2, ")"));
  else if (text.startsWith("${", at)) {
    step(reader, 2);
    readEnclosed(reader, parts, bracedRun, "}");
  } else if (quotes && first === "'") parts.quotes.push(readRaw(reader, text[at - 1] === "$"));
  else if (quotes && first === '"') parts.quotes.push(readDouble(reader, parts));
  else step(reader);
};

const opensProcess = ({ text, at }: Reader): boolean =>
  text.startsWith("<(", at) || text.startsWith(">(", at);

const endsWord = /[ \t\r\n;&|<>()]/;

const readWord = (reader: Reader, close: string | undefined): Word => {
  const start = reader.at;
  const parts: Parts = { substitutions: [], quotes: [] };

  while (reader.at < reader.end) {
    if (skip(reader, plainRun)) continue;
    const next = char(reader) ?? "";

    if (next === "`" && close === "`") break;

    if (opensProcess(reader)) {
      parts.substitutions.push(readSubstitution(reader, 2, ")"));
    } else if (
      next === "(" &&
      reader.at - start < 256 &&
      arrayStart.test(reader.text.slice(start, reader.at))
    ) {
      step(reader);
      readEnclosed(reader, parts, arrayRun, ")");
    } else if (endsWord.test(next)) break;
    else readLive(reader, parts, true);
  }

  return { start, end: reader.at, ...parts, redirect: false };
};

// A here-document's body is one quoted word; its substitutions run unless its delimiter is quoted.
const readHeredoc = (reader: Reader, { delimiter, raw, tabs }: Heredoc): Word => {
  const start = reader.at;
  const limit = reader.end;
  const parts: Parts = { substitutions: [], quotes: [] };
  let line = start;
  let to = -1;

  while (line < limit && to < 0) {
    const stop = reader.text.indexOf("\n", line);
    const lineEnd = stop < 0 ? limit : Math.min(stop, limit);
    const content = reader.text.slice(line, lineEnd).replace(/\r$/, "");

    if ((tabs ? content.replace(/^\t+/, "") : content) === delimiter) to = line;
    else line = lineEnd + 1;
  }

  if (to < 0) {
    breakOff(reader);

    return { start, end: limit, ...parts, redirect: false };
  }

  reader.end = to;

  while (!raw && reader.at < to) {
    if (!skip(reader, heredocRun)) readLive(reader, parts, false);
  }

  reader.end = limit;
  reader.at = Math.min(limit, reader.text.indexOf(delimiter, to) + delimiter.length);
  parts.quotes.push({ start: start - 1, end: to, from: start, to, raw });

  return { start, end: to, ...parts, redirect: false };
};

const readRedirect = (reader: Reader, words: Word[], close: string | undefined): boolean => {
  const start = reader.at;

  if (opensProcess(reader) || !skip(reader, redirect)) return false;
  const operator = reader.text.slice(start, reader.at);

  words.push({ start, end: reader.at, substitutions: [], quotes: [], redirect: true });

  if (operator === "<<" || operator === "<<-") {
    skip(reader, blanks);
    const word = readWord(reader, close);
    const written = reader.text.slice(word.start, word.end);
    const delimiter = written.replace(/['"\\]/g, "");

    words.push(word);

    if (delimiter !== "") {
      reader.heredocs.push({ delimiter, raw: written !== delimiter, tabs: operator === "<<-" });
    }
  }

  return true;
};

type Nesting = { parentheses: number; cases: number };

// `)` ends the script, but not one that closes `(` or a `case` pattern.
const closes = (reader: Reader, close: string | undefined, nesting: Nesting): boolean => {
  if (close === undefined || char(reader) !== close) return false;

  return close === "`" || (nesting.parentheses === 0 && nesting.cases === 0);
};

const nest = (nesting: Nesting, token: string) => {
  if (token === "case") nesting.cases++;
  else if (token === "esac") nesting.cases = Math.max(0, nesting.cases - 1);
  else if (token === "(") nesting.parentheses++;
  else if (token === ")") nesting.parentheses = Math.max(0, nesting.parentheses - 1);
};

const wordText = (text: string, { start, end }: Span): string =>
  text.slice(start, Math.min(end, start + 256));

const readWords = (reader: Reader, close: string | undefined, nesting: Nesting): Word[] => {
  const words: Word[] = [];
  let leading = true;

  for (;;) {
    skip(reader, blanks);

    if (char(reader) === "#") skip(reader, comment);

    if (reader.at >= reader.end || closes(reader, close, nesting)) break;

    if (endOf(separator, reader.text, reader.at) > reader.at) break;

    if (readRedirect(reader, words, close)) continue;
    const word = readWord(reader, close);

    words.push(word);

    if (leading) {
      const name = wordText(reader.text, word);

      // `esac` counts at once: the `)` right after it closes the script.
      nest(nesting, name);
      leading = names.reserved.test(name);
    }
  }

  return words;
};

const readCommand = (reader: Reader, close: string | undefined, nesting: Nesting): Command => {
  const start = reader.at;
  const words = readWords(reader, close, nesting);
  const end = reader.at;

  if (!closes(reader, close, nesting) && skip(reader, separator)) {
    nest(nesting, reader.text.slice(end, reader.at));
  }

  if (reader.text[reader.at - 1] === "\n" && reader.at > end) {
    for (const heredoc of reader.heredocs.splice(0)) words.push(readHeredoc(reader, heredoc));
  }

  return { start, end, words, next: reader.at };
};

const readScript = (reader: Reader, close?: ")" | "`"): Script => {
  const start = reader.at;
  const nesting: Nesting = { parentheses: 0, cases: 0 };
  const commands: Command[] = [];

  while (reader.at < reader.end && !closes(reader, close, nesting)) {
    commands.push(readCommand(reader, close, nesting));
  }

  return { start, end: reader.at, commands };
};

/** The script of a text; `broken` when a quote or a substitution in it never closes. */
export const readShell = (text: string) => {
  const reader: Reader = {
    text,
    end: text.length,
    at: 0,
    depth: 0,
    broken: false,
    heredocs: [],
  };

  const script = readScript(reader);

  return { script, broken: reader.broken };
};

/** What a command's first word says: a tool, a word that may be one, or nothing known. */
type Evidence = "tool" | "word" | "none";

type Reading = {
  readonly evidence: Evidence;
  readonly declares: boolean;
  /** `sh -c` and `eval` run their quoted argument. */
  readonly interprets: boolean;
  readonly name: Word | undefined;
};

const nameWord = (text: string, { words }: Command) => {
  let assigned = false;

  for (let at = 0; at < words.length; at++) {
    const word = words[at];

    if (word === undefined) break;

    if (word.redirect) {
      at++;
      continue;
    }

    const written = wordText(text, word);
    const name = names.assignment.exec(written)?.[1];

    if (name === undefined && !names.reserved.test(written)) return { at, written, assigned, word };
    assigned ||= name !== undefined && !/[a-z]/.test(name);
  }
};

// `/tmp/x?token=a` is a link, not a program.
const isPath = (written: string): boolean =>
  names.path.test(written) && /^[\w./@~+-]+$/.test(written);

const evidenceOf = (text: string, command: Command): Evidence => {
  const found = nameWord(text, command);

  if (found === undefined) return "none";
  const { at, written, assigned, word } = found;
  const after = command.words.slice(at + 1, at + 17).map((next) => wordText(text, next));
  const name = written.replace(/[$`].*/s, "").replace(/['"\\]/g, "");

  if (written.includes("://") || names.quotedName.test(written)) return "none";

  // Backticks may be Markdown's or a template's, as `${…}` is, and `<(` another language's.
  const runs = word.substitutions.some(
    ({ start, script }) => script.commands.length > 0 && text.startsWith("$(", start)
  );

  if (runs || names.blankName.test(written) || isPath(written)) return "tool";

  if (names.toolName.test(name)) return "tool";

  if (names.declares.test(name)) {
    return after.some((next) => names.assignment.test(next) || names.option.test(next))
      ? "tool"
      : "none";
  }

  if (!names.toolWord.test(name)) return "none";

  return assigned || after.some((next) => names.option.test(next) || names.path.test(next))
    ? "tool"
    : "word";
};

const readings = new WeakMap<Command, Reading>();

const readingOf = (text: string, command: Command): Reading => {
  const known = readings.get(command);

  if (known !== undefined) return known;
  const { written = "", word: name } = nameWord(text, command) ?? {};

  const reading: Reading = {
    evidence: evidenceOf(text, command),
    declares: names.declares.test(written),
    name,
    interprets: command.words
      .slice(0, 16)
      .some((word) => names.interpreter.test(wordText(text, word))),
  };

  readings.set(command, reading);

  return reading;
};

/** A text read as shell, and how its offsets map to the text it was taken from. */
type View = {
  readonly text: string;
  readonly script: Script;
  /** The text is known to be a command: no evidence is asked for. */
  readonly strict: boolean;
  /** How many quoted scripts it stands in. */
  readonly depth: number;
  readonly toOuter: (at: number) => number;
  readonly toInner: (at: number) => number;
  readonly quoted: Map<number, View | undefined>;
};

/** What a rule hides. `word` ends with its shell word; `key` is where the name that it stands under starts. */
export type Hidden = Span & {
  readonly word: boolean;
  readonly key?: number;
  /** A part of a URL: the last one may go on past the URL, up to a `&` or `#`. */
  readonly url?: "last" | "inside";
};

type Mapping = Pick<View, "depth" | "toOuter" | "toInner">;

const same: Mapping = { depth: 0, toOuter: (at) => at, toInner: (at) => at };

const viewOf = (text: string, strict: boolean, mapping = same): View | undefined => {
  const { script, broken } = readShell(text);

  return broken && !strict ? undefined : { text, script, strict, ...mapping, quoted: new Map() };
};

const sliceView = (text: string, { start, end }: Span, strict: boolean, depth: number) =>
  viewOf(text.slice(start, end), strict, {
    depth,
    toOuter: (at) => at + start,
    toInner: (at) => at - start,
  });

// The index of the last item that starts at or before `at`.
const lastBefore = (items: ReadonlyArray<Span>, at: number): number => {
  let low = 0;
  let high = items.length;

  while (low < high) {
    const middle = (low + high) >> 1;

    if ((items[middle]?.start ?? 0) <= at) low = middle + 1;
    else high = middle;
  }

  return low - 1;
};

// The items that start in the span.
const startingIn = <A extends Span>(items: ReadonlyArray<A>, { start, end }: Span) =>
  items.slice(lastBefore(items, start - 1) + 1, lastBefore(items, end - 1) + 1);

type Place = {
  readonly script: Script;
  readonly index: number;
  readonly command: Command;
  readonly word: Word | undefined;
  /** The script is a substitution's that runs, so nothing in it goes on past its end. */
  readonly closed: boolean;
};

/** The innermost command that holds `at`, and its word there. */
const placeOf = (view: View, script: Script, at: number, closed = false): Place | undefined => {
  const index = lastBefore(script.commands, at);
  const command = script.commands[index];

  if (command === undefined) return;
  const nearest = command.words[lastBefore(command.words, at)];
  const word = nearest !== undefined && at <= nearest.end ? nearest : undefined;
  const inner = word?.substitutions[lastBefore(word.substitutions, at)];

  if (inner !== undefined && at >= inner.script.start && at < inner.script.end) {
    const runs = closed || runsCode(view, inner, isTool(view, command));
    const found = placeOf(view, inner.script, at, runs);

    if (found !== undefined) return found;
  }

  return { script, index, command, word, closed };
};

const isTool = (view: View, command: Command): boolean =>
  view.strict || readingOf(view.text, command).evidence === "tool";

// `export PASSWORD=correct horse` and `run -e TOKEN=Bearer abc` in free text: the rest may be secret too.
const endsWithWord = (view: View, command: Command, word?: Word): boolean => {
  if (view.strict) return true;

  const { declares: declared, name } = readingOf(view.text, command);

  if (declared) return false;
  const argument = word !== undefined && name !== undefined && name.start < word.start;

  return !argument || !/[=:](?:Bearer|Basic)$/i.test(wordText(view.text, word));
};

const isBare = (view: View, { words }: Command): boolean =>
  words.length === 1 && words[0] !== undefined && /^\w+$/.test(wordText(view.text, words[0]));

// How many empty commands (`)` before `&&`) or leading ones are looked at.
const MAX_LOOK = 8;

/** What follows the empty commands after `index`, and whether a blank or a line break stands before it. */
const following = (view: View, commands: ReadonlyArray<Command>, index: number) => {
  let spaced = false;

  for (let at = index; at < index + MAX_LOOK; at++) {
    const before = commands[at];
    const next = commands[at + 1];

    if (before === undefined || next === undefined) return;
    const separated = view.text.slice(before.end, before.next);
    const line = separated.startsWith("\n");

    // `connect(env)` is a call in another language; the shell refuses it.
    if (separated === "(" && /\w/.test(view.text[before.end - 1] ?? "")) return;
    spaced ||= !line && /[ \t]/.test(view.text[before.next] ?? "");

    if (next.words.length > 0) return { next, line, spaced };
  }
};

/** Whether what follows a command runs too, and is not more of a value of `own` with a `;` in it. */
const runsNext = (
  view: View,
  commands: ReadonlyArray<Command>,
  index: number,
  own: Command | undefined
): boolean => {
  if (view.strict) return true;
  const found = following(view, commands, index);

  if (found === undefined || own === undefined) return false;
  const { next, line, spaced } = found;
  const { evidence } = readingOf(view.text, next);
  const known = isTool(view, own);

  // `abc|env` alone may be a password.
  if (evidence === "tool") return line || spaced || known || !isBare(view, next);

  return !line && (evidence === "word" ? spaced || known : spaced && known);
};

const redirects = (view: View, command: Command, at: number): boolean => {
  if (view.strict) return true;
  const operator = command.words[at];
  const target = command.words[at + 1];

  if (operator === undefined || target === undefined || !isTool(view, command)) return false;

  return (
    /[ \t]/.test(view.text[operator.start - 1] ?? "") ||
    target.start > operator.end ||
    names.path.test(wordText(view.text, target))
  );
};

/** The first redirection of a command after `start`, up to `end`. */
const redirectAfter = (view: View, command: Command, start: number, end: number) => {
  for (let at = Math.max(0, lastBefore(command.words, start)); ; at++) {
    const word = command.words[at];

    if (word === undefined || word.start >= end) return;

    if (word.redirect && word.start >= start && redirects(view, command, at)) return word.start;
  }
};

/** The first separator or redirection after `start` that is one, up to `end`. */
const codeAfter = (view: View, place: Place, start: number, end: number): number => {
  const { commands } = place.script;

  for (let at = place.index; at < commands.length; at++) {
    const command = commands[at];

    if (command === undefined || (at > place.index && command.start >= end)) break;
    const redirected = redirectAfter(view, command, start, Math.min(end, command.end));

    if (redirected !== undefined) return redirected;

    if (command.end >= end) break;
    const separates = command.end >= start && command.next > command.end;

    if (separates && runsNext(view, commands, at, place.command)) return command.end;
  }

  return place.closed ? Math.min(end, place.script.end) : end;
};

const readsAsCode = (view: View, { commands }: Script): boolean =>
  commands.slice(0, MAX_LOOK).some((command) => {
    const { evidence } = readingOf(view.text, command);

    return evidence === "tool" || (evidence === "word" && command.words.length > 1);
  });

/** Whether a substitution holds code; a lone path or unknown word in backticks may be Markdown's. */
const runsCode = (view: View, substitution: Substitution, inTool = false): boolean => {
  if (view.strict) return true;
  const { start, script, backtick } = substitution;
  const { commands } = script;
  const lone = backtick && commands.length === 1 && commands[0]?.words.length === 1;
  // TOKEN=`x` is no Markdown.
  const assigned = inTool && /=["']?$/.test(view.text.slice(Math.max(0, start - 2), start));

  // `abc&env` may be a password in backticks.
  const code = backtick
    ? commands.slice(0, MAX_LOOK).some((command) => isTool(view, command) && !isBare(view, command))
    : readsAsCode(view, script);

  if (!code) return assigned || (inTool && !lone);

  return assigned || !lone || !names.path.test(wordText(view.text, script));
};

const unescaped = (text: string, span: Span, strict: boolean, depth: number) => {
  const { plain, toOuter, toInner } = unescapedIn(text, span.start, span.end);

  return viewOf(plain, strict, { depth, toOuter, toInner });
};

// Each script in a script is a copy, read again.
const MAX_QUOTED = 6;

/** `node -e '…'`: a program in another language, whose values end where the shell's do. */
const isProgram = ({ text }: View, { words }: Command, quote: Quote): boolean => {
  const own = lastBefore(words, quote.start);

  const before = words
    .slice(0, Math.min(own, names.MAX_OPTIONS))
    .map((word) => wordText(text, word));

  return names.opensProgram(before, text.slice(words[own]?.start ?? quote.start, quote.from + 10));
};

/** The script that a quoted argument holds, as in `sh -c "…"`; undefined when it holds none. */
const quotedScript = (view: View, command: Command, quote: Quote): View | undefined => {
  if (view.quoted.has(quote.start)) return view.quoted.get(quote.start);

  const interprets =
    readingOf(view.text, command).interprets || (view.strict && isProgram(view, command, quote));

  const strict = view.strict && interprets;

  const read = quote.raw ? sliceView : unescaped;
  const depth = view.depth + 1;

  const inner =
    depth > MAX_QUOTED
      ? undefined
      : read(view.text, { start: quote.from, end: quote.to }, strict, depth);

  const found =
    inner !== undefined && (interprets || readsAsCode(inner, inner.script)) ? inner : undefined;

  view.quoted.set(quote.start, found);

  return found;
};

const around = (word: Word | undefined, at: number): Quote | undefined => {
  const quotes = word?.quotes ?? [];
  const last = lastBefore(quotes, at);

  // A quote inside `${…}` in double quotes stands before the one around it.
  for (let index = last; index >= 0 && index > last - MAX_LOOK; index--) {
    const quote = quotes[index];

    if (quote !== undefined && quote.start < at && at <= quote.to) return quote;
  }
};

// `"$(cat x)"`: the value is this substitution and nothing else.
const isWhole = (view: View, { start, end }: Span, substitution: Substitution): boolean =>
  !substitution.backtick &&
  end - start - (substitution.end - substitution.start) <= 2 &&
  /^["']?$/.test(view.text.slice(start, substitution.start));

// `$(echo abc)`, `<<< abc` and a here-document hold the value itself, unless an interpreter runs it.
const saidIn = (view: View, { commands }: Script): ReadonlyArray<Span> => {
  const { text } = view;

  if (commands.some((command) => readingOf(text, command).interprets)) return [];

  return commands.flatMap((command) => {
    const { name } = readingOf(text, command);

    const from =
      name !== undefined && names.says.test(wordText(text, name)) ? name.end : text.length;

    return command.words.flatMap((word, at) => {
      const nested = word.substitutions.flatMap(({ script }) => saidIn(view, script));
      const before = command.words[at - 1];
      const document = nested.length === 0 && word.quotes[0]?.start === word.start - 1;
      const operand = before?.redirect === true ? wordText(text, before) === "<<<" : undefined;
      const said = document || (operand ?? word.start >= from);

      if (!said || word.redirect || names.unsaid.test(wordText(text, word))) return nested;

      return [...pieces(view.text, word, word.substitutions), ...nested];
    });
  });
};

// A substitution under a credential's name: free text shows its code without the value it holds.
const codeOf = (view: View, { start, end, script }: Substitution): ReadonlyArray<Span> => {
  if (view.strict) return [{ start, end }];
  const said = saidIn(view, script).toSorted((a, b) => a.start - b.start);

  return [...said, { start: end, end }].map((next, index) => ({
    start: said[index - 1]?.end ?? start,
    end: next.start,
  }));
};

/** Every substitution in the hidden span whose script reads as code. */
const codeInside = (view: View, place: Place, span: Span): ReadonlyArray<Span> => {
  const { commands } = place.script;
  const first = place.command.words[lastBefore(place.command.words, span.start)];
  const from = first?.start ?? span.start;
  const last = lastBefore(commands, span.end - 1);

  return commands.slice(place.index, last + 1).flatMap((command) => {
    const tool = isTool(view, command);
    const start = Math.max(0, lastBefore(command.words, from));
    const words = command.words.slice(start, lastBefore(command.words, span.end - 1) + 1);

    return words
      .flatMap((word) => startingIn(word.substitutions, span))
      .filter(
        (substitution) => isWhole(view, span, substitution) || runsCode(view, substitution, tool)
      )
      .flatMap((substitution) => codeOf(view, substitution));
  });
};

// `PASSWORD= make` and `password:⏎ make`: the value is empty, and what follows runs.
const isEmpty = (view: View, place: Place, hidden: Hidden): boolean => {
  const { script, index, command } = place;
  const { key, start, word } = hidden;

  if (view.strict && place.word?.redirect === true) return true;

  if (key === undefined || key >= start) return false;
  const under = placeOf(view, view.script, key);

  // The substitution that the name stands in ends before the value: `$(x TOKEN=)abc`.
  if (under?.closed === true && under.script.end <= start) return true;

  if (key < script.start) return false;

  if (key < command.start) {
    const named = lastBefore(script.commands, key);

    return (
      named >= 0 && named < index && runsNext(view, script.commands, named, script.commands[named])
    );
  }

  const name = command.words[lastBefore(command.words, key)];

  return (
    word &&
    name !== undefined &&
    name.end < start &&
    view.text[name.end - 1] === "=" &&
    isTool(view, command) &&
    endsWithWord(view, command)
  );
};

const inQuotes = (inner: View, quote: Quote, hidden: Hidden): ReadonlyArray<Span> | undefined => {
  const { start, end, word, key } = hidden;

  const within: Hidden = {
    start: inner.toInner(start),
    end: inner.toInner(Math.min(end, quote.to)),
    word,
    ...(hidden.url !== undefined && { url: hidden.url }),
    ...(key !== undefined && key >= quote.from && { key: inner.toInner(key) }),
  };

  return visibleIn(inner, within)?.map((piece) => ({
    start: inner.toOuter(piece.start),
    end: inner.toOuter(piece.end),
  }));
};

// `--password a`, `-u bob:a` and `'--token=a,b=c'`: the value is all that is left of its word.
const isFlagged = ({ text }: View, word: Word | undefined, hidden: Hidden): word is Word => {
  const { word: named, key } = hidden;

  if (!named || key === undefined || word?.redirect !== false) return false;

  return (
    key < word.start || (key <= word.start + 1 && names.flagFirst.test(text.slice(key, key + 2)))
  );
};

// `'TOKEN=a,b=c'`. After a line break an unknown tool may run it, and who approves a command sees that.
const isVariable = (
  { text, strict }: View,
  word: Word | undefined,
  hidden: Hidden
): word is Word => {
  const { word: named, key = 0 } = hidden;

  if (!named || word?.redirect !== false || key < word.start || key > word.start + 1) return false;

  return (
    names.variable.test(text.slice(key, key + 130)) &&
    !(strict && text.slice(hidden.start, word.end).includes("\n"))
  );
};

// A flag's own value is no script, except where the command runs its arguments.
const isLiteral = (view: View, command: Command, word: Word | undefined, hidden: Hidden) =>
  isFlagged(view, word, hidden) &&
  isTool(view, command) &&
  !readingOf(view.text, command).interprets;

/** The end of the shell word or quoted argument that the value is in, where the text reads as a command. */
const wordStop = (view: View, place: Place, quote: Quote | undefined, hidden: Hidden): number => {
  const { command, word } = place;
  const { start, end } = hidden;

  // A value that runs a script stands in a command, whatever the rest says.
  const known =
    isTool(view, command) ||
    startingIn(word?.substitutions ?? [], hidden).some(
      (substitution) => !substitution.backtick && runsCode(view, substitution)
    );

  if (!known) return end;

  if (isFlagged(view, word, hidden) || isVariable(view, word, hidden)) {
    if (quote !== undefined) return word.end - Number(word.quotes.at(-1)?.end === word.end);

    if (word.end >= end) return word.end;
  }

  if (quote !== undefined) return Math.min(end, quote.to);

  if (word === undefined || word.start > start || word.redirect) return end;
  const opened = word.quotes[lastBefore(word.quotes, end - 1)];

  // A range may end inside the value's quotes: at a line break, or at a blank in `bob:'a b'`.
  if (opened !== undefined && opened.start >= start && opened.end > end) return word.end;

  // `abc\\; next`: an escaped separator is part of the word.
  if (end < word.end && view.text[end - 1] === "\\") return word.end;

  return hidden.word && endsWithWord(view, command, word) ? Math.min(end, word.end) : end;
};

/** `'token='abc`: the value goes on after the quote that its name stands in, or is empty. */
const afterQuote = (view: View, hidden: Hidden, { end }: Quote, word: Word) => {
  if (end >= word.end) return [];
  const rest = { start: end, end: word.end };

  return visibleIn(view, { ...hidden, ...rest }) ?? [rest];
};

// A quote in the code ended the range early: the value goes on after the code.
const pastCode = (view: View, hidden: Hidden, after: number, end: number): Span => {
  const part = hidden.url === "last" ? view.text.slice(after, end).search(/[&#]/) : -1;

  return { start: hidden.start, end: part < 0 ? end : after + part };
};

/** What of a hidden range is a value, where some of it is code; undefined when all of it is. */
const visibleIn = (view: View, hidden: Hidden): ReadonlyArray<Span> | undefined => {
  const { start } = hidden;
  const place = placeOf(view, view.script, start);

  if (place === undefined) return;

  if (isEmpty(view, place, hidden)) return [];
  const { word, command } = place;
  const quote = around(word, start);

  if (word !== undefined && quote?.to === start && isTool(view, command)) {
    return afterQuote(view, hidden, quote, word);
  }

  const script =
    quote && !isLiteral(view, command, word, hidden) && quotedScript(view, command, quote);

  if (quote && script) return inQuotes(script, quote, hidden);
  const end = codeAfter(view, place, start, wordStop(view, place, quote, hidden));
  const span = { start, end };
  const inside = codeInside(view, place, span);
  const after = inside.at(-1)?.end ?? 0;

  if (inside.length === 0 && span.end === hidden.end) return;

  if (after <= span.end || word === undefined || hidden.url === "inside") {
    return pieces(view.text, span, inside);
  }

  const rest = pastCode(view, hidden, after, quote?.to ?? word.end);

  return pieces(view.text, rest, codeInside(view, place, rest));
};

// JSON and markup are data, whatever words they hold.
const data = /^\s*(?:\{\s*["'}]|\[\s*[{["'\d]|<[\w!?/])/;

// What may be code, or a quote or an escape that the range cut open.
const mayBeCode = (value: string): boolean =>
  /[\s;&|<>()$`]|\\$/.test(value) ||
  (/^["']/.test(value) && (value.length === 1 || value.at(-1) !== value[0]));

type Line = Span & { readonly view: View | undefined };

/** Reads a text as shell once, when a range in it first needs it. */
export type ShellReader = (hidden: Hidden) => ReadonlyArray<Span> | undefined;

/**
 * What stays hidden of a range in `text`. In free text only what reads as a command is taken for one:
 * a password may hold a `;` or a blank too, and stays hidden with them.
 */
export const shellReader = (text: string, strict: boolean): ShellReader => {
  let whole: View | undefined | null = null;
  let line: Line = { start: 0, end: -1, view: undefined };

  const lineView = (at: number): Line => {
    if (at < line.start || at > line.end) {
      const start = text.lastIndexOf("\n", at - 1) + 1;
      const stop = text.indexOf("\n", at);
      const end = stop < 0 ? text.length : stop;

      line = { start, end, view: sliceView(text, { start, end }, false, 0) };
    }

    return line;
  };

  return (hidden) => {
    if (!strict) {
      const ends = /^(?:[\s;&|<>()]|$)/.test(text.slice(hidden.end, hidden.end + 1));

      if (data.test(text) || (ends && !mayBeCode(text.slice(hidden.start, hidden.end)))) return;
    }

    if (whole === null) whole = viewOf(text, strict);

    if (whole !== undefined) return visibleIn(whole, hidden);
    const { start, end, view } = lineView(hidden.start);

    if (view === undefined || hidden.end > end) return;

    return visibleIn(view, {
      ...hidden,
      start: hidden.start - start,
      end: hidden.end - start,
      ...(hidden.key !== undefined && { key: Math.max(0, hidden.key - start) }),
    })?.map((piece) => ({ start: piece.start + start, end: piece.end + start }));
  };
};
