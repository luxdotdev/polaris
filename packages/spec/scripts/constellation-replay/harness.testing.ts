/** The Quint side of the replay tests: a test's traces become modules one `quint test` checks. */
import { expect } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { quintParallelism } from "../quint-checks.ts";
import { constellationTraceToQuint, type ConstellationTrace } from "./index.ts";

const spec = join(import.meta.dir, "../..");

const PASSED = /^\s*ok (\S+) passed /gm;

const FAILED = /^\s*\d+\) (\S+) failed after /gm;

/** A failure's first error, in the details Quint prints after its counts. */
const REASON = /^\s*\d+\) (\S+):\n\s*Error \[(\w+)\]/gm;

/** `safety` does not hold after a replayed batch. */
const REJECTED = "QNT508";

/**
 * Each named test's verdict in `quint test`'s output: true when it passed, false only when
 * `safety` fails on a replayed batch. A test missing from the output, or any other error
 * (parse, type, runtime), throws with Quint's output.
 */
export const verdictsOf = (
  names: ReadonlyArray<string>,
  run: { readonly exitCode: number | null; readonly stdout: string; readonly stderr: string }
): ReadonlyArray<boolean> => {
  const { exitCode, stdout, stderr } = run;
  const passed = new Set(Array.from(stdout.matchAll(PASSED), (match) => match[1]));
  const failed = new Set(Array.from(stdout.matchAll(FAILED), (match) => match[1]));
  const reasons = new Map(Array.from(stdout.matchAll(REASON), (match) => [match[1], match[2]]));

  return names.map((name) => {
    if (passed.has(name) && exitCode === (failed.size > 0 ? 1 : 0)) return true;

    if (exitCode === 1 && failed.has(name) && reasons.get(name) === REJECTED) return false;
    throw new Error(`quint test did not replay ${name} (exit ${exitCode}):\n${stderr}\n${stdout}`);
  });
};

// The child's limit starts once a pool slot is held, so it is what catches a stuck check.
const CHECK_LIMIT_MS = 240_000;

// Each `quint test` is a CPU-bound Node process, so concurrent checks share a bounded pool.
let free = quintParallelism();

const queue: Array<() => void> = [];

export const pooled = async <A>(task: () => Promise<A>): Promise<A> => {
  if (free > 0) free--;
  else await new Promise<void>((resume) => queue.push(resume));

  try {
    return await task();
  } finally {
    const next = queue.shift();

    if (next) next();
    else free++;
  }
};

const MAIN = "replays";

const quintTest = (path: string) =>
  pooled(async () => {
    const child = Bun.spawn(
      [
        join(spec, "node_modules/.bin/quint"),
        "test",
        path,
        `--main=${MAIN}`,
        "--backend=typescript",
      ],
      { stdout: "pipe", stderr: "pipe", timeout: CHECK_LIMIT_MS }
    );

    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);

    return { stdout, stderr, exitCode };
  });

/**
 * Whether each trace conforms, from one `quint test`: typechecking the spec is nearly all of a
 * run's time, so the traces are modules of one file under a main module that imports them.
 */
const replayAll = async (
  inputs: ReadonlyArray<ConstellationTrace>
): Promise<ReadonlyArray<boolean>> => {
  const root = mkdtempSync(join(tmpdir(), "polaris-replay-test-"));

  try {
    const model = relative(root, join(spec, "constellations"));
    const traces = inputs.map((input, at) => constellationTraceToQuint(`trace${at}`, input, model));
    const modules = traces.flat();
    const imports = modules.map(({ name }) => `  import ${name} as ${name}`);
    const path = join(root, `${MAIN}.qnt`);

    writeFileSync(
      path,
      [...modules.map(({ source }) => source), `module ${MAIN} {`, ...imports, "}", ""].join("\n")
    );

    const names = modules.map(({ name }) => `${name}::replayTest`);
    const verdicts = verdictsOf(names, await quintTest(path));
    const accepted = new Set(modules.flatMap(({ name }, at) => (verdicts[at] ? [name] : [])));

    return traces.map((sources) => sources.every(({ name }) => accepted.has(name)));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

export const check = async (input: ConstellationTrace): Promise<boolean> => {
  const [conforms] = await replayAll([input]);

  return conforms === true;
};

/** Replays the labelled traces in one Quint run and expects each label's verdict. */
export const expectVerdicts = async (
  cases: ReadonlyArray<readonly [label: string, input: ConstellationTrace, conforms: boolean]>
) => {
  const verdicts = await replayAll(cases.map(([, input]) => input));

  expect(Object.fromEntries(cases.map(([label], index) => [label, verdicts[index]]))).toEqual(
    Object.fromEntries(cases.map(([label, , conforms]) => [label, conforms]))
  );
};
