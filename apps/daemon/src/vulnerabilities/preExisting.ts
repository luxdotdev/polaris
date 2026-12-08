/** Check whether a Sweep can establish attribution to the review base (ADR 0129). */
import { isAbsolute } from "node:path";
import { VulnerabilityLocation, type Vulnerability } from "@polaris/protocol";
import { Effect, Option } from "effect";
import { git, gitTextEffect } from "../git/git.ts";
import { fileEdit, linesOf, overlaps, type Span } from "./labelDiff.ts";
import { changedImports, reachedSpans, sourcePath } from "./labelReach.ts";

type Locations = Vulnerability["locations"];

const LIMITS = { timeoutMs: 3_000, maxOutputBytes: 8 * 1024 * 1024 };

const REACH_FILE_LIMIT = 256 * 1024;

const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i;

const BLOB = /^100(?:644|755) blob [0-9a-f]+\t/;

const DIFF = ["diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--no-color"];

const codePath = (path: string) =>
  !isAbsolute(path) &&
  !path.includes("\\") &&
  !path.includes("\0") &&
  path.split("/").every((part) => part !== "" && part !== "." && part !== "..");

const readGit = (
  cwd: string,
  args: ReadonlyArray<string>,
  maxOutputBytes = LIMITS.maxOutputBytes
) =>
  gitTextEffect(cwd, ["--no-replace-objects", ...args], { ...LIMITS, maxOutputBytes }).pipe(
    Effect.orElseSucceed(() => null)
  );

const readEdit = (cwd: string, base: string, path: string, maxOutputBytes?: number) =>
  readGit(
    cwd,
    [...DIFF, "--unified=1000000", base, "--", `:(top,literal)${path}`],
    maxOutputBytes
  ).pipe(Effect.map((patch) => (patch === null ? undefined : fileEdit(patch))));

const checkoutDiff = Effect.fnUntraced(function* (cwd: string, base: string) {
  const [history, tree, index, diff, untracked] = yield* Effect.all(
    [
      readGit(cwd, ["merge-base", "--is-ancestor", base, "HEAD"]),
      readGit(cwd, ["ls-tree", "-rz", base]),
      readGit(cwd, ["ls-files", "-v", "-z"]),
      readGit(cwd, [...DIFF, "--name-only", "-z", base, "--"]),
      readGit(cwd, ["ls-files", "--others", "--exclude-standard", "-z"]),
    ],
    { concurrency: 2 }
  );

  if (history === null || tree === null || index === null || diff === null || untracked === null)
    return undefined;

  const tracked = new Set(
    tree
      .split("\0")
      .filter((row) => BLOB.test(row))
      .map((row) => row.replace(BLOB, ""))
  );

  // Lowercase and skip-worktree entries can hide edits in that file, not in other findings.
  const indexRows = index.split("\0").filter(Boolean);

  const visible = new Set(
    indexRows.filter((row) => row.startsWith("H ")).map((row) => row.slice(2))
  );

  const changed = new Set(diff.split("\0").filter(codePath));

  const indexed = new Set(indexRows.map((row) => row.slice(2)));

  return {
    tracked,
    visible,
    changed,
    indexed,
    untrackedSource: untracked.split("\0").some(sourcePath),
  };
});

type Source = {
  readonly text: string;
  readonly lines: number;
  readonly changed: ReadonlyArray<Span>;
};

const checkoutSource = Effect.fnUntraced(function* (
  cwd: string,
  base: string,
  path: string,
  changed: boolean
): Effect.fn.Return<Source | undefined> {
  if (changed) return yield* readEdit(cwd, base, path);

  const text = yield* git(
    cwd,
    ["--no-replace-objects", "cat-file", "blob", `${base}:${path}`],
    LIMITS
  ).pipe(
    Effect.map(({ stdout }) => new TextDecoder().decode(stdout)),
    Effect.orElseSucceed(() => null)
  );

  return text === null ? undefined : { text, lines: linesOf(text), changed: [] };
});

type Reach = {
  readonly complete: boolean;
  readonly byPath: ReadonlyMap<string, ReadonlyArray<Span> | null>;
};

const COMPLETE: Reach = { complete: true, byPath: new Map() };

const UNCERTAIN: Reach = { complete: false, byPath: new Map() };

const REACH_CALLERS = 48;

type Ast = Awaited<ReturnType<typeof import("../rules/patterns/native.ts").loadAstGrep>>;

type Edit = { readonly path: string; readonly edit: Source | undefined };

