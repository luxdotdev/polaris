import { availableParallelism, totalmem } from "node:os";
import { join } from "node:path";

export interface QuintCheck {
  readonly label: string;
  readonly argv: ReadonlyArray<string>;
  readonly expectViolation: boolean;
}

const dir = join(import.meta.dir, "..");

const quint = join(dir, "node_modules", ".bin", "quint");

const GiB = 1024 ** 3;

export const selectShard = <A>(checks: ReadonlyArray<A>, shard: string): ReadonlyArray<A> => {
  const match = /^(\d+)\/(\d+)$/.exec(shard);
  const index = Number(match?.[1]);
  const count = Number(match?.[2]);

  if (!Number.isSafeInteger(count) || index < 1 || index > count || count > checks.length) {
    throw new Error(`--shard must be K/N with 1 <= K <= N <= ${checks.length}, not ${shard}`);
  }

  return checks.filter((_, i) => i % count === index - 1);
};

const missingWitnesses = (check: QuintCheck, output: string): ReadonlyArray<string> => {
  const flag = check.argv.indexOf("--witnesses");

  if (flag < 0) return [];

  const required = check.argv.slice(flag + 1).filter((arg) => !arg.startsWith("--"));

  const reached = new Set(
    Array.from(output.matchAll(/^\s*(\w+) was witnessed in [1-9]\d* trace/gm), (match) => match[1])
  );

  return required.filter((witness) => !reached.has(witness));
};

const matchesVerdict = (check: QuintCheck, code: number, stdout: string): boolean => {
  if (check.argv[0] !== "run") return code === 0;

  if (check.expectViolation) return code !== 0 && /^\[violation\]/m.test(stdout);

  return code === 0 && /^\[ok\]/m.test(stdout);
};

const printSummary = (output: string) => {
  for (const line of output.split("\n").map((line) => line.trim())) {
    if (/^\[(ok|violation)\]|witnessed in|passing/.test(line)) console.log(`    ${line}`);
  }
};

const execute = async (check: QuintCheck): Promise<boolean> => {
  const started = performance.now();

  const child = Bun.spawn([quint, ...check.argv], {
    cwd: dir,
    env: { ...process.env, FORCE_COLOR: "0" },
    stdout: "pipe",
    stderr: "pipe",
  });

  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);

  const output = `${stdout}\n${stderr}`;
  const missed = missingWitnesses(check, output);

  const verdict = matchesVerdict(check, code, stdout);

  const ok = verdict && missed.length === 0;

  const seconds = ((performance.now() - started) / 1000).toFixed(1);

  console.log(`${ok ? "✓" : "✗"} ${check.label} (${seconds}s)`);

  if (ok) printSummary(output);
  else {
    if (!verdict && check.argv[0] === "run") {
      console.error(
        `Expected Quint to report ${check.expectViolation ? "a violation" : "success"}`
      );
    }

    if (missed.length) console.error(`Witnesses not reached: ${missed.join(", ")}`);

    console.error(`Quint exited ${code}:\n${output}`);
  }

  return ok;
};

export const quintParallelism = (): number => {
  // Leave 1 GiB for the runner and budget 1 GiB per Quint process, up to four cores.
  const memory = Math.min(totalmem(), process.constrainedMemory() || Infinity);

  return Math.max(1, Math.min(4, availableParallelism(), Math.floor(memory / GiB) - 1));
};

export const executeChecks = async (checks: ReadonlyArray<QuintCheck>): Promise<boolean> => {
  const slots = quintParallelism();

  console.log(`Running ${checks.length} Quint checks with ${slots} workers`);
  const pending = checks.values();

  const worker = async () => {
    let passed = true;

    for (const check of pending) {
      if (!(await execute(check))) passed = false;
    }

    return passed;
  };

  return (await Promise.all(Array.from({ length: slots }, worker))).every(Boolean);
};
