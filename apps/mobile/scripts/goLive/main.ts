#!/usr/bin/env bun
/**
 * How long opening the Mobile App takes to go live: its real connection code against a real relay
 * and real Daemons. packages/bench/README.md, "Opening the Mobile App", explains the numbers.
 *
 *   bun apps/mobile/scripts/goLive/main.ts [--samples N] [--hosts 1,4] [--rtt 0,60]
 *     [--only TEXT] [--json PATH]
 */
import { parseArgs } from "node:util";
import { Schema } from "effect";
import { environment, measureBackgroundCores } from "../../../../packages/bench/src/env.ts";
import { takeScriptLease } from "../../../../tooling/leases.ts";
import { FIXTURE, type HostsRig, startHosts } from "./hosts.ts";
import { type Cells, CellsJson, JobJson } from "./job.ts";
import { renderCells, renderStages } from "./report.ts";
import { COLD_START, SCENARIOS } from "./scenarios.ts";

await takeScriptLease("bench");

const { values } = parseArgs({
  options: {
    samples: { type: "string", default: "10" },
    hosts: { type: "string", default: "1,4" },
    rtt: { type: "string", default: "0,60" },
    only: { type: "string", default: "" },
    json: { type: "string" },
  },
});

const numbers = (text: string) =>
  text.split(",").map((part) => {
    const value = Number(part);

    if (!Number.isInteger(value) || value < 0) throw new Error(`not a whole number: ${part}`);

    return value;
  });

const [samples = 0] = numbers(values.samples);

const hostCounts = numbers(values.hosts);

const roundTrips = numbers(values.rtt);

if (samples < 1 || hostCounts.includes(0)) throw new Error("--samples and --hosts start at 1");

const log = (message: string) =>
  process.stderr.write(`[go-live ${(performance.now() / 1000).toFixed(1)}s] ${message}\n`);

const CHOSEN = SCENARIOS.map(({ name }) => name).filter((name) => name.includes(values.only));

const RESUMES = CHOSEN.filter((name) => name !== COLD_START);

/** Phones measured at once: resumes are nearly all waiting, so they don't disturb each other. */
const PHONES = 4;

/** Runs one phone process for `scenarios` and returns what it measured. */
const measure = async (
  rig: HostsRig,
  hosts: number,
  rttMs: number,
  scenarios: ReadonlyArray<string>
): Promise<Cells> => {
  const phone = await rig.linkPhone();

  const child = Bun.spawn(
    [process.execPath, new URL("phoneProcess.ts", import.meta.url).pathname],
    {
      stdin: new Blob([
        Schema.encodeSync(JobJson)({
          relayUrl: rig.relayUrl,
          ...phone.secrets,
          hosts: phone.hosts.slice(0, hosts),
          rttMs,
          samples,
          scenarios,
        }),
      ]),
      stdout: "pipe",
      stderr: "inherit",
    }
  );

  const printed = await new Response(child.stdout).text();

  if ((await child.exited) !== 0) throw new Error(`the phone for ${scenarios.join(", ")} failed`);
  log(`+${rttMs} ms, ${hosts} Host(s): ${scenarios.join(", ")}`);

  return Schema.decodeUnknownSync(CellsJson)(printed);
};

const setups = roundTrips.flatMap((rttMs) => hostCounts.map((hosts) => ({ rttMs, hosts })));

/** Cold starts first and alone, since their stages are partly CPU; then the resumes, side by side. */
const measureAll = async (rig: HostsRig): Promise<Cells> => {
  const cold: Array<Cells[number]> = [];

  for (const { rttMs, hosts } of CHOSEN.includes(COLD_START) ? setups : [])
    cold.push(...(await measure(rig, hosts, rttMs, [COLD_START])));

  const waiting = setups.flatMap(({ rttMs, hosts }) =>
    RESUMES.map((name) => ({ rttMs, hosts, name }))
  );

  const resumed: Array<Cells[number]> = [];

  const phone = async () => {
    for (let next = waiting.shift(); next !== undefined; next = waiting.shift())
      resumed.push(...(await measure(rig, next.hosts, next.rttMs, [next.name])));
  };

  await Promise.all(Array.from({ length: PHONES }, phone));

  return setups.flatMap(({ rttMs, hosts }) =>
    CHOSEN.flatMap((name) =>
      [...cold, ...resumed].filter(
        (cell) => cell.scenario === name && cell.hosts === hosts && cell.rttMs === rttMs
      )
    )
  );
};

const env = {
  ...environment({ binary: null, transport: "socket", developerMode: "off" }),
  backgroundCores: await measureBackgroundCores(),
};

log(`starting ${Math.max(...hostCounts)} Daemon(s)`);

const rig = await startHosts(Math.max(...hostCounts));

try {
  const cells = await measureAll(rig);

  if (values.json !== undefined)
    await Bun.write(
      values.json,
      `${JSON.stringify({ env, fixture: FIXTURE, samples, cells }, null, 1)}\n`
    );

  console.log(
    [
      `${env.machine} · ${env.cpu} · bun ${env.bun} · ${env.gitSha}${env.gitDirty ? "-dirty" : ""} · ${env.backgroundCores} cores busy before`,
      `${FIXTURE}; ${samples} samples each`,
      "",
      renderCells(cells),
      "",
      renderStages(cells),
    ].join("\n")
  );
} finally {
  await rig.stop();
}

process.exit(0);
