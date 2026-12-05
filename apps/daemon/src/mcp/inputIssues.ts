import { Match, Predicate, Result, Schema, SchemaAST, SchemaIssue } from "effect";

/**
 * A schema refusal of a tool's input, in the words a model needs to retry once:
 * where (`path`, e.g. `action.worker.host`), what was wrong, and the shape expected there.
 */
export interface InputIssue {
  readonly path: string;
  readonly problem: string;
  readonly expected: string;
  readonly fix: string;
}

/** A refusal's `message` and `fix` lines, naming every offending path (the first few). */
export interface InputRefusal {
  readonly message: string;
  readonly fix: string;
  readonly issues: ReadonlyArray<InputIssue>;
}

const MAX_ISSUES = 5;

const MAX_FIELDS = 12;

const MAX_DEPTH = 2;

type Path = ReadonlyArray<PropertyKey>;

/** A key that reads as a field name; any other key (an unknown key, a record key) may be a secret. */
const FIELD_NAME = /^[A-Za-z_][A-Za-z_]{0,31}$/;

const segment = (key: PropertyKey, index: number) => {
  if (Predicate.isNumber(key)) return `[${key}]`;
  const name = String(key);

  if (!FIELD_NAME.test(name)) return `[a key of ${name.length} characters]`;

  return index === 0 ? name : `.${name}`;
};

const formatPath = (path: Path) => (path.length === 0 ? "input" : path.map(segment).join(""));

type Value = Schema.Json | undefined;

/** Path segments whose values or keys a refusal never echoes (credentials, headers, bodies, settings values). */
const SENSITIVE =
  /header|auth|token|passw|secret|key|credential|cookie|session|connection|dsn|url|uri|body|value|env|private/i;

const isSensitive = (path: Path) => path.some((key) => SENSITIVE.test(String(key)));

const isJsonArray = Schema.is(Schema.Array(Schema.Json));

const isJsonObject = Schema.is(Schema.JsonObject);

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

const keysOf = (value: Schema.JsonObject, path: Path) => {
  const keys = Object.keys(value);

  if (keys.length === 0) return "an empty object";

  if (isSensitive(path) || keys.some((key) => key.length > 40))
    return `an object with ${plural(keys.length, "key")}`;

  return `an object with keys ${keys.slice(0, MAX_FIELDS).join(", ")}${keys.length > MAX_FIELDS ? ", …" : ""}`;
};

/**
 * What a refusal says it got: the value's kind and size, never its content, tags included, so a
 * credential at any path never reaches a transcript. Object keys only off sensitive paths.
 */
export const redactedKind = (value: Value, path: Path): string => {
  if (value === undefined) return "nothing";

  if (value === null) return "null";

  if (Predicate.isBoolean(value)) return "a boolean";

  if (Predicate.isNumber(value)) return "a number";

  if (Predicate.isString(value)) return `a string of ${plural(value.length, "character")}`;

  if (isJsonArray(value)) return `an array of ${plural(value.length, "item")}`;

  return isJsonObject(value) ? keysOf(value, path) : "a value";
};

const at = (value: Value, key: PropertyKey): Value => {
  if (Predicate.isNumber(key)) return isJsonArray(value) ? value[key] : undefined;

  return Predicate.isString(key) && isJsonObject(value) ? value[key] : undefined;
};

const literalText = (literal: SchemaAST.LiteralValue) =>
  Predicate.isBigInt(literal) ? `${literal}` : JSON.stringify(literal);

const checkTexts = (ast: SchemaAST.AST) =>
  (ast.checks ?? []).flatMap((check) => {
    const expected = check.annotations?.expected;

    return Predicate.isString(expected) ? [expected.replace(/^a value /, "")] : [];
  });

const withChecks = (base: string, ast: SchemaAST.AST) => {
  const checks = checkTexts(ast);

  return checks.length === 0 ? base : `${base} ${checks.join(", ")}`;
};

const fieldList = (ast: SchemaAST.Objects) => {
  const names = ast.propertySignatures.map(
    (field) => `${String(field.name)}${SchemaAST.isOptional(field.type) ? "?" : ""}`
  );

  const shown = names.slice(0, MAX_FIELDS).join(", ");

  return names.length > MAX_FIELDS ? `${shown}, …` : shown;
};

/** The literal-valued key every object member of a union shares (`_tag`, `verb`…), if any. */
const discriminant = (members: ReadonlyArray<SchemaAST.AST>) => {
  const objects = members.flatMap((member) => {
    const ast = SchemaAST.toEncoded(member);

    return SchemaAST.isObjects(ast) ? [ast] : [];
  });

  if (objects.length < 2 || objects.length !== members.length) return undefined;
  const [first] = objects;

  for (const field of first?.propertySignatures ?? []) {
    const values = objects.map(
      (member) => member.propertySignatures.find((p) => p.name === field.name)?.type
    );

    if (values.every((type) => type !== undefined && SchemaAST.isLiteral(type))) {
      return {
        key: field.name,
        values: values.flatMap((type) => (type && SchemaAST.isLiteral(type) ? [type.literal] : [])),
      };
    }
  }

  return undefined;
};

