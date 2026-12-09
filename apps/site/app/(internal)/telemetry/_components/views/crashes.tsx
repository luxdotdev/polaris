import type { CrashesView as CrashesData, CrashTagRow } from "../../_lib/views";
import { fmtInt } from "../format";
import { channelName } from "../labels";
import { Bar, Panel, Stat, Stats, Table, type Column } from "../ui";

const CHANNELS = ["stable", "nightly"] as const;

const columns = (data: CrashesData): ReadonlyArray<Column<CrashTagRow>> => [
  { label: "Tag", cell: (row) => <span className="font-mono">{row.tag}</span> },
  { label: "Count", numeric: true, cell: (row) => fmtInt(row.totalCount) },
  { label: "Installations affected", numeric: true, cell: (row) => fmtInt(row.affectedHosts) },
  ...CHANNELS.flatMap((channel) =>
    (data.hostsByChannel[channel] ?? 0) > 0
      ? [
          {
            label: `${channelName(channel)} per 100 installations`,
            numeric: true,
            cell: (row: CrashTagRow) => (row.per100[channel] ?? 0).toFixed(1),
          },
        ]
      : []
  ),
];

export function CrashesView({ data }: { readonly data: CrashesData }) {
  const crashes = data.tags.filter((row) => row.crash);
  const errors = data.tags.filter((row) => !row.crash);
  const maxDay = Math.max(1, ...data.daily.map((day) => day.crashes));
  const totalCrashes = crashes.reduce((sum, row) => sum + row.totalCount, 0);

  return (
    <>
      <Panel
        title="Crashes by tag"
        caption="Uncaught exceptions, unhandled rejections and native signals. Never a message or a stack here: stacks stay in Axiom for 30 days."
      >
        <Stats>
          <Stat label="Crashes" value={fmtInt(totalCrashes)} />
          {CHANNELS.map((channel) => (
            <Stat
              key={channel}
              label={`${channelName(channel)} installations reporting`}
              value={fmtInt(data.hostsByChannel[channel] ?? 0)}
            />
          ))}
        </Stats>
        <Table
          columns={columns(data)}
          rows={crashes}
          rowKey={(row) => row.tag}
          empty="No crashes in this range."
        />
      </Panel>
      <Panel title="Crashes by day">
        <Table
          columns={[
            { label: "Day", cell: (day) => day.day },
            { label: "Crashes", numeric: true, cell: (day) => fmtInt(day.crashes) },
            { label: "Other errors", numeric: true, cell: (day) => fmtInt(day.errors) },
            { label: "", cell: (day) => <Bar share={day.crashes / maxDay} /> },
          ]}
          rows={data.daily}
          rowKey={(day) => day.day}
        />
      </Panel>
      <Panel
        title="Other error tags"
        caption="Failures that didn't crash a process, by the same closed tags."
      >
        <Table columns={columns(data)} rows={errors} rowKey={(row) => row.tag} />
      </Panel>
    </>
  );
}
