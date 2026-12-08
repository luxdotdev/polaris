/** Check whether a Sweep can establish attribution to the review base (ADR 0129). */
import { isAbsolute } from "node:path";
import { VulnerabilityLocation, type Vulnerability } from "@polaris/protocol";
import { Effect, Option } from "effect";
import { read as readCheckoutFile } from "../data/read.ts";
import { git, gitTextEffect } from "../git/git.ts";
import { editedSource, linesOf } from "./labelDiff.ts";
import { referencedModules, sourcePath } from "./labelReach.ts";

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

const readEdit = (cwd: string, base: string, path: string, head?: string) =>
  readGit(
    cwd,
    [
      ...DIFF,
      "--unified=1000000",
      base,
      ...(head === undefined ? [] : [head]),
      "--",
      `:(top,literal)${path}`,
    ],
    REACH_FILE_LIMIT
  ).pipe(Effect.map((patch) => (patch === null ? undefined : editedSource(patch))));

const readFlagged = (cwd: string, path: string) =>
  Effect.promise(async () => {
    const text = await readCheckoutFile(cwd, path, REACH_FILE_LIMIT);

    return text === "" || text.includes("\0") ? undefined : text;
  });

const changedPaths = (names: string) => new Set(names.split("\0").filter(codePath));

const checkoutDiff = Effect.fnUntraced(function* (cwd: string, base: string) {
  const head = (yield* readGit(cwd, ["rev-parse", "--verify", "HEAD"], 128))?.trim();

  if (head === undefined || !COMMIT.test(head)) return undefined;
  const names = [...DIFF, "--name-only", "-z"];

  const [history, tree, index, committedNames, localNames, workingNames, untracked] =
    yield* Effect.all(
      [
        readGit(cwd, ["merge-base", "--is-ancestor", base, head]),
        readGit(cwd, ["ls-tree", "-rz", base]),
        readGit(cwd, ["ls-files", "-v", "-z"]),
        readGit(cwd, [...names, base, head, "--"]),
        readGit(cwd, [...names, head, "--"]),
        readGit(cwd, [...names, base, "--"]),
        readGit(cwd, ["ls-files", "--others", "--exclude-standard", "-z"]),
      ],
      { concurrency: 2 }
    );

  if (
    history === null ||
    tree === null ||
    index === null ||
    committedNames === null ||
    localNames === null ||
    workingNames === null ||
    untracked === null
  )
    return undefined;

  const tracked = new Set(
    tree
      .split("\0")
      .filter((row) => BLOB.test(row))
      .map((row) => row.replace(BLOB, ""))
  );

  // Git diff can omit assume-unchanged (lowercase tags) and skip-worktree (S).
  const indexRows = index.split("\0").filter(Boolean);

  const visible = new Set(
    indexRows.filter((row) => row.startsWith("H ")).map((row) => row.slice(2))
  );

  const flagged = new Set(
    indexRows
      .filter((row) => /^[a-zS] /.test(row))
      .map((row) => row.slice(2))
      .filter(codePath)
  );

  const committed = changedPaths(committedNames);
  const local = changedPaths(localNames);
  const working = changedPaths(workingNames);
  const changed = new Set([...committed, ...local, ...flagged]);

  // An unflagged working version that equals base contributes no additional reach.
  const checkout = new Set([
    ...flagged,
    ...[...local].filter((path) => !committed.has(path) || working.has(path)),
  ]);

  const indexed = new Set(indexRows.map((row) => row.slice(2)));

  return {
    head,
    tracked,
    visible,
    changed,
    committed,
    checkout,
    flagged,
    indexed,
    untrackedSource: untracked.split("\0").some(sourcePath),
  };
});

const checkoutLines = (cwd: string, base: string, path: string) =>
  git(cwd, ["--no-replace-objects", "cat-file", "blob", `${base}:${path}`], LIMITS).pipe(
    Effect.map(({ stdout }) => linesOf(new TextDecoder().decode(stdout))),
    Effect.orElseSucceed(() => undefined)
  );

