/** The expression subset that can prove every input to a result column (ADR 0091). */
import { identifierText, type Tokens } from "./readProjection.ts";
import { symbol, word } from "./readShape.ts";
import type { ReadToken } from "./readTokens.ts";

export type Engine = "mysql" | "sqlite";

export type Proof = "safe" | "hidden" | "unknown";

export const both = (a: Proof, b: Proof): Proof =>
  a === "unknown" || b === "unknown"
    ? "unknown"
    : a === "hidden" || b === "hidden"
      ? "hidden"
      : "safe";

interface Names {
  readonly engine: Engine;
  readonly column: (path: ReadonlyArray<string>) => Proof;
  readonly subquery: (tokens: Tokens, exists?: boolean) => Proof;
}

const PURE = {
  mysql: new Set(
    "abs avg ceil ceiling char_length coalesce concat count date date_format floor length lower max min now nullif replace round row_number substr substring sum upper".split(
      " "
    )
  ),
  sqlite: new Set(
    "abs avg ceil ceiling char_length coalesce concat count date datetime floor length lower max min nullif replace round row_number strftime substr substring sum time total trim upper".split(
      " "
    )
  ),
};

const TYPES = new Set(
  "binary char date datetime decimal double float int integer nchar numeric real signed text time unsigned varchar".split(
    " "
  )
);

const UNITS = [
  "year",
  "quarter",
  "month",
  "week",
  "day",
  "hour",
  "minute",
  "second",
  "microsecond",
];

const DEPTH = 24;

const INTS = /^\d+$/;

const NUMBER = /^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

const OPERATORS = new Map<string, number>([
  ["or", 1],
  ["||", 1],
  ["and", 2],
  ["&&", 2],
  ["=", 3],
  ["==", 3],
  ["<>", 3],
  ["!=", 3],
  ["<=", 3],
  [">=", 3],
  ["<", 3],
  [">", 3],
  ["is", 3],
  ["in", 3],
  ["between", 3],
  ["like", 3],
  ["|", 4],
  ["&", 4],
  ["<<", 4],
  [">>", 4],
  ["+", 5],
  ["-", 5],
  ["*", 6],
  ["/", 6],
  ["%", 6],
]);

const WORD_OPERATORS = new Set(["or", "and", "is", "in", "between", "like"]);

function operator(tokens: Tokens, i: number) {
  const token = tokens[i];

  if (token?.kind === "word") {
    const next = tokens[i + 1];

    if (word(token, "not") && word(next, "in", "between", "like"))
      return { name: next!.lower, width: 2, precedence: 3 };

    return WORD_OPERATORS.has(token.lower)
      ? { name: token.lower, width: 1, precedence: OPERATORS.get(token.lower)! }
      : undefined;
  }

  if (token?.kind !== "symbol") return undefined;
  const next = tokens[i + 1];
  const pair = next?.kind === "symbol" ? token.lower + next.lower : "";
  const compound = OPERATORS.get(pair);
  const simple = OPERATORS.get(token.lower);

  if (compound !== undefined) return { name: pair, width: 2, precedence: compound };

  return simple === undefined ? undefined : { name: token.lower, width: 1, precedence: simple };
}

export function reference(tokens: Tokens, start = 0) {
  const first = identifierText(tokens[start]);

  if (first === undefined) return undefined;
  const path = [first];
  let end = start + 1;

  while (path.length < 3 && symbol(tokens[end], ".")) {
    const name = identifierText(tokens[end + 1]);

    if (name === undefined) break;
    path.push(name);
    end += 2;
  }

  return { path, end };
}

function closingParens(tokens: Tokens) {
  const stack: number[] = [];
  const closes = new Map<number, number>();

  for (const [i, token] of tokens.entries()) {
    if (symbol(token, "(")) stack.push(i);

    if (!symbol(token, ")")) continue;
    const open = stack.pop();

    if (open === undefined) return undefined;
    closes.set(open, i);
  }

  return stack.length === 0 ? closes : undefined;
}

class Expression {
  private at = 0;

  constructor(
    private readonly tokens: Tokens,
    private readonly names: Names,
    private readonly closes: ReadonlyMap<number, number>
  ) {}

  read(order = false) {
    const proof = order ? this.list(0, true) : this.term(0, 0);

    return this.at === this.tokens.length ? proof : undefined;
  }

  private take(symbolText: string) {
    if (!symbol(this.tokens[this.at], symbolText)) return false;
    this.at++;

    return true;
  }

  private keyword(...keywords: string[]) {
    if (!word(this.tokens[this.at], ...keywords)) return false;
    this.at++;

    return true;
  }

  private term(depth: number, min: number): Proof | undefined {
    if (depth >= DEPTH) return undefined;
    let proof = this.prefix(depth + 1);

    while (proof !== undefined) {
      const op = operator(this.tokens, this.at);

      if (op === undefined || op.precedence < min) return proof;
      this.at += op.width;
      const right = this.right(op.name, op.precedence, depth + 1);
      proof = right === undefined ? undefined : both(proof, right);
    }

    return undefined;
  }

  private right(name: string, precedence: number, depth: number): Proof | undefined {
    if (name === "in") return this.inList(depth);

    if (name === "is") this.keyword("not");
    const first = this.term(depth, precedence + 1);

    if (name !== "between" || first === undefined) return first;

    if (!this.keyword("and")) return undefined;
    const last = this.term(depth, precedence + 1);

    return last === undefined ? undefined : both(first, last);
  }

  private inList(depth: number) {
    if (this.queryAhead()) return this.subquery();

    if (!this.take("(")) return undefined;
    const proof = this.list(depth);

    return this.take(")") ? proof : undefined;
  }

