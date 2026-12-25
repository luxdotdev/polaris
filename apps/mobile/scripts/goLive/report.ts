/** The benchmark's two tables, as Markdown. */
import { median, quantile } from "../../../../packages/bench/src/stats.ts";
import type { Cells } from "./job.ts";
import { STAGES, stageTimes } from "./stages.ts";

type Cell = Cells[number];

type Sample = Cell["samples"][number];

export const ms = (value: number) =>
  value >= 10_000 ? `${(value / 1000).toFixed(1)} s` : `${value.toFixed(value < 10 ? 1 : 0)} ms`;

const p95 = (values: ReadonlyArray<number>) =>
  quantile(
    [...values].sort((a, b) => a - b),
    0.95
  );

const row = (cells: ReadonlyArray<string | number>) => `| ${cells.join(" | ")} |`;

const table = (header: ReadonlyArray<string>, rows: ReadonlyArray<string>) =>
  [row(header), row(header.map(() => "---")), ...rows].join("\n");

const LABELS = {
  reconnecting: "Reconnecting",
  "needs-attention": "Needs Attention",
  offline: "Offline",
};

/** Which labels but Connected the user saw, and in how many of the samples. */
const labels = (samples: ReadonlyArray<Sample>) =>
  Object.entries(LABELS)
    .map(([state, label]) => ({
      label,
      count: samples.filter(({ shown }) => shown.some((s) => s === state)).length,
    }))
    .filter(({ count }) => count > 0)
    .map(({ label, count }) => `${label} ${count}/${samples.length}`)
    .join(", ") || "none";

export const renderCells = (cells: ReadonlyArray<Cell>): string =>
  table(
    ["Scenario", "Hosts", "RTT", "connected p50", "p95", "Snapshot p50", "p95", "labels shown"],
    cells.map(({ scenario, hosts, rttMs, samples }) => {
      const connected = samples.map((sample) => sample.connectedMs);
      const snapshot = samples.map((sample) => sample.snapshotMs);

      return row([
        scenario,
        hosts,
        `+${rttMs} ms`,
        ms(median(connected)),
        ms(p95(connected)),
        ms(median(snapshot)),
        ms(p95(snapshot)),
        labels(samples),
      ]);
    })
  );

const stageMedians = (cell: Cell): ReadonlyArray<number> => {
  const times = cell.samples.flatMap(({ marks }) => (marks === null ? [] : [stageTimes(marks)]));

  return STAGES.map((_, stage) => median(times.map((sample) => sample[stage] ?? Number.NaN)));
};

/** The cold connect to one Host by stage; round trips are what the added delay multiplied into. */
export const renderStages = (cells: ReadonlyArray<Cell>): string => {
  const cold = cells
    .filter(({ hosts, samples }) => hosts === 1 && samples.every(({ marks }) => marks !== null))
    .sort((a, b) => a.rttMs - b.rttMs);

  const near = cold[0];
  const far = cold.at(-1);

  if (near === undefined || far === undefined) return "No cold start to one Host was measured.";
  const base = stageMedians(near);
  const delayed = stageMedians(far);
  const added = far.rttMs - near.rttMs;

  return table(
    ["Cold connect stage", `+${near.rttMs} ms`, `+${far.rttMs} ms`, "round trips"],
    STAGES.map(({ name }, stage) => {
      const [local = 0, remote = 0] = [base[stage], delayed[stage]];

      return row([
        name,
        ms(local),
        ms(remote),
        added === 0 ? "–" : ((remote - local) / added).toFixed(1),
      ]);
    })
  );
};
