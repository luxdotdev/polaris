import type { AdoptionView as AdoptionData, FunnelStep } from "../../_lib/views";
import { fmtInt, fmtShare } from "../format";
import { featureLabel, MILESTONE_LABELS } from "../labels";
import { Bar, Panel, Table } from "../ui";

export function AdoptionView({ data }: { readonly data: AdoptionData }) {
  return (
    <Panel
      title="Feature adoption"
      caption={`Installations (each Desktop App, Mobile App and Daemon has its own) that used each feature at least once, of ${fmtInt(data.activeHosts)} that reported. Features nobody used are listed at zero.`}
    >
      <Table
        columns={[
          {
            label: "Feature",
            cell: (row) => (
              <span className="flex flex-col">
                <span>{featureLabel(row.feature)}</span>
                <span className="text-caption text-text-subtle font-mono">{row.feature}</span>
              </span>
            ),
          },
          { label: "Installations", numeric: true, cell: (row) => fmtInt(row.activeHosts) },
          { label: "Of reporting", numeric: true, cell: (row) => fmtShare(row.share) },
          { label: "Uses", numeric: true, cell: (row) => fmtInt(row.totalCount) },
          { label: "", cell: (row) => <Bar share={row.share} /> },
        ]}
        rows={data.rows}
        rowKey={(row) => row.feature}
      />
    </Panel>
  );
}

export function OnboardingView({ steps }: { readonly steps: ReadonlyArray<FunnelStep> }) {
  return (
    <Panel
      title="Onboarding funnel"
      caption="Installations that reached each milestone in the range, from install to returning on a second day."
    >
      <ol className="flex flex-col gap-2">
        {steps.map((step, i) => (
          <li
            key={step.milestone}
            className="grid grid-cols-[minmax(160px,220px)_1fr_auto] items-center gap-3"
          >
            <span className="text-label text-text-strong">
              <span className="text-text-subtle mr-2 tabular-nums">{i + 1}</span>
              {MILESTONE_LABELS[step.milestone]}
            </span>
            <span className="rounded-control bg-surface-sunken flex h-7 items-center overflow-clip">
              <span
                className="rounded-control bg-fill-selected text-caption text-text-default flex h-full items-center px-2 tabular-nums"
                style={{ width: `${Math.max(step.fromStart * 100, 4)}%` }}
              >
                {fmtInt(step.hosts)}
              </span>
            </span>
            <span className="text-caption text-text-subtle w-[150px] text-right tabular-nums">
              {i === 0
                ? "of installs"
                : `${fmtShare(step.fromPrevious)} of previous, ${fmtShare(step.fromStart)} overall`}
            </span>
          </li>
        ))}
      </ol>
    </Panel>
  );
}
