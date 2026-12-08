/** Check whether a Sweep can establish attribution to the review base (ADR 0129). */
import { VulnerabilityLocation, type Vulnerability } from "@polaris/protocol";
import { Effect, Option } from "effect";
import { read as readCheckoutFile } from "../data/read.ts";
import { git, gitTextEffect } from "../git/git.ts";
import type { AcceptedChange } from "./baseline.ts";
import { editedSource, linesOf } from "./labelDiff.ts";
import { referencedModules, sourcePath } from "./labelReach.ts";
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

const readFlagged = (cwd: string, path: string) =>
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

  const [history, tree, index, committedNames, localNames, workingNames, untracked] =
    yield* Effect.all(
      [
        readGit(cwd, ["merge-base", "--is-ancestor", base, head]),
        readGit(cwd, ["ls-tree", "-rz", base]),
        readGit(cwd, ["ls-files", "-v", "--stage", "-z"]),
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

  const { modes: indexed, visible, flagged } = indexModes(index);
  const committed = changedPaths(committedNames);
  const local = changedPaths(localNames);
  const working = changedPaths(workingNames);

  snapshots.push({ head, paths: committed });
  const changed = new Set([...snapshots.flatMap(({ paths }) => [...paths]), ...local, ...flagged]);

  // An unflagged working version that equals base contributes no additional reach.
  const checkout = new Set([
    ...flagged,
    ...[...local].filter((path) => !committed.has(path) || working.has(path)),
  ]);

  return {
    tracked: treeModes(tree),
    visible,
    changed,
    snapshots,
    checkout,
    flagged,
    indexed,
    untrackedSource: untracked.split("\0").some(sourcePath),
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

type Caller = {
  readonly path: string;
  readonly text: string | undefined;
  readonly paths: Modes;
};

type CheckoutDiff = NonNullable<Effect.Success<ReturnType<typeof checkoutDiff>>>;

const readCallers = Effect.fnUntraced(function* (
  cwd: string,
  base: string,
  diff: CheckoutDiff,
  callers: ReadonlyArray<string>
) {
  const committed = yield* Effect.forEach(diff.snapshots, ({ head, paths }) => {
    const sources = callers.filter((path) => paths.has(path));

    if (sources.length === 0) return Effect.succeed([]);

    return readGit(cwd, ["ls-tree", "-rz", head]).pipe(
      Effect.flatMap((tree) => {
        const modes = treeModes(tree ?? "");

        return Effect.forEach(
          sources,
          (path) => {
            const source = regularMode(modes.get(path))
              ? readBlob(cwd, head, path, REACH_FILE_LIMIT)
              : Effect.succeed(undefined);

            return Effect.map(source, (text) => ({ path, text, paths: modes }));
          },
          { concurrency: 4 }
        );
      })
    );
  });

  const working = yield* Effect.forEach(
    callers.filter((path) => diff.checkout.has(path)),
    (path) => {
      const source = !regularMode(diff.indexed.get(path))
        ? Effect.succeed(undefined)
        : diff.flagged.has(path)
          ? readFlagged(cwd, path)
          : readEdit(cwd, base, path);

      return Effect.map(source, (text) => ({ path, text, paths: diff.indexed }));
    },
    { concurrency: 4 }
  );

  return [...committed.flat(), ...working];
});

const readReach = (
  api: Awaited<ReturnType<typeof import("../rules/patterns/native.ts").loadAstGrep>>,
  callers: ReadonlyArray<Caller>
): ReadonlySet<string> | undefined => {
  if (callers.reduce((size, { text }) => size + (text?.length ?? 0), 0) > 8 * REACH_FILE_LIMIT)
    return undefined;
  const modules = new Set<string>();

  for (const { path, text, paths } of callers) {
    if (text === undefined || text.includes("\0")) return undefined;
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

  const api = yield* Effect.tryPromise(async () =>
    (await import("../rules/patterns/native.ts")).loadAstGrep()
  );

  const edits = yield* readCallers(cwd, base, diff, callers);

  return yield* Effect.try(() => readReach(api, edits));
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
