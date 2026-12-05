/**
 * An `E-INPUT` refusal that names the field at fault and the form it takes, read from the
 * tool's own JSON Schema, instead of a bare "Invalid input" (ENG-1161).
 */
import { Option, Predicate, Schema, SchemaIssue } from "effect";
import { jsonSchema, rejection } from "./shared.ts";

type Json = typeof Schema.Json.Type;

/** The parts of a JSON Schema node a refusal reads. */
interface Node {
  readonly type?: string | undefined;
  readonly const?: Json | undefined;
  readonly enum?: ReadonlyArray<Json> | undefined;
  readonly properties?: { readonly [key: string]: Node } | undefined;
  readonly required?: ReadonlyArray<string> | undefined;
  readonly anyOf?: ReadonlyArray<Node> | undefined;
  readonly oneOf?: ReadonlyArray<Node> | undefined;
  readonly items?: Node | undefined;
  readonly $ref?: string | undefined;
  readonly $defs?: { readonly [key: string]: Node } | undefined;
  readonly minimum?: number | undefined;
  readonly maximum?: number | undefined;
}

const NodeSchema: Schema.Codec<Node> = Schema.Struct({
  type: Schema.optional(Schema.String),
  const: Schema.optional(Schema.Json),
  enum: Schema.optional(Schema.Array(Schema.Json)),
  properties: Schema.optional(
    Schema.Record(
      Schema.String,
      Schema.suspend(() => NodeSchema)
    )
  ),
  required: Schema.optional(Schema.Array(Schema.String)),
  anyOf: Schema.optional(Schema.Array(Schema.suspend(() => NodeSchema))),
  oneOf: Schema.optional(Schema.Array(Schema.suspend(() => NodeSchema))),
  items: Schema.optional(Schema.suspend(() => NodeSchema)),
  $ref: Schema.optional(Schema.String),
  $defs: Schema.optional(
    Schema.Record(
      Schema.String,
      Schema.suspend(() => NodeSchema)
    )
  ),
  minimum: Schema.optional(Schema.Number),
  maximum: Schema.optional(Schema.Number),
});

const TaggedValue = Schema.Struct({ _tag: Schema.Json });

const JsonRecord = Schema.Record(Schema.String, Schema.Json);

const formatter = SchemaIssue.makeFormatterStandardSchemaV1({
  leafHook: SchemaIssue.defaultLeafHook,
});

const TEXT_CAP = 600;

const members = (node: Node) => node.anyOf ?? node.oneOf;

const literal = (node: Node): string | null => {
  if (node.const !== undefined) return JSON.stringify(node.const);

  return node.enum === undefined ? null : node.enum.map((v) => JSON.stringify(v)).join(" | ");
};

const bounds = (node: Node) =>
  node.minimum === undefined && node.maximum === undefined
    ? (node.type ?? "number")
    : `${node.type ?? "number"} from ${node.minimum ?? "-∞"} to ${node.maximum ?? "∞"}`;

/** A JSON Schema node in TypeScript-like words: `{ _tag: "ExistingWorktree", path: string }`. */
export const describeNode = (node: Node | undefined, depth = 0): string => {
  if (node === undefined) return "any";
  const fixed = literal(node);

  if (fixed !== null) return fixed;
  const options = members(node);

  if (options !== undefined)
    return options.map((option) => describeNode(option, depth)).join(" | ");

  if (node.type === "array") return `Array<${describeNode(node.items, depth + 1)}>`;

  if (node.type === "object" && node.properties !== undefined) {
    if (depth > 1) return "{ … }";
    const required = new Set(node.required ?? []);

    const fields = Object.entries(node.properties).map(
      ([key, value]) => `${key}${required.has(key) ? "" : "?"}: ${describeNode(value, depth + 1)}`
    );

    return `{ ${fields.join(", ")} }`;
  }

  if (node.type === "integer" || node.type === "number") return bounds(node);

  return node.type ?? "any";
};

const deref = (root: Node, node: Node | undefined) =>
  node?.$ref === undefined ? node : root.$defs?.[node.$ref.replace("#/$defs/", "")];

/** The union member whose `_tag` the value names; the node itself when there's none. */
const branch = (node: Node | undefined, value: Json | undefined) => {
  const tag = Schema.decodeUnknownOption(TaggedValue)(value).pipe(
    Option.map((tagged) => JSON.stringify(tagged._tag))
  );

  if (node === undefined || Option.isNone(tag)) return node;

  return (
    members(node)?.find((option) => describeNode(option.properties?._tag) === tag.value) ?? node
  );
};

const child = (value: Json | undefined, key: PropertyKey) =>
  Schema.decodeUnknownOption(JsonRecord)(value).pipe(
    Option.flatMap((record) => Option.fromUndefinedOr(record[String(key)])),
    Option.getOrUndefined
  );

/** The node at `path`, following object properties and the union member whose `_tag` matches. */
const nodeAt = (root: Node, path: ReadonlyArray<PropertyKey>, input: Json) => {
  let node: Node | undefined = root;
  let value: Json | undefined = input;

  for (const key of path) {
    node = branch(deref(root, node), value)?.properties?.[String(key)];
    value = child(value, key);
  }

  return branch(deref(root, node), value);
};

const capped = (text: string) => (text.length > TEXT_CAP ? `${text.slice(0, TEXT_CAP)}…` : text);

const pathText = (path: ReadonlyArray<PropertyKey>) => path.map(String).join(".") || "(input)";

/** The refusal for `error`: the first issue's field and problem, and the form that field takes. */
export const fieldRejection = (
  tool: string,
  schema: Schema.Constraint,
  input: Json,
  error: Schema.SchemaError
) => {
  const [issue] = formatter(error.issue).issues;

  const path = (issue?.path ?? []).map((segment): PropertyKey =>
    Predicate.isPropertyKey(segment) ? segment : segment.key
  );

  const field = pathText(path);
  const root = Schema.decodeUnknownSync(NodeSchema)(jsonSchema(schema));
  const message = issue?.message ?? "invalid";
  const form = (at: ReadonlyArray<PropertyKey>) => capped(describeNode(nodeAt(root, at, input)));

  if (message === "Missing key") {
    const parent = path.slice(0, -1);
    const within = parent.length > 0 ? `; ${pathText(parent)} takes ${form(parent)}` : "";

    return rejection(
      "E-INPUT",
      `${tool}: ${field} is missing`,
      `Give ${field} as ${form(path)}${within}.`
    );
  }

  if (message === "Expected no excess property") {
    const keys = Object.keys(nodeAt(root, path.slice(0, -1), input)?.properties ?? {});

    return rejection(
      "E-INPUT",
      `${tool}: ${field} isn't a field here`,
      `Remove ${field}. Fields: ${keys.join(", ")}.`
    );
  }

  // The fix's form already says what an "Expected …" message would.
  const detail = message.startsWith("Expected") ? "" : ` (${capped(message)})`;

  return rejection(
    "E-INPUT",
    `${tool}: ${field} is invalid${detail}`,
    `Give ${field} as ${form(path)}.`
  );
};
