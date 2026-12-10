import type { AxiomMonitor } from "../../_lib/monitor";
import { crashAvailability, crashRateDefinition } from "../../_lib/crashes";
import { MIN_SAMPLES } from "../../_lib/regressions";
import { isRegression, REGRESSION_THRESHOLD_PCT } from "../../_lib/stats";
import type { RegressionRow, RegressionsView as RegressionsData } from "../../_lib/views";
import { fmtDelta, fmtUnit } from "../format";
import { Code, Panel, Table } from "../ui";

const fmtRate = (rate: number | null): string => (rate === null ? "—" : rate.toFixed(1));

const Delta = ({ pct }: { readonly pct: number | null }) =>
  isRegression(pct) ? (
    <span className="text-failed-text font-medium" data-regressed="true">
      {fmtDelta(pct)}
    </span>
  ) : (
    <>{fmtDelta(pct)}</>
  );

export function RegressionsView({
  data,
  monitors,
}: {
  readonly data: RegressionsData;
  readonly monitors: ReadonlyArray<AxiomMonitor>;
}) {
  const regressed = data.rows.filter((row) => row.regressed);

  return (
    <>
      <Panel
        title="Nightly against Stable"
        caption={`Each metric's mean on Nightly against Stable; worse by more than ${REGRESSION_THRESHOLD_PCT}% is a regression. Tokens per second is worse when lower.`}
      >
        <p className="text-body text-text-strong" data-testid="regression-summary">
          {regressed.length === 0
            ? "No metric regressed on Nightly."
            : `${regressed.length} regressed on Nightly: ${regressed.map((row) => row.metric.label).join(", ")}.`}
        </p>
        <Table
          columns={[
            { label: "Metric", cell: (row: RegressionRow) => row.metric.label },
            {
              label: "Stable mean",
              numeric: true,
              cell: (row) => fmtUnit(row.stable, row.metric.unit),
            },
            {
              label: "Nightly mean",
              numeric: true,
              cell: (row) => fmtUnit(row.nightly, row.metric.unit),
            },
            {
              label: "Stable p95",
              numeric: true,
              cell: (row) => fmtUnit(row.stableP95, row.metric.unit),
            },
            {
              label: "Nightly p95",
              numeric: true,
              cell: (row) => fmtUnit(row.nightlyP95, row.metric.unit),
            },
            { label: "Nightly worse by", numeric: true, cell: (row) => <Delta pct={row.pct} /> },
          ]}
          rows={data.rows}
          rowKey={(row) => row.metric.name}
        />
        <div className="text-caption text-text-subtle">
          {data.crashStatus === "available" ? (
            <>
              <p>
                Crashes per 100 installations: Stable {fmtRate(data.crashRate.stable)}, Nightly{" "}
                {fmtRate(data.crashRate.nightly)}, Nightly worse by{" "}
                <Delta pct={data.crashRate.pct} />.
              </p>
              <p>{crashRateDefinition(data.crashRange)}</p>
            </>
          ) : (
            <p>{crashAvailability(data.crashStatus)}</p>
          )}
        </div>
      </Panel>
      <Panel
        title="Axiom monitors"
        caption={`Defined in code (_lib/monitor.ts) and applied with scripts/telemetry-monitors.ts. Each runs hourly over the last 24 hours of live Reports, an hour late, and alerts when any column is above ${REGRESSION_THRESHOLD_PCT} on two runs in a row. A metric with fewer than ${MIN_SAMPLES} samples on either channel is left out.`}
      >
        {monitors.map((monitor) => (
          <div key={monitor.name} className="flex flex-col gap-1.5">
            <h3 className="text-label text-text-strong">{monitor.name}</h3>
            <Code>{monitor.aplQuery}</Code>
          </div>
        ))}
      </Panel>
    </>
  );
}
