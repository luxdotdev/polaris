import type { SessionStartKind } from "@polaris/telemetry";
import {
  customShareWarning,
  type ShareMeasure,
  type ShareSeries,
  type ShareView,
} from "../../_lib/views";
import { fmtCompact, fmtInt, fmtShare } from "../format";
import { harnessColor, harnessName, SESSION_START_LABELS } from "../labels";
import { Bar, Panel, Segments, Table } from "../ui";

export const MEASURE_LABELS: Readonly<Record<ShareMeasure, string>> = {
  outputTokens: "Output tokens",
  turns: "Turns",
};

const CHART_HEIGHT = 180;

/** Models of one Harness share its hue; each later one is a step lighter so they stay apart. */
const seriesColors = (
  series: ReadonlyArray<ShareSeries>
): ReadonlyArray<{ color: string; opacity: number }> => {
  const seen = new Map<string, number>();

  return series.map((entry) => {
    const index = seen.get(entry.harness) ?? 0;

    seen.set(entry.harness, index + 1);

    return {
      color: entry.model === "Other" ? "var(--color-text-faint)" : harnessColor(entry.harness),
      opacity: Math.max(0.35, 1 - index * 0.22),
    };
  });
};

function StackedBars({ view }: { readonly view: ShareView }) {
  const colors = seriesColors(view.series);

  const totals = view.days.map((_, i) =>
    view.series.reduce((sum, s) => sum + (s.values[i] ?? 0), 0)
  );

  const max = Math.max(1, ...totals);
  const width = 100 / Math.max(1, view.days.length);

  return (
    <svg
      role="img"
      aria-label="Daily share by Model"
      viewBox={`0 0 100 ${CHART_HEIGHT}`}
      preserveAspectRatio="none"
      className="h-[180px] w-full"
    >
      {view.days.map((day, i) => {
        let y = CHART_HEIGHT;

        return (
          <g key={day}>
            {view.series.map((entry, s) => {
              const h = ((entry.values[i] ?? 0) / max) * CHART_HEIGHT;

              y -= h;

              return (
                <rect
                  key={entry.model}
                  x={i * width + width * 0.12}
                  y={y}
                  width={width * 0.76}
                  height={h}
                  fill={colors[s]?.color}
                  fillOpacity={colors[s]?.opacity}
                />
              );
            })}
          </g>
        );
      })}
    </svg>
  );
}

interface TokensProps {
  readonly view: ShareView;
  readonly measure: ShareMeasure;
  readonly measureHref: (measure: ShareMeasure) => string;
  readonly sessionStart: SessionStartKind | null;
  readonly sessionStartHref: (option: SessionStartKind | null) => string;
}

export function TokensView(props: TokensProps) {
  return (
    <>
      <ModelShare {...props} />
      <SessionStarts {...props} />
    </>
  );
}

function ModelShare({ view, measure, measureHref, sessionStart }: TokensProps) {
  const colors = seriesColors(view.series);
  const warning = customShareWarning(view, MEASURE_LABELS[measure].toLowerCase());
  const scope = sessionStart === null ? "" : ` · ${SESSION_START_LABELS[sessionStart]}`;

  return (
    <Panel
      title={`Model share by ${MEASURE_LABELS[measure].toLowerCase()}${scope}`}
      caption={`${fmtCompact(view.total)} ${MEASURE_LABELS[measure].toLowerCase()} across ${view.days.length} days; the top Models by this measure, the rest as Other.`}
      action={
        <Segments
          label="Measure"
          options={(["outputTokens", "turns"] as const).map((option) => ({
            label: MEASURE_LABELS[option],
            href: measureHref(option),
            active: option === measure,
          }))}
        />
      }
    >
      {warning === null ? null : (
        <p role="status" className="text-body text-text-strong">
          {warning}
        </p>
      )}
      {view.days.length === 0 ? null : (
        <div className="flex flex-col gap-1">
          <StackedBars view={view} />
          <div className="text-caption text-text-subtle flex justify-between">
            <span>{view.days[0]}</span>
            <span>{view.days.at(-1)}</span>
          </div>
        </div>
      )}
      <Table
        columns={[
          {
            label: "Model",
            cell: (entry: ShareSeries) => (
              <span className="flex items-center gap-2">
                <span
                  aria-hidden
                  className="size-2.5 rounded-[3px]"
                  style={{
                    backgroundColor: colors[view.series.indexOf(entry)]?.color,
                    opacity: colors[view.series.indexOf(entry)]?.opacity,
                  }}
                />
                {entry.model}
              </span>
            ),
          },
          {
            label: "Harness",
            cell: (entry) => (entry.model === "Other" ? "—" : harnessName(entry.harness)),
          },
          { label: MEASURE_LABELS[measure], numeric: true, cell: (entry) => fmtInt(entry.total) },
          { label: "Share", numeric: true, cell: (entry) => fmtShare(entry.share) },
          {
            label: "",
            cell: (entry) => (
              <Bar share={entry.share} color={colors[view.series.indexOf(entry)]?.color} />
            ),
          },
        ]}
        rows={view.series}
        rowKey={(entry) => entry.model}
      />
    </Panel>
  );
}

function SessionStarts({ view, measure, sessionStart, sessionStartHref }: TokensProps) {
  const all = view.bySessionStart.reduce((sum, row) => sum + row.total, 0);

  return (
    <Panel
      title="Model usage by session start"
      caption="Select how the agent session started to see its daily model share."
      action={
        sessionStart === null ? null : (
          <a className="text-caption underline" href={sessionStartHref(null)}>
            Show all session starts
          </a>
        )
      }
    >
      <Table
        columns={[
          {
            label: "Session start",
            cell: (row) => (
              <a
                href={sessionStartHref(row.kind)}
                aria-current={row.kind === sessionStart ? "true" : undefined}
                className="underline"
              >
                {SESSION_START_LABELS[row.kind]}
              </a>
            ),
          },
          { label: MEASURE_LABELS[measure], numeric: true, cell: (row) => fmtInt(row.total) },
          {
            label: "Share",
            numeric: true,
            cell: (row) => fmtShare(all === 0 ? 0 : row.total / all),
          },
        ]}
        rows={all === 0 ? [] : view.bySessionStart}
        rowKey={(row) => row.kind}
      />
    </Panel>
  );
}
