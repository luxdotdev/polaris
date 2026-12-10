import {
  CRASH_CHANNELS,
  crashAvailability,
  crashRateDefinition,
  crashRatesByChannel,
} from "../../_lib/crashes";
import type { CrashesView as CrashesData } from "../../_lib/views";
import { fmtInt } from "../format";
import { channelName } from "../labels";
import { Bar, Panel, Stat, Stats, Table } from "../ui";

export function CrashesView({ data }: { readonly data: CrashesData }) {
  const { crashData, errors } = data;
  const unavailable = crashAvailability(crashData.status);
  const totals = crashRatesByChannel(crashData);
  const dailyTotals = new Map<string, number>();

  for (const row of crashData.byDay) {
    dailyTotals.set(row.bucket, (dailyTotals.get(row.bucket) ?? 0) + row.totalCount);
  }

  const daily = [...dailyTotals].sort(([a], [b]) => a.localeCompare(b));
  const max = Math.max(1, ...daily.map(([, reports]) => reports));

  return (
    <>
      <Panel title="Crashes by tag" caption={crashRateDefinition(crashData.rangeDays)}>
        {unavailable === null ? (
          <>
            <Stats>
              <Stat
                label="Crash reports"
                value={fmtInt(totals.stable.reports + totals.nightly.reports)}
              />
              {CRASH_CHANNELS.filter(
                (channel) => totals[channel].installations > 0 || totals[channel].reports > 0
              ).map((channel) => (
                <Stat
                  key={channel}
                  label={`${channelName(channel)} crashes per 100 installations`}
                  value={totals[channel].rate?.toFixed(1) ?? "—"}
                  sub={`${fmtInt(totals[channel].installations)} installations reporting`}
                />
              ))}
            </Stats>
            <Table
              columns={[
                { label: "Tag", cell: (row) => <span className="font-mono">{row.tag}</span> },
                { label: "Channel", cell: (row) => channelName(row.bucket) },
                { label: "Crash reports", numeric: true, cell: (row) => fmtInt(row.totalCount) },
                {
                  label: "Installations affected",
                  numeric: true,
                  cell: (row) => fmtInt(row.affectedHosts),
                },
              ]}
              rows={crashData.byChannel}
              rowKey={(row) => `${row.bucket}:${row.tag}`}
              empty="No crash reports match these filters."
            />
          </>
        ) : (
          <p className="text-body text-text-subtle">{unavailable}</p>
        )}
      </Panel>
      {unavailable === null ? (
        <Panel title="Crashes by day">
          <Table
            columns={[
              { label: "Day", cell: ([day]) => day },
              { label: "Crash reports", numeric: true, cell: ([, reports]) => fmtInt(reports) },
              { label: "Relative count", cell: ([, reports]) => <Bar share={reports / max} /> },
            ]}
            rows={daily}
            rowKey={([day]) => day}
            empty="No crash reports match these filters."
          />
        </Panel>
      ) : null}
      <Panel
        title="Hourly error tags"
        caption="Counters from hourly reports, shown separately. A crash can appear in both sources."
      >
        <Table
          columns={[
            { label: "Tag", cell: (row) => <span className="font-mono">{row.tag}</span> },
            { label: "Channel", cell: (row) => channelName(row.bucket) },
            { label: "Count", numeric: true, cell: (row) => fmtInt(row.totalCount) },
            {
              label: "Installations affected",
              numeric: true,
              cell: (row) => fmtInt(row.affectedHosts),
            },
          ]}
          rows={errors}
          rowKey={(row) => `${row.bucket}:${row.tag}`}
          empty="No hourly errors match these filters."
        />
      </Panel>
    </>
  );
}
