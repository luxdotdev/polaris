/**
 * Shared settings for the model-based tests in this directory (ENG-209). The
 * properties they check are the ones specified in `packages/spec/polaris.qnt`.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { basename, relative, resolve, sep } from "node:path";
import { Predicate, Schema } from "effect";
import fc from "fast-check";

/**
 * Runs per property. CI uses the default; for a longer local run set e.g.
 * `POLARIS_PBT_RUNS=500 bun test src/verification`.
 */
export const pbtRuns = (fallback: number): number => {
  const raw = process.env.POLARIS_PBT_RUNS;
  const n = raw === undefined ? Number.NaN : Number.parseInt(raw, 10);

  return Number.isFinite(n) && n > 0 ? n : fallback;
};

/** A fixed seed, so a commit always runs the same cases; `POLARIS_PBT_SEED` overrides it. */
export const pbtSeed = () => {
  const n = Number.parseInt(process.env.POLARIS_PBT_SEED ?? "", 10);

  return { seed: Number.isFinite(n) ? n : 1740 };
};

/** A test timeout that grows with the number of runs. */
export const pbtTimeout = (runs: number, perRunMs: number): number =>
  Math.max(30_000, runs * perRunMs);

/** One committed find: run `path` of `seed`, whose generated input fingerprints as `case`. */
const Regression = Schema.Struct({
  seed: Schema.Int,
  path: Schema.String.check(Schema.isPattern(/^\d+$/)),
  case: Schema.String.check(Schema.isPattern(/^[0-9a-f]{12}$/)),
  issue: Schema.String.check(Schema.isPattern(/^ENG-\d+$/)),
});

type Regression = typeof Regression.Type;

const decodeRegressions = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.NonEmptyArray(Regression)),
  { onExcessProperty: "error" }
);

const REPO = resolve(import.meta.dir, "../../../..");

/** The regressions file beside a test: `a.model.slow.test.ts` has `a.model.slow.regressions.json`. */
export const regressionsFileOf = (testFile: string): string =>
  testFile.replace(/\.test\.ts$/, ".regressions.json");

const readRegressions = (file: string): ReadonlyArray<Regression> => {
  if (!existsSync(file)) return [];

  try {
    return decodeRegressions(readFileSync(file, "utf8"));
  } catch (cause) {
    throw new Error(
      `${file} is malformed. It is a JSON array of the entries a failing run prints, each with its issue: {"seed":1,"path":"12","case":"0123456789ab","issue":"ENG-123"}. ${String(cause)}`,
      { cause }
    );
  }
};

/** `fc.commands` prints only the commands that ran, so its input is described command by command. */
const describeInput = <A>(value: A): string => {
  if (Array.isArray(value)) return `[${value.map(describeInput).join(",")}]`;

  return Predicate.isObject(value) && Predicate.isIterable(value)
    ? `commands(${[...value].map(String).join(",")})`
    : fc.stringify(value);
};

const fingerprint = <A>(value: A): string =>
  createHash("sha256").update(describeInput(value)).digest("hex").slice(0, 12);

type Cases = ReadonlyMap<number, string>;

/** `params`, fingerprinting each input before it runs by its run number: `examples`, then draws. */
const recording = <Ts>(
  params: fc.Parameters<Ts>,
  onComplete: (details: fc.RunDetails<Ts>, cases: Cases) => void
): fc.Parameters<Ts> => {
  const examples = params.examples ?? [];
  const cases = new Map(examples.map((value, run) => [run, fingerprint(value)]));

  const plugin: fc.Plugin<Ts> = () => ({
    decorateGenerate: (generate) => (random, run) => {
      const value = generate(random, run);

      if (run !== undefined) cases.set(examples.length + run, fingerprint(value.value_));

      return value;
    },
    onAllRunsComplete: (details) => onComplete(details, cases),
  });

  return { ...params, plugins: [...(params.plugins ?? []), plugin] };
};

const checkReplay = <Ts>(
  file: string,
  entry: Regression,
  drawn: string | undefined,
  details: fc.RunDetails<Ts>
) => {
  const name = `${basename(file)}: ${entry.issue} (seed ${entry.seed}, path ${entry.path})`;

  if (drawn !== entry.case)
    throw new Error(
      `${name} is stale: the test's generators changed, so this seed and path now draw case ${drawn ?? "nothing"}, not ${entry.case}. Find the bug again with its fix undone and commit the entry that run prints, or delete this one if another test covers it.`
    );

  if (details.failed)
    throw new Error(`${name} fails.\n${fc.defaultReportMessage(details)}`, {
      cause: details.errorInstance,
    });
};

/** Runs exactly the entry's input: never skipped onto the next one, nor shrunk. */
const replaying = <Ts>(file: string, entry: Regression, params: fc.Parameters<Ts>) =>
  recording(
    {
      ...params,
      seed: entry.seed,
      path: entry.path,
      numRuns: 1,
      maxSkipsPerRun: 0,
      endOnFailure: true,
    },
    (details, cases) => checkReplay(file, entry, cases.get(Number(entry.path)), details)
  );

/** Prints the entry to commit, on a line `tooling/ci/ciRed.ts` puts in the issue it files. */
const exploring = <Ts>(file: string, params: fc.Parameters<Ts>) =>
  recording(params, (details, cases) => {
    // The unshrunk run: a shrunk `fc.commands` input can't be reached again from a seed and path.
    const path = details.counterexamplePath?.split(":")[0];

    if (path === undefined) return;
    const entry = { seed: details.seed, path, case: cases.get(Number(path)), issue: "ENG-" };
    const where = relative(REPO, file).split(sep).join("/");
    console.error(`Regression entry for ${where}: ${JSON.stringify(entry)}`);
  });

const assertInOrder = async <Ts>(
  property: fc.IRawProperty<Ts>,
  runs: ReadonlyArray<fc.Parameters<Ts>>
) => {
  for (const run of runs) await fc.assert(property, run);
};

/**
 * `fc.assert` for a model test (`testFile` is its `import.meta.path`): first replays the finds
 * committed in its regressions file, then explores, printing the entry to commit on a failure.
 */
export function pbtAssert<Ts>(
  testFile: string,
  property: fc.IAsyncProperty<Ts>,
  params: fc.Parameters<Ts>
): Promise<void>;
export function pbtAssert<Ts>(
  testFile: string,
  property: fc.IProperty<Ts>,
  params: fc.Parameters<Ts>
): void;
export function pbtAssert<Ts>(
  testFile: string,
  property: fc.IRawProperty<Ts>,
  params: fc.Parameters<Ts>
): Promise<void> | void {
  const file = regressionsFileOf(testFile);

  const runs = [
    ...readRegressions(file).map((entry) => replaying(file, entry, params)),
    exploring(file, params),
  ];

  if (property.isAsync()) return assertInOrder(property, runs);

  for (const run of runs) void fc.assert(property, run);
}

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Wait until `condition` holds, or fail with `what` after `timeoutMs`. */
export const eventually = async (
  what: string,
  condition: () => boolean | Promise<boolean>,
  timeoutMs = 3000
): Promise<void> => {
  const deadline = Date.now() + timeoutMs;

  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting until ${what}`);
    await sleep(2);
  }
};

/** Is `prefix` a prefix of `list`? */
export const isPrefix = (prefix: ReadonlyArray<number>, list: ReadonlyArray<number>): boolean =>
  prefix.length <= list.length && prefix.every((x, i) => list[i] === x);