const describeUnion = (ast: SchemaAST.Union, depth: number): string => {
  const types = ast.types.map(SchemaAST.toEncoded);
  const tagged = discriminant(types);

  if (tagged !== undefined) {
    return `an object whose ${String(tagged.key)} is one of ${tagged.values.map(literalText).join(", ")}`;
  }

  if (types.every(SchemaAST.isLiteral)) {
    return `one of ${types.map((type) => literalText(type.literal)).join(", ")}`;
  }

  return types.map((type) => describe(type, depth)).join(", or ");
};

const describeArrays = (ast: SchemaAST.Arrays, depth: number) => {
  const [rest] = ast.rest;

  if (ast.elements.length === 0 && rest !== undefined) {
    return withChecks(`an array, each item ${describe(rest, depth + 1)}`, ast);
  }

  return `an array of ${ast.elements.length} items`;
};

const describeObjects = (ast: SchemaAST.Objects) => {
  if (ast.propertySignatures.length === 0 && ast.indexSignatures.length > 0) {
    return "an object of key-value pairs";
  }

  return `an object with fields ${fieldList(ast)}`;
};

/** The shape a value must have, for the reader of a refusal: `a string with a length of at least 1`. */
export const describe = (input: SchemaAST.AST, depth = 0): string => {
  const ast = SchemaAST.toEncoded(input);
  const expected = ast.annotations?.expected;

  if (Predicate.isString(expected)) return expected;

  if (depth > MAX_DEPTH) return "a value as the input schema describes";

  return Match.value(ast).pipe(
    Match.tag("String", (node) => withChecks("a string", node)),
    Match.tag("Number", (node) => withChecks("a number", node)),
    Match.tag("Boolean", () => "true or false"),
    Match.tag("Null", () => "null"),
    Match.tags({ Unknown: () => "any JSON value", Any: () => "any JSON value" }),
    Match.tag("Literal", (node) => literalText(node.literal)),
    Match.tag(
      "Enum",
      (node) => `one of ${node.enums.map(([, value]) => literalText(value)).join(", ")}`
    ),
    Match.tag("Union", (node) => describeUnion(node, depth + 1)),
    Match.tag("Arrays", (node) => describeArrays(node, depth)),
    Match.tag("Objects", describeObjects),
    Match.tag("Suspend", (node) => describe(node.thunk(), depth + 1)),
    Match.orElse((node) => SchemaAST.resolveIdentifier(node) ?? "a valid value")
  );
};

interface Walk {
  readonly path: Path;
  readonly value: Value;
  /** The schema at this path, as its parent object or array declares it. */
  readonly declared: SchemaAST.AST | undefined;
}

const declaredAt = (owner: SchemaAST.AST, key: PropertyKey): SchemaAST.AST | undefined => {
  const ast = SchemaAST.toEncoded(owner);

  if (SchemaAST.isObjects(ast)) {
    return ast.propertySignatures.find((field) => field.name === key)?.type;
  }

  if (SchemaAST.isArrays(ast) && Predicate.isNumber(key)) return ast.elements[key] ?? ast.rest[0];

  return undefined;
};

const issueAt = (walk: Walk, problem: string, expected: string, fix: string): InputIssue => ({
  path: formatPath(walk.path),
  problem,
  expected,
  fix,
});

const wrongType = (walk: Walk, ast: SchemaAST.AST) => {
  const expected = describe(ast);
  const path = formatPath(walk.path);

  return issueAt(
    walk,
    `got ${redactedKind(walk.value, walk.path)}`,
    expected,
    `Send ${path} as ${expected}.`
  );
};

const unknownField = (walk: Walk, owner: SchemaAST.AST | undefined) => {
  const path = formatPath(walk.path);
  const ast = owner === undefined ? undefined : SchemaAST.toEncoded(owner);
  const fields = ast !== undefined && SchemaAST.isObjects(ast) ? fieldList(ast) : undefined;
  const expected = fields === undefined ? "no such field" : `one of the fields ${fields}`;

  return issueAt(
    walk,
    "is not a field here",
    expected,
    `Remove ${path}${fields === undefined ? "" : `; the fields here are ${fields}`}.`
  );
};

const missingField = (walk: Walk) => {
  const path = formatPath(walk.path);
  const expected = walk.declared === undefined ? "a value" : describe(walk.declared);

  return issueAt(walk, "is missing", expected, `Add ${path}: ${expected}.`);
};

const noMember = (walk: Walk, ast: SchemaAST.Union): InputIssue => {
  const tagged = discriminant(ast.types);
  const tag = tagged === undefined ? undefined : at(walk.value, tagged.key);

  if (tagged !== undefined && Predicate.isObject(walk.value)) {
    const keyed = { ...walk, path: [...walk.path, tagged.key], value: tag };
    const expected = `one of ${tagged.values.map(literalText).join(", ")}`;

    return issueAt(
      keyed,
      `got ${redactedKind(tag, keyed.path)}`,
      expected,
      `Set ${formatPath(keyed.path)} to ${expected}.`
    );
  }

  const types = ast.types.map(SchemaAST.toEncoded);

  if (types.length > 0 && types.every(SchemaAST.isLiteral)) {
    const expected = describe(ast);

    return issueAt(
      walk,
      `got ${redactedKind(walk.value, walk.path)}`,
      expected,
      `Send ${formatPath(walk.path)} as ${expected}.`
    );
  }

  return wrongType(walk, ast);
};