const COMPLETE: ReadonlySet<string> = new Set();

const REACH_CALLERS = 48;

type Caller = {
  readonly path: string;
  readonly text: string | undefined;
  readonly paths: ReadonlySet<string>;
};

type CheckoutDiff = NonNullable<Effect.Success<ReturnType<typeof checkoutDiff>>>;

type Edition = { readonly path: string; readonly committed: boolean };

const editionsOf = (diff: CheckoutDiff, paths: ReadonlyArray<string>) => {
  const editions: Array<Edition> = [];

  for (const path of paths) {
    if (diff.committed.has(path)) editions.push({ path, committed: true });

    if (diff.checkout.has(path)) editions.push({ path, committed: false });
  }

  return editions;
};

const readReach = (
  api: Awaited<ReturnType<typeof import("../rules/patterns/native.ts").loadAstGrep>>,
  callers: ReadonlyArray<Caller>
): ReadonlySet<string> | undefined => {
  if (callers.reduce((size, { text }) => size + (text?.length ?? 0), 0) > 8 * REACH_FILE_LIMIT)
    return undefined;
  const modules = new Set<string>();

  for (const { path, text, paths } of callers) {
    if (text === undefined) return undefined;
    const refs = referencedModules(api, path, text, paths);

    if (refs === undefined) return undefined;

    for (const target of refs) modules.add(target);
  }

  return modules;
};

/** Unknown callers withhold attribution for JS/TS locations, not unrelated location kinds. */
const changedReach = Effect.fnUntraced(function* (
  cwd: string,
  base: string,
  diff: CheckoutDiff,
  candidates: ReadonlyArray<string>
) {
  if (!candidates.some(sourcePath)) return COMPLETE;
  const callers = [...diff.changed].filter(sourcePath);

  if (diff.untrackedSource || callers.length > REACH_CALLERS) return undefined;

  if (callers.length === 0) return COMPLETE;

  const editions = editionsOf(diff, callers);

  const headNames = editions.some(({ committed }) => committed)
    ? yield* readGit(cwd, ["ls-tree", "--name-only", "-rz", diff.head])
    : "";

  if (headNames === null) return undefined;
  const headPaths = changedPaths(headNames);

  const api = yield* Effect.tryPromise(async () =>
    (await import("../rules/patterns/native.ts")).loadAstGrep()
  );

  const edits = yield* Effect.forEach(
    editions,
    ({ path, committed }) => {
      const source =
        !committed && diff.flagged.has(path)
          ? readFlagged(cwd, path)
          : readEdit(cwd, base, path, committed ? diff.head : undefined);

      return Effect.map(source, (text) => ({
        path,
        text,
        paths: committed ? headPaths : diff.indexed,
      }));
    },
    { concurrency: 4 }
  );

  return yield* Effect.try(() => readReach(api, edits));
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

  const candidates = [...paths].filter(
    (path) => diff.tracked.has(path) && diff.visible.has(path) && !diff.changed.has(path)
  );

  const reach = yield* changedReach(cwd, base, diff, candidates).pipe(
    Effect.timeoutOption("2 seconds"),
    Effect.map(Option.getOrUndefined),
    Effect.orElseSucceed(() => undefined)
  );

  const files = new Map(
    yield* Effect.forEach(
      candidates.filter((path) => (reach === undefined ? !sourcePath(path) : !reach.has(path))),
      (path) => Effect.map(checkoutLines(cwd, base, path), (lines) => [path, lines] as const),
      { concurrency: 4 }
    )
  );

  return (locations: Locations) =>
    locations.length > 0 &&
    locations.every((loc) => {
      if (!VulnerabilityLocation.guards.Code(loc)) return false;
      const lineCount = files.get(loc.path);

      if (lineCount === undefined) return false;
      const { lines } = loc;

      return (
        lines === null || (lines.start >= 1 && lines.end >= lines.start && lines.end <= lineCount)
      );
    });
});