const references = (api: Ast, edits: ReadonlyArray<Edit>, paths: ReadonlySet<string>) => {
  const refs = new Map<string, Set<string | null>>();

  for (const { path, edit } of edits) {
    const imports =
      edit === undefined || edit.text.length > REACH_FILE_LIMIT
        ? undefined
        : changedImports(api, path, edit.text, edit.changed, paths);

    if (imports === undefined) return undefined;

    for (const ref of imports) {
      const names = refs.get(ref.path) ?? new Set();

      names.add(ref.name);
      refs.set(ref.path, names);
    }
  }

  return refs;
};

const targetReach = (
  api: Ast,
  path: string,
  target: Source,
  names: ReadonlySet<string | null>,
  paths: ReadonlySet<string>
) =>
  names.has(null) || target.text.length > REACH_FILE_LIMIT
    ? null
    : (reachedSpans(
        api,
        path,
        target.text,
        new Set([...names].filter((name) => name !== null)),
        paths
      ) ?? null);

const readReach = (
  api: Ast,
  edits: ReadonlyArray<Edit>,
  paths: ReadonlySet<string>,
  targets: ReadonlyMap<string, Source>
): Reach => {
  if (edits.reduce((size, { edit }) => size + (edit?.text.length ?? 0), 0) > 8 * REACH_FILE_LIMIT)
    return UNCERTAIN;

  const refs = references(api, edits, paths);

  if (refs === undefined) return UNCERTAIN;

  const byPath = new Map(
    [...refs].flatMap(([path, names]) => {
      const target = targets.get(path);

      return target === undefined
        ? []
        : [[path, targetReach(api, path, target, names, paths)] as const];
    })
  );

  return { complete: true, byPath };
};

/** Unknown callers withhold attribution for JS/TS locations, not unrelated location kinds. */
const changedReach = Effect.fnUntraced(function* (
  cwd: string,
  base: string,
  diff: NonNullable<Effect.Success<ReturnType<typeof checkoutDiff>>>,
  targets: ReadonlyMap<string, Source>
) {
  if (![...targets.keys()].some(sourcePath)) return COMPLETE;
  const callers = [...diff.changed].filter(sourcePath);

  if (diff.untrackedSource || callers.length > REACH_CALLERS) return UNCERTAIN;

  if (callers.length === 0) return COMPLETE;

  const api = yield* Effect.tryPromise(async () =>
    (await import("../rules/patterns/native.ts")).loadAstGrep()
  );

  const edits = yield* Effect.forEach(
    callers,
    (path) =>
      Effect.map(
        targets.has(path)
          ? Effect.succeed(targets.get(path))
          : readEdit(cwd, base, path, REACH_FILE_LIMIT),
        (edit) => ({ path, edit })
      ),
    { concurrency: 4 }
  );

  return yield* Effect.try(() => readReach(api, edits, diff.indexed, targets));
});

/** Unverified baselines, locations and evidence of changed reach cannot earn the label. */
export const unchangedCode = Effect.fnUntraced(function* (
  cwd: string,
  base: string | undefined,
  locations: Locations
) {
  if (base === undefined || !COMMIT.test(base)) return undefined;

  const paths = new Set(
    locations
      .filter(VulnerabilityLocation.guards.Code)
      .map(({ path }) => path)
      .filter(codePath)
  );

  if (paths.size === 0) return undefined;
  const diff = yield* checkoutDiff(cwd, base);

  if (diff === undefined) return undefined;
  const sources = new Map<string, Source>();

  const files = yield* Effect.forEach(
    [...paths].filter((path) => diff.tracked.has(path) && diff.visible.has(path)),
    (path) =>
      Effect.map(checkoutSource(cwd, base, path, diff.changed.has(path)), (source) => ({
        path,
        source,
      })),
    { concurrency: 4 }
  );

  for (const { path, source } of files) if (source !== undefined) sources.set(path, source);

  const reach = yield* changedReach(cwd, base, diff, sources).pipe(
    Effect.timeoutOption("2 seconds"),
    Effect.map(Option.getOrElse(() => UNCERTAIN)),
    Effect.orElseSucceed(() => UNCERTAIN)
  );

  return (locations: Locations) =>
    locations.length > 0 &&
    locations.every((loc) => {
      if (!VulnerabilityLocation.guards.Code(loc)) return false;
      const source = sources.get(loc.path);

      if (source === undefined || (sourcePath(loc.path) && !reach.complete)) return false;
      const incoming = reach.byPath.get(loc.path);

      if (incoming === null) return false;
      const edits = [...source.changed, ...(incoming ?? [])];

      const { lines } = loc;

      return lines === null
        ? edits.length === 0
        : lines.start >= 1 &&
            lines.end >= lines.start &&
            lines.end <= source.lines &&
            !edits.some((edit) => overlaps(edit, lines));
    });
});