const filterIssue = (walk: Walk, issue: SchemaIssue.Filter) => {
  const filter = issue.filter.annotations?.expected;

  const expected =
    walk.declared === undefined
      ? Predicate.isString(filter)
        ? filter
        : "a value that passes the field's check"
      : describe(walk.declared);

  return issueAt(
    walk,
    `got ${redactedKind(walk.value, walk.path)}`,
    expected,
    `Send ${formatPath(walk.path)} as ${expected}.`
  );
};

/** Never Effect's own formatter here: it can quote the input. */
const otherText = (issue: SchemaIssue.Issue) =>
  Match.value(issue).pipe(
    Match.tag("Forbidden", () => "is not allowed here"),
    Match.tag("OneOf", () => "matches more than one accepted form"),
    Match.orElse(() => "is not a valid value")
  );

const otherIssue = (walk: Walk, issue: SchemaIssue.Issue) => {
  const text = otherText(issue);
  const expected = walk.declared === undefined ? "a valid value" : describe(walk.declared);

  return issueAt(walk, text, expected, `Send ${formatPath(walk.path)} as ${expected}.`);
};

/** Of a union's failed members, the one the input came closest to: the fewest issues. */
const closest = (anyOf: SchemaIssue.AnyOf, walk: Walk, owner: SchemaAST.AST | undefined) =>
  anyOf.issues
    .map((member) => collect(member, walk, owner))
    .reduce((best, next) => (next.length < best.length ? next : best));

const collect = (
  issue: SchemaIssue.Issue,
  walk: Walk,
  owner: SchemaAST.AST | undefined
): ReadonlyArray<InputIssue> =>
  Match.value(issue).pipe(
    Match.tag("Pointer", (pointer) =>
      collect(
        pointer.issue,
        {
          path: [...walk.path, ...pointer.path],
          value: pointer.path.reduce<Value>(at, walk.value),
          declared:
            owner === undefined || pointer.path.length !== 1
              ? undefined
              : declaredAt(owner, pointer.path[0] ?? ""),
        },
        owner
      )
    ),
    Match.tag("Composite", (composite) =>
      composite.issues.flatMap((child) => collect(child, walk, composite.ast))
    ),
    Match.tag("AnyOf", (anyOf) =>
      anyOf.issues.length === 0 ? [noMember(walk, anyOf.ast)] : closest(anyOf, walk, owner)
    ),
    Match.tag("Encoding", (encoding) => collect(encoding.issue, walk, owner)),
    Match.tag("MissingKey", () => [missingField(walk)]),
    Match.tag("UnexpectedKey", () => [unknownField(walk, owner)]),
    Match.tag("InvalidType", (invalid) => [wrongType(walk, invalid.ast)]),
    Match.tag("Filter", (filter) => [filterIssue(walk, filter)]),
    Match.orElse((other) => [otherIssue(walk, other)])
  );

/** Every offending path in a schema refusal of `input`, with the shape each expects. */
export const inputIssues = (
  issue: SchemaIssue.Issue,
  input: Schema.Json
): ReadonlyArray<InputIssue> =>
  collect(issue, { path: [], value: input, declared: undefined }, undefined);

const issueOf = (error: Schema.SchemaError | SchemaIssue.Issue) =>
  SchemaIssue.isIssue(error) ? error : error.issue;

/**
 * The `message` and `fix` of an `E-INPUT` refusal for `tool`: each offending path, what it got
 * and the shape it expects, so a fresh model retries once. Shared by every Polaris MCP tool.
 */
export const describeInputError = (
  tool: string,
  error: Schema.SchemaError | SchemaIssue.Issue,
  input: Schema.Json
): InputRefusal => {
  const issues = inputIssues(issueOf(error), input);
  const shown = issues.slice(0, MAX_ISSUES);
  const more = issues.length - shown.length;
  const lines = shown.map((issue) => `${issue.path} ${issue.problem}; expected ${issue.expected}`);

  return {
    message: `Invalid input for ${tool}: ${lines.join(". ")}${more > 0 ? `. And ${more} more.` : "."}`,
    fix: `${shown.map((issue) => issue.fix).join(" ")} The tool's input schema lists every field.`,
    issues,
  };
};

/** Decode options every tool's input decode uses: unknown fields refused, all issues reported. */
export const inputDecodeOptions = { onExcessProperty: "error", errors: "all" } as const;

/** Decodes a tool's input, or the `E-INPUT` refusal's message and fix for it. */
export const decodeToolInput = <S extends Schema.Decoder<unknown>>(
  tool: string,
  schema: S,
  input: Schema.Json
): Result.Result<S["Type"], InputRefusal> =>
  Result.mapError(Schema.decodeUnknownResult(schema)(input, inputDecodeOptions), (error) =>
    describeInputError(tool, error, input)
  );
