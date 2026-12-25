/**
 * One phone: reads a Job on stdin, measures it and prints its Cells. A process of its own because
 * the clock it installs is the whole process's.
 */
import { deviceKeys } from "@polaris/client/relay";
import { Schema } from "effect";
import { installPhoneClock } from "./clock.ts";
import { type Cells, CellsJson, JobJson } from "./job.ts";
import { openPath } from "./path.ts";
import { type Bench, SCENARIOS } from "./scenarios.ts";
import { recordSockets } from "./stages.ts";

/** The backoffs' jitter, the same on every run (mulberry32). */
const seededRandom = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;

  return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
};

const job = Schema.decodeUnknownSync(JobJson)(await Bun.stdin.text());

const keys = await deviceKeys(job);

const path = await openPath(job.relayUrl, job.rttMs);

const clock = installPhoneClock();

const bench: Bench = {
  linked: { keys, hosts: job.hosts },
  path,
  clock,
  recorder: recordSockets(clock.now),
};

const cells: Array<Cells[number]> = [];

for (const scenario of SCENARIOS.filter(({ name }) => job.scenarios.includes(name))) {
  Math.random = seededRandom(1);
  cells.push({
    scenario: scenario.name,
    hosts: job.hosts.length,
    rttMs: job.rttMs,
    samples: await scenario.run(bench, job.samples),
  });
}

clock.uninstall();

path.stop();

await Bun.write(Bun.stdout, Schema.encodeSync(CellsJson)(cells));

process.exit(0);
