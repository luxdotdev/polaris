/** Check whether a Sweep can establish attribution to the review base (ADR 0129). */
import { VulnerabilityLocation, type Vulnerability } from "@polaris/protocol";
import { Effect, Option } from "effect";
import { read as readCheckoutFile } from "../data/read.ts";
import { git, gitTextEffect } from "../git/git.ts";
import type { AcceptedChange } from "./baseline.ts";
import { editedSource, linesOf } from "./labelDiff.ts";
import { independentFiles } from "./labelDependencies.ts";
import { jsonTarget, referencedModules, sourcePath } from "./labelReach.ts";
import { codePath, indexModes, type Modes, regularMode, treeModes } from "./labelSnapshot.ts";

type Locations = Vulnerability["locations"];

const LIMITS = { timeoutMs: 3_000, maxOutputBytes: 8 * 1024 * 1024 };

const REACH_FILE_LIMIT = 256 * 1024;

const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i;

const DIFF = ["diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--no-color"];

const readGit = (
  cwd: string,
  args: ReadonlyArray<string>,
  maxOutputBytes = LIMITS.maxOutputBytes
) =>
  gitTextEffect(cwd, ["--no-replace-objects", ...args], { ...LIMITS, maxOutputBytes }).pipe(
    Effect.orElseSucceed(() => null)
  );

const readEdit = (cwd: string, base: string, path: string) =>
  readGit(
    cwd,
    [...DIFF, "--unified=1000000", base, "--", `:(top,literal)${path}`],
    REACH_FILE_LIMIT
  ).pipe(Effect.map((patch) => (patch === null ? undefined : editedSource(patch))));

const readWorking = (cwd: string, path: string) =>
  Effect.promise(async () => {
    const text = await readCheckoutFile(cwd, path, REACH_FILE_LIMIT);

    return text === "" || text.includes("\0") ? undefined : text;
  });

const changedPaths = (names: string) => new Set(names.split("\0").filter(codePath));

const names = [...DIFF, "--name-only", "-z"];

type CommitChanges = { readonly head: string; readonly paths: ReadonlySet<string> };

const reviewedChanges = Effect.fnUntraced(function* (
  cwd: string,
  base: string,
  accepted: string,
  head: string
) {
  const [kind, based, integrated, changes] = yield* Effect.all(
    [
      readGit(cwd, ["cat-file", "-t", accepted], 128),
      readGit(cwd, ["merge-base", "--is-ancestor", base, accepted]),
      readGit(cwd, ["merge-base", "--is-ancestor", accepted, head]),
      readGit(cwd, [...names, base, accepted, "--"]),
    ],
    { concurrency: 2 }
  );

  if (kind !== "commit" || based === null || integrated === null || changes === null)
    return undefined;

  return { head: accepted, paths: changedPaths(changes) } satisfies CommitChanges;
});

const pinnedSnapshots = Effect.fnUntraced(function* (
  cwd: string,
  base: string,
  head: string,
  pinned: ReadonlyArray<AcceptedChange>
) {
  const snapshots: Array<CommitChanges> = [];

  for (const pin of pinned) {
    if (pin.base === base && pin.head === head) continue;
    const review = yield* reviewedChanges(cwd, pin.base, pin.head, head);

    if (review === undefined) return undefined;
    snapshots.push(review);
  }

  return snapshots;
});