  private queryAhead() {
    return symbol(this.tokens[this.at], "(") && word(this.tokens[this.at + 1], "select", "with");
  }

  private subquery(exists = false) {
    if (!this.queryAhead()) return undefined;
    const first = this.at;
    const last = this.closes.get(first);

    if (last === undefined) return undefined;
    this.at = last + 1;

    return this.names.subquery(this.tokens.slice(first + 1, last), exists);
  }

  private prefix(depth: number): Proof | undefined {
    const token = this.tokens[this.at];

    if (this.keyword("not") || this.take("+") || this.take("-") || this.take("~") || this.take("!"))
      return this.term(depth, 7);

    if (this.keyword("exists")) return this.subquery(true);

    if (this.queryAhead()) return this.subquery();

    if (this.take("(")) {
      const proof = this.term(depth, 0);

      return this.take(")") ? proof : undefined;
    }

    if (this.keyword("case")) return this.caseOf(depth);

    if (this.literal(token)) return "safe";

    if (symbol(this.tokens[this.at + 1], "(")) return this.call(depth);
    const ref = reference(this.tokens, this.at);

    if (ref === undefined) return undefined;
    this.at = ref.end;

    return this.names.column(ref.path);
  }

  private literal(token: ReadToken | undefined) {
    if (this.keyword("null")) return true;

    if (
      this.names.engine === "mysql" &&
      this.keyword("true", "false", "current_date", "current_time", "current_timestamp")
    )
      return true;

    if (
      token === undefined ||
      (token.kind !== "literal" &&
        (!NUMBER.test(token.lower) ||
          !(token.kind === "symbol" || (this.names.engine === "sqlite" && token.kind === "word"))))
    )
      return false;
    this.at++;

    return true;
  }

  private caseOf(depth: number) {
    let proof: Proof | undefined = word(this.tokens[this.at], "when")
      ? "safe"
      : this.term(depth, 0);

    let branches = 0;

    while (proof !== undefined && this.keyword("when")) {
      const when = this.term(depth, 0);

      if (when === undefined || !this.keyword("then")) return undefined;
      const then = this.term(depth, 0);
      proof = then === undefined ? undefined : both(proof, both(when, then));
      branches++;
    }

    if (proof === undefined || branches === 0) return undefined;
    const otherwise = this.keyword("else") ? this.term(depth, 0) : "safe";

    return otherwise !== undefined && this.keyword("end") ? both(proof, otherwise) : undefined;
  }

  private call(depth: number) {
    const fn = this.tokens[this.at];
    const open = this.tokens[this.at + 1];

    if (fn?.kind !== "word" || (this.names.engine === "mysql" && fn.end !== open?.start))
      return undefined;
    this.at += 2;
    const proof = this.arguments(fn.lower, depth);

    if (proof === undefined || !this.take(")")) return undefined;

    if (!this.keyword("over")) return proof;
    const window = this.window(depth);

    return window === undefined ? undefined : both(proof, window);
  }

  private arguments(fn: string, depth: number): Proof | undefined {
    if (fn === "cast") return this.cast(depth);

    if (fn === "extract" && this.names.engine === "mysql")
      return this.keyword(...UNITS) && this.keyword("from") ? this.term(depth, 0) : undefined;

    if (fn === "trim" && this.names.engine === "mysql") return this.trim(depth);

    if (!PURE[this.names.engine].has(fn)) return undefined;

    if (word(this.tokens[this.at], "select", "with")) return undefined;

    if (symbol(this.tokens[this.at], ")")) return "safe";

    if (fn === "count" && this.take("*")) return "safe";
    this.keyword("distinct", "all");

    return this.list(depth);
  }

  private trim(depth: number) {
    if (!this.keyword("both", "leading", "trailing")) return this.list(depth);
    const trim = this.term(depth, 0);

    if (trim === undefined || !this.keyword("from")) return undefined;
    const input = this.term(depth, 0);

    return input === undefined ? undefined : both(trim, input);
  }

  private cast(depth: number) {
    const value = this.term(depth, 0);

    if (value === undefined || !this.keyword("as")) return undefined;
    const type = this.tokens[this.at++];

    if (type?.kind !== "word" || !TYPES.has(type.lower)) return undefined;

    if (word(type, "signed", "unsigned")) this.keyword("integer");

    if (!this.take("(")) return value;

    if (!INTS.test(this.tokens[this.at++]?.lower ?? "")) return undefined;

    if (this.take(",") && !INTS.test(this.tokens[this.at++]?.lower ?? "")) return undefined;

    return this.take(")") ? value : undefined;
  }

  private window(depth: number) {
    if (!this.take("(")) return undefined;
    const partition = this.keyword("partition") ? this.by(depth, false) : "safe";
    const order = this.keyword("order") ? this.by(depth, true) : "safe";

    return partition !== undefined && order !== undefined && this.take(")")
      ? both(partition, order)
      : undefined;
  }

  private by(depth: number, order: boolean) {
    return this.keyword("by") ? this.list(depth, order) : undefined;
  }

  private list(depth: number, order = false) {
    let proof: Proof = "safe";

    do {
      const value = this.term(depth, 0);

      if (value === undefined) return undefined;
      proof = both(proof, value);

      if (order) this.keyword("asc", "desc");
    } while (this.take(","));

    return proof;
  }
}

export function proveExpression(tokens: Tokens, names: Names, order = false) {
  const closes = closingParens(tokens);

  return closes === undefined ? undefined : new Expression(tokens, names, closes).read(order);
}
