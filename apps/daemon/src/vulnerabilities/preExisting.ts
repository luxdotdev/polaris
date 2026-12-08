/** Check whether a Sweep can establish attribution to the review base (ADR 0129). */
import { isAbsolute } from "node:path";
import { VulnerabilityLocation, type Vulnerability } from "@polaris/protocol";
import { Effect, Option } from "effect";
import { git, gitTextEffect } from "../git/git.ts";
import { fileEdit, linesOf, overlaps, type Span } from "./labelDiff.ts";
import { changedImports, reachedSpans, sourcePath } from "./labelReach.ts";

type Locations = Vulnerability["locations"];

const LIMITS = { timeoutMs: 3_000, maxOutputBytes: 8 * 1024 * 1024 };

const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i;

const BLOB = /^100(?:644|755) blob [0-9a-f]+\t/;

const DIFF = ["diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--no-color"];

const codePath = (path: string) =>
  !isAbsolute(path) &&
  !path.includes("\\") &&
  !path.includes("\0") &&
  path.split("/").every((part) => part !== "" && part !== "." && part !== "..");

const readGit = (cwd: string, args: ReadonlyArray<string>) =>
  gitTextEffect(cwd, ["--no-replace-objects", ...args], LIMITS).pipe(
    Effect.orElseSucceed(() => null)
  );

const readEdit = (cwd: string, base: string, path: string) =>
  readGit(cwd, [...DIFF, "--unified=1000000", base, "--", `:(top,literal)${path}`]).pipe(
    Effect.map((patch) => (patch === null ? undefined : fileEdit(patch)))
  );

const checkoutDiff = Effect.fnUntraced(function* (cwd: string, base: string) {
  const [history, tree, index, diff] = yield* Effect.all(
    [
      readGit(cwd, ["merge-base", "--is-ancestor", base, "HEAD"]),
      readGit(cwd, ["ls-tree", "-rz", base]),
      readGit(cwd, ["ls-files", "-v", "-z"]),
      readGit(cwd, [...DIFF, "--name-only", "-z", base, "--"]),
    ],
    { concurrency: 2 }
  );

  if (history === null || tree === null || index === null || diff === null) return undefined;

  const tracked = new Set(
    tree
      .split("\0")
      .filter((row) => BLOB.test(row))
      .map((row) => row.replace(BLOB, ""))
  );

  // Lowercase and skip-worktree entries can hide edits in that file, not in other findings.
  const visible = new Set(
    index
      .split("\0")
      .filter((row) => row.startsWith("H "))
      .map((row) => row.slice(2))
  );

  const changed = new Set(diff.split("\0").filter(codePath));

  return { tracked, visible, changed };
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

/** Positive reach evidence does not make unrelated locations in the checkout uncertain. */
const changedReach = Effect.fnUntraced(function* (
  cwd: string,
  base: string,
  changed: ReadonlySet<string>,
  visible: ReadonlySet<string>,
  targets: ReadonlyMap<string, Source>
) {
  const callers = [...changed].filter((path) => sourcePath(path) && visible.has(path));

  if (callers.length === 0 || ![...targets.keys()].some(sourcePath))
    return new Map<string, ReadonlyArray<Span>>();

  const api = yield* Effect.tryPromise(async () =>
    (await import("../rules/patterns/native.ts")).loadAstGrep()
  );

  const edits = yield* Effect.forEach(
    callers.slice(0, 48),
    (path) =>
      Effect.map(
        targets.has(path) ? Effect.succeed(targets.get(path)) : readEdit(cwd, base, path),
        (edit) => ({ path, edit })
      ),
    { concurrency: 4 }
  );

  const reached = new Map<string, Set<string>>();

  for (const { path, edit } of edits) {
    if (edit === undefined) continue;

    for (const ref of changedImports(api, path, edit.text, edit.changed, visible)) {
      if (!targets.has(ref.path)) continue;
      const names = reached.get(ref.path) ?? new Set<string>();

      names.add(ref.name);
      reached.set(ref.path, names);
    }
  }

  return new Map(
    [...reached].flatMap(([path, names]) => {
      const target = targets.get(path);

      return target === undefined
        ? []
        : [[path, reachedSpans(api, path, target.text, names)] as const];
    })
  );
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

  const reach = yield* changedReach(cwd, base, diff.changed, diff.visible, sources).pipe(
    Effect.timeoutOption("1 second"),
    Effect.map(Option.getOrElse(() => new Map<string, ReadonlyArray<Span>>())),
    Effect.orElseSucceed(() => new Map<string, ReadonlyArray<Span>>())
  );

  return (locations: Locations) =>
    locations.length > 0 &&
    locations.every((loc) => {
      if (!VulnerabilityLocation.guards.Code(loc)) return false;
      const source = sources.get(loc.path);

      if (source === undefined) return false;
      const edits = [...source.changed, ...(reach.get(loc.path) ?? [])];

      const { lines } = loc;

      return lines === null
        ? edits.length === 0
        : lines.start >= 1 &&
            lines.end >= lines.start &&
            lines.end <= source.lines &&
            !edits.some((edit) => overlaps(edit, lines));
    });
});
