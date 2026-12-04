/** Parsing a Service's source with ast-grep, and the small readers every extractor shares. */
import { posix } from "node:path";
import type { SgNode } from "@ast-grep/napi";
import type { SignIn } from "@polaris/protocol";
import type { AstGrep } from "../../rules/patterns/native.ts";

/** A source file: `path` is checkout-relative and POSIX. */
export interface SourceFile {
  readonly path: string;
  readonly text: string;
}

/** What a route's guards add up to, and where each was found. */
export interface Guard {
  readonly signIn: Exclude<SignIn, "public">;
  readonly label: string;
  readonly file: string;
  readonly line: number;
  /** Why an `unclear` guard is unclear, when it isn't a lenient guard letting anonymous through. */
  readonly note?: string;
}

/** A route as an extractor finds it, before probes. */
export interface FoundRoute {
  readonly method: string;
  readonly path: string;
  readonly guards: ReadonlyArray<Guard>;
  readonly file: string;
  readonly line: number;
  /** What the handler itself does with a session, when the extractor read its body. */
  readonly inline?: Guard;
}

export const SOURCE_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];

export const isSource = (path: string) => SOURCE_EXTENSIONS.includes(posix.extname(path));

export const parse = (napi: AstGrep, file: SourceFile): SgNode => {
  const ext = posix.extname(file.path);

  const lang =
    ext === ".ts" || ext === ".mts" || ext === ".cts" ? napi.Lang.TypeScript : napi.Lang.Tsx;

  return napi.parse(lang, file.text).root();
};

export const lineOf = (node: SgNode) => node.range().start.line + 1;

/** The named arguments of a call, in order. */
export const argsOf = (call: SgNode): ReadonlyArray<SgNode> =>
  call
    .field("arguments")
    ?.children()
    .filter((child) => child.isNamed() && child.kind() !== "comment") ?? [];

/** A string or substitution-free template literal's value. */
export const stringValue = (node: SgNode | null | undefined): string | undefined => {
  if (node === null || node === undefined) return undefined;

  if (node.kind() === "string") return node.text().slice(1, -1);

  if (node.kind() === "template_string" && !node.text().includes("${"))
    return node.text().slice(1, -1);

  return undefined;
};

/** `a.b(...)`: the receiver and the method name, or undefined for any other call. */
export const methodCall = (call: SgNode) => {
  const callee = call.field("function");

  if (callee?.kind() !== "member_expression") return undefined;
  const object = callee.field("object");
  const property = callee.field("property")?.text();

  return object === null || property === undefined ? undefined : { object, property };
};

/** Joins a mount prefix and a path into one path with single slashes and no trailing one. */
export const joinPath = (prefix: string, path: string) => {
  const joined = `/${[prefix, path].join("/")}`.replace(/\/+/g, "/");

  return joined.length > 1 ? joined.replace(/\/$/, "") : joined;
};

/** Whether a scope prefix such as `/admin` or `/admin/*` covers `path`. */
export const covers = (prefix: string, path: string) => {
  const scope = prefix.replace(/\/?\*+$/, "").replace(/\/$/, "");

  return scope === "" || path === scope || path.startsWith(`${scope}/`);
};

/** Resolves a relative import from `from` to a file in `files`, trying extensions and index files. */
export const resolveImport = (from: string, specifier: string, files: ReadonlySet<string>) => {
  if (!specifier.startsWith(".")) return undefined;
  const base = posix.normalize(posix.join(posix.dirname(from), specifier));
  const stem = base.replace(/\.(m|c)?js$/, "");

  const candidates = [
    base,
    ...SOURCE_EXTENSIONS.map((ext) => `${stem}${ext}`),
    ...SOURCE_EXTENSIONS.map((ext) => `${base}/index${ext}`),
  ];

  return candidates.find((candidate) => files.has(candidate));
};

/** An import clause's local names and what each imports: `default`, a named export, or `*`. */
const clauseNames = (clause: SgNode): ReadonlyArray<readonly [string, string]> => [
  ...clause.children().flatMap((child): ReadonlyArray<readonly [string, string]> => {
    if (child.kind() === "identifier") return [[child.text(), "default"]];

    const local =
      child.kind() === "namespace_import"
        ? child.find({ rule: { kind: "identifier" } })?.text()
        : undefined;

    return local === undefined ? [] : [[local, "*"]];
  }),
  ...clause.findAll({ rule: { kind: "import_specifier" } }).flatMap((named) => {
    const name = named.field("name")?.text();

    return name === undefined ? [] : [[named.field("alias")?.text() ?? name, name] as const];
  }),
];

/** Each import's local name and where it comes from: `default`, a named export, or `*`. */
export const importsOf = (root: SgNode) => {
  const imports = new Map<string, { readonly specifier: string; readonly name: string }>();

  for (const statement of root.findAll({ rule: { kind: "import_statement" } })) {
    const specifier = stringValue(statement.field("source"));
    const clause = statement.find({ rule: { kind: "import_clause" } });

    if (specifier === undefined || clause === null) continue;

    for (const [local, name] of clauseNames(clause)) imports.set(local, { specifier, name });
  }

  return imports;
};

/** Each export name and the local binding it exports (`default` included). */
export const exportsOf = (root: SgNode) => {
  const exports = new Map<string, string>();

  for (const statement of root.findAll({ rule: { kind: "export_statement" } })) {
    const value = statement.field("value");

    if (value?.kind() === "identifier") exports.set("default", value.text());

    const declaration = statement.field("declaration");

    for (const declarator of declaration?.findAll({ rule: { kind: "variable_declarator" } }) ??
      []) {
      const name = declarator.field("name")?.text();

      if (name !== undefined) exports.set(name, name);
    }

    for (const named of statement.findAll({ rule: { kind: "export_specifier" } })) {
      const name = named.field("name")?.text();

      if (name !== undefined) exports.set(named.field("alias")?.text() ?? name, name);
    }
  }

  return exports;
};

/** The line where a local function or variable named `name` is declared, if this file has one. */
export const declarationLine = (root: SgNode, name: string): number | undefined => {
  const exact = `^${name.replace(/\$/g, "\\$")}$`;

  const declared = root.find({
    rule: {
      any: [
        { kind: "function_declaration", has: { field: "name", regex: exact } },
        { kind: "variable_declarator", has: { field: "name", regex: exact } },
      ],
    },
  });

  return declared === null ? undefined : lineOf(declared);
};