const checkoutDiff = Effect.fnUntraced(function* (
  cwd: string,
  base: string,
  pinned: ReadonlyArray<AcceptedChange>
) {
  const head = (yield* readGit(cwd, ["rev-parse", "--verify", "HEAD^{commit}"], 128))?.trim();

  if (head === undefined || !COMMIT.test(head)) return undefined;
  const snapshots = yield* pinnedSnapshots(cwd, base, head, pinned);

  if (snapshots === undefined) return undefined;

  const [history, tree, index, committedNames, stagedNames, localNames, workingNames, untracked] =
    yield* Effect.all(
      [
        readGit(cwd, ["merge-base", "--is-ancestor", base, head]),
        readGit(cwd, ["ls-tree", "-rz", base]),
        readGit(cwd, ["ls-files", "-v", "--stage", "-z"]),
        readGit(cwd, [...names, base, head, "--"]),
        readGit(cwd, [...names, "--cached", head, "--"]),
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
    stagedNames === null ||
    localNames === null ||
    workingNames === null ||
    untracked === null
  )
    return undefined;

  const { modes: indexed, visible, flagged } = indexModes(index);
  const committed = changedPaths(committedNames);
  const staged = changedPaths(stagedNames);
  const local = changedPaths(localNames);
  const working = changedPaths(workingNames);

  snapshots.push({ head, paths: committed });

  const changed = new Set([
    ...snapshots.flatMap(({ paths }) => [...paths]),
    ...staged,
    ...local,
    ...flagged,
  ]);

  // An unflagged working version that equals base contributes no additional reach.
  const checkout = new Set([...flagged, ...[...local].filter((path) => working.has(path))]);

  return {
    tracked: treeModes(tree),
    visible,
    changed,
    snapshots,
    staged,
    checkout,
    flagged,
    indexed,
    untracked: untracked !== "",
  };
});

const readBlob = (cwd: string, head: string, path: string, maxOutputBytes: number) =>
  git(cwd, ["--no-replace-objects", "cat-file", "blob", `${head}:${path}`], {
    ...LIMITS,
    maxOutputBytes,
  }).pipe(
    Effect.map(({ stdout }) => new TextDecoder().decode(stdout)),
    Effect.orElseSucceed(() => undefined)
  );

const checkoutLines = (cwd: string, base: string, path: string) =>
  readBlob(cwd, base, path, LIMITS.maxOutputBytes).pipe(
    Effect.map((text) => (text === undefined ? undefined : linesOf(text)))
  );

const COMPLETE: ReadonlySet<string> = new Set();

const REACH_CALLERS = 48;

const REACH_FILES = 96;

type CheckoutDiff = NonNullable<Effect.Success<ReturnType<typeof checkoutDiff>>>;

type ReadSource = (path: string) => Effect.Effect<string | undefined>;

type Scan = {
  readonly api: Awaited<ReturnType<typeof import("../rules/patterns/native.ts").loadAstGrep>>;
  readonly reached: Set<string>;
  filesLeft: number;
  charsLeft: number;
};

const scanReach = Effect.fnUntraced(function* (
  scan: Scan,
  roots: ReadonlySet<string>,
  modes: Modes,
  read: ReadSource
) {
  const pending = new Set(roots);

  for (const path of pending) {
    if (!sourcePath(path) && !jsonTarget(path)) return false;

    if (scan.filesLeft === 0 || !regularMode(modes.get(path))) return false;
    scan.filesLeft -= 1;
    const text = yield* read(path);

    if (text === undefined || text.includes("\0") || text.length > scan.charsLeft) return false;
    scan.charsLeft -= text.length;

    if (jsonTarget(path)) continue;
    const targets = yield* Effect.try(() => referencedModules(scan.api, path, text, modes));

    if (targets === undefined) return false;

    for (const target of targets) {
      scan.reached.add(target);
      pending.add(target);
    }
  }

  return true;
});

/** Unbounded reach cannot verify any Code location. */
const changedReach = Effect.fnUntraced(function* (cwd: string, base: string, diff: CheckoutDiff) {
  if (diff.untracked || diff.changed.size > REACH_CALLERS) return undefined;

  if (diff.changed.size === 0) return COMPLETE;

  if ([...diff.changed].some((path) => !sourcePath(path))) return undefined;

  const api = yield* Effect.tryPromise(async () =>
    (await import("../rules/patterns/native.ts")).loadAstGrep()
  );

  const scan: Scan = {
    api,
    reached: new Set(),
    filesLeft: REACH_FILES,
    charsLeft: 8 * REACH_FILE_LIMIT,
  };

  for (const { head, paths } of diff.snapshots) {
    if (paths.size === 0) continue;
    const tree = yield* readGit(cwd, ["ls-tree", "-rz", head]);

    if (tree === null) return undefined;

    const complete = yield* scanReach(scan, paths, treeModes(tree), (path) =>
      readBlob(cwd, head, path, REACH_FILE_LIMIT)
    );

    if (!complete) return undefined;
  }

  const staged = yield* scanReach(scan, diff.staged, diff.indexed, (path) =>
    readBlob(cwd, "", path, REACH_FILE_LIMIT)
  );

  if (!staged) return undefined;

  const working = yield* scanReach(scan, diff.checkout, diff.indexed, (path) =>
    diff.checkout.has(path) && !diff.flagged.has(path)
      ? readEdit(cwd, base, path)
      : readWorking(cwd, path)
  );

  return working ? scan.reached : undefined;
});

/** The files a complete scan ties to no change, whether a change uses them or they use it. */
const unaffected = Effect.fnUntraced(function* (
  cwd: string,
  base: string,
  diff: CheckoutDiff,
  candidates: ReadonlyArray<string>
) {
  const reached = yield* changedReach(cwd, base, diff);

  if (reached === undefined) return undefined;
  const unreached = candidates.filter((path) => !reached.has(path));

  if (diff.changed.size === 0 || unreached.length === 0) return unreached;

  const api = yield* Effect.tryPromise(async () =>
    (await import("../rules/patterns/native.ts")).loadAstGrep()
  );

  // A path only a pinned commit had is still a module its importers used there.
  const modes = new Map([...diff.changed].map((path) => [path, "100644"]));

  for (const known of [diff.indexed, diff.tracked])
    for (const [path, mode] of known) modes.set(path, mode);

  return yield* independentFiles(unreached, {
    api,
    modes,
    changed: diff.changed,
    // Only unchanged, unflagged files are read, so the checkout's copy is the base's.
    read: (path) => readWorking(cwd, path),
    files: REACH_FILES,
    chars: 8 * REACH_FILE_LIMIT,
  });
});

/** Unverified baselines, locations and evidence of changed reach cannot earn the label. */
export const unchangedCode = Effect.fnUntraced(function* (
  cwd: string,
  base: string | undefined,
  locations: Locations,
  pinned: ReadonlyArray<AcceptedChange> = []
) {
  if (base === undefined || !COMMIT.test(base)) return undefined;

  if (pinned.some(({ base, head }) => !COMMIT.test(base) || !COMMIT.test(head))) return undefined;

  const paths = new Set(
    locations
      .filter(VulnerabilityLocation.guards.Code)
      .map(({ path }) => path)
      .filter(codePath)
  );

  if (paths.size === 0) return undefined;
  const diff = yield* checkoutDiff(cwd, base, pinned);

  if (diff === undefined) return undefined;

  const candidates = [...paths].filter(
    (path) =>
      regularMode(diff.tracked.get(path)) && diff.visible.has(path) && !diff.changed.has(path)
  );

  const verified = yield* unaffected(cwd, base, diff, candidates).pipe(
    Effect.timeoutOption("2 seconds"),
    Effect.map(Option.getOrUndefined),
    Effect.orElseSucceed(() => undefined)
  );

  if (verified === undefined) return () => false;

  const files = new Map(
    yield* Effect.forEach(
      verified,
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
