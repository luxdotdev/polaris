/**
 * Which scheduled passes a `*.tear.ts` file asks for (ADR 0143): a `// tear-schedules:` directive,
 * else `random` when an object literal passed to `host(...)` declares a top-level `scheduler` key.
 */

const SCHEDULE_DIRECTIVE = /^\/\/\s*tear-schedules:\s*(.+)$/;

const REGEX_PRECEDER = /[(,=:[!&|?{};+\-*%<>~^]/;

const REGEX_KEYWORD = /\b(?:return|typeof|case|do|else|in|of|void|yield|await)$/;

interface Masker {
  readonly src: string;
  out: string;
  i: number;
  /** Brace depth per open template substitution, innermost last. */
  readonly templates: Array<number>;
  braces: number;
  /** Comments that open their line, where a directive counts. */
  readonly ownLine: Array<string>;
}

const blank = (text: string) => text.replace(/[^\n]/g, " ");

const regexAllowed = (m: Masker): boolean => {
  const before = m.out.trimEnd();

  if (before.length === 0) return true;

  return REGEX_PRECEDER.test(before.at(-1)!) || REGEX_KEYWORD.test(before);
};

const skipQuoted = (m: Masker, quote: string): void => {
  let j = m.i + 1;

  while (j < m.src.length && m.src[j] !== quote && m.src[j] !== "\n")
    j += m.src[j] === "\\" ? 2 : 1;
  m.out += quote + blank(m.src.slice(m.i + 1, j)) + quote;
  m.i = j + 1;
};

/** Masks template text up to the closing backtick or the next `${`. */
const skipTemplateText = (m: Masker): void => {
  let j = m.i;

  while (j < m.src.length && m.src[j] !== "`" && !(m.src[j] === "$" && m.src[j + 1] === "{")) {
    j += m.src[j] === "\\" ? 2 : 1;
  }

  m.out += blank(m.src.slice(m.i, j));

  if (m.src[j] === "`") {
    m.out += "`";
    m.i = j + 1;
  } else {
    m.out += "${";
    m.templates.push(m.braces);
    m.braces += 1;
    m.i = j + 2;
  }
};

const skipRegex = (m: Masker): void => {
  let j = m.i + 1;
  let inClass = false;

  while (j < m.src.length && m.src[j] !== "\n") {
    const ch = m.src[j]!;

    if (ch === "\\") j += 1;
    else if (ch === "[") inClass = true;
    else if (ch === "]") inClass = false;
    else if (ch === "/" && !inClass) break;
    j += 1;
  }

  m.out += `/${blank(m.src.slice(m.i + 1, j))}/`;
  m.i = j + 1;
};

const skipComment = (m: Masker): boolean => {
  const next = m.src[m.i + 1];

  if (next !== "/" && next !== "*") return false;
  const end = next === "/" ? m.src.indexOf("\n", m.i) : m.src.indexOf("*/", m.i + 2) + 2;
  const stop = end <= 1 || end === -1 ? m.src.length : end;

  if (m.out.slice(m.out.lastIndexOf("\n") + 1).trim() === "")
    m.ownLine.push(m.src.slice(m.i, stop).trimEnd());

  m.out += blank(m.src.slice(m.i, stop));
  m.i = stop;

  return true;
};

const stepBrace = (m: Masker, ch: string): void => {
  if (ch === "{") m.braces += 1;
  else if (ch === "}") m.braces -= 1;
  m.out += ch;
  m.i += 1;

  if (ch === "}" && m.templates.at(-1) === m.braces) {
    m.templates.pop();
    skipTemplateText(m);
  }
};

const stepCode = (m: Masker): void => {
  const ch = m.src[m.i]!;

  if (ch === "'" || ch === '"') return skipQuoted(m, ch);

  if (ch === "`") {
    m.out += "`";
    m.i += 1;

    return skipTemplateText(m);
  }

  if (ch === "/" && skipComment(m)) return;

  if (ch === "/" && regexAllowed(m)) return skipRegex(m);

  stepBrace(m, ch);
};

/** Blanks comments and the contents of strings, templates and regexes, keeping offsets. */
const scan = (src: string): Masker => {
  const m: Masker = { src, out: "", i: 0, templates: [], braces: 0, ownLine: [] };

  while (m.i < src.length) stepCode(m);

  return m;
};

export const maskSource = (src: string): string => scan(src).out;

const skipTypeArgs = (code: string, from: number): number => {
  let i = from;

  while (/\s/.test(code[i] ?? "")) i += 1;

  if (code[i] !== "<") return i;
  let depth = 0;

  for (; i < code.length; i++) {
    if (code[i] === "<") depth += 1;
    else if (code[i] === ">" && code[i - 1] !== "=" && --depth === 0) return i + 1;
  }

  return i;
};

const OPENERS = "([{";

const CLOSERS = ")]}";

const METHOD_PREFIX = /^(?:(?:async|get|set|static)\s+|\*\s*)*/;

const SCHEDULER_KEY = /^(?:scheduler|(["'])scheduler\1|\[\s*(["'])scheduler\2\s*\])\s*[:(,}<]$/;

/** Finds the key in the mask, then reads it from `source`: the mask blanks a quoted name. */
const isSchedulerKey = (source: string, code: string, from: number, to: number): boolean => {
  if (from < 0) return false;
  const start = from + code.slice(from, to).search(/\S/);

  return SCHEDULER_KEY.test(source.slice(start, to).trim().replace(METHOD_PREFIX, ""));
};

const KEY_END = ",:(<}";

/** Whether the property list starting at `start` (just after `{`) has a top-level `scheduler`. */
const objectHasScheduler = (source: string, code: string, start: number): boolean => {
  let depth = 0;
  let keyStart = start;

  for (let i = start; i < code.length; i++) {
    const ch = code[i]!;

    if (depth === 0 && KEY_END.includes(ch)) {
      if (isSchedulerKey(source, code, keyStart, i + 1)) return true;
      keyStart = ch === "," ? i + 1 : -1;
    }

    if (OPENERS.includes(ch)) depth += 1;
    else if (CLOSERS.includes(ch) && depth-- === 0) return false;
  }

  return false;
};

const HOST_CALL = /(?<![\w$.])host\b/g;

/** Whether any `host(...)` call in `source` passes an object literal with a `scheduler` hook. */
export const hostDeclaresScheduler = (source: string): boolean => {
  const code = maskSource(source);

  for (const match of code.matchAll(HOST_CALL)) {
    let i = skipTypeArgs(code, match.index + match[0].length);

    while (/\s/.test(code[i] ?? "")) i += 1;

    if (code[i] !== "(") continue;
    i += 1;

    while (/\s/.test(code[i] ?? "")) i += 1;

    if (code[i] === "{" && objectHasScheduler(source, code, i + 1)) return true;
  }

  return false;
};

/** Schedules a `*.tear.ts` file requests in addition to its plain pass. */
export const schedulesForSource = (source: string): ReadonlyArray<string> => {
  const directive = scan(source)
    .ownLine.map((comment) => SCHEDULE_DIRECTIVE.exec(comment)?.[1]?.trim())
    .find((value) => value !== undefined);

  if (directive !== undefined) {
    const tokens = directive.split(/[\s,]+/).filter(Boolean);

    if (tokens.length === 0 || tokens.some((t) => t === "none" || t === "off")) return [];

    return [...new Set(tokens)];
  }

  return hostDeclaresScheduler(source) ? ["random"] : [];
};
