import { LATENCY_DIMENSIONS, type LatencyDimension } from "@polaris/telemetry/query";
import type { LatencyRow, Spread } from "../../_lib/views";
import { fmtInt, fmtMs, fmtUnit } from "../format";
import { channelName, harnessName, performanceClassName } from "../labels";
import { Bar, Panel, Segments, Table, type Column } from "../ui";

export const LATENCY_BY_LABELS: Readonly<Record<LatencyDimension, string>> = {
  model: "Model",
  harness: "Harness",
  performanceClass: "Performance Class",
  channel: "Channel",
};

export const bucketLabel = (by: LatencyDimension, bucket: string): string => {
  switch (by) {
    case "harness":
      return harnessName(bucket);
    case "performanceClass":
      return performanceClassName(bucket);
    case "channel":
      return channelName(bucket);
    case "model":
      return bucket;
  }
};

const ms = (pick: (row: LatencyRow) => Spread, q: keyof Spread) => (row: LatencyRow) =>
  fmtMs(pick(row)[q]);

export function LatencyView({
  rows,
  by,
  byHref,
}: {
  readonly rows: ReadonlyArray<LatencyRow>;
  readonly by: LatencyDimension;
  readonly byHref: (by: LatencyDimension) => string;
}) {
  const slowest = Math.max(1, ...rows.map((row) => row.turnDurationMs.p50 ?? 0));

  const columns: ReadonlyArray<Column<LatencyRow>> = [
    { label: LATENCY_BY_LABELS[by], cell: (row) => bucketLabel(by, row.bucket) },
    { label: "Turns", numeric: true, cell: (row) => fmtInt(row.turns) },
    { label: "Hosts", numeric: true, cell: (row) => fmtInt(row.activeHosts) },
    { label: "TTFT p50", numeric: true, cell: ms((row) => row.ttftMs, "p50") },
    { label: "TTFT p95", numeric: true, cell: ms((row) => row.ttftMs, "p95") },
    {
      label: "Tokens/s p50",
      numeric: true,
      cell: (row) => fmtUnit(row.tokensPerSec.p50, "tok/s"),
    },
    {
      label: "Tokens/s p95",
      numeric: true,
      cell: (row) => fmtUnit(row.tokensPerSec.p95, "tok/s"),
    },
    { label: "Turn p50", numeric: true, cell: ms((row) => row.turnDurationMs, "p50") },
    { label: "Turn p95", numeric: true, cell: ms((row) => row.turnDurationMs, "p95") },
    {
      label: "Turn p50, relative",
      cell: (row) => <Bar share={(row.turnDurationMs.p50 ?? 0) / slowest} />,
    },
  ];

  return (
    <Panel
      title={`Latency by ${LATENCY_BY_LABELS[by]}`}
      caption="Time to first token, output tokens per second over generation time, and Turn duration, from each Report's fixed-bucket histograms."
      action={
        <Segments
          label="By"
          options={LATENCY_DIMENSIONS.map((option) => ({
            label: LATENCY_BY_LABELS[option],
            href: byHref(option),
            active: option === by,
          }))}
        />
      }
    >
      <Table columns={columns} rows={rows} rowKey={(row) => row.bucket} />
    </Panel>
  );
}
