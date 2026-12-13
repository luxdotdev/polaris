/**
 * The header's Stats popover (charts, ENG-470) and the completion summary card, both from
 * `constellation.stats` (spec §9). Asked when shown; "not recorded" values say why.
 */
import {
  Button,
  InstrumentCard,
  InstrumentPopoverContent,
  Popover,
  PopoverTrigger,
  SegmentedControl,
} from "@polaris/ui";
import { completionHeadline, completionTally, statsCoverage } from "../model/stats.ts";
import { type Measure, statsPanel } from "../model/statsPanel.ts";
import { clock } from "../model/copy.ts";
import type { ConstellationStatsView } from "../../../../shared/api.ts";
import type { ConstellationRecord } from "../model/index.ts";
import { shownStats, StatsView } from "../model/statsView.ts";
import { type Stats, useConstellationStats } from "../useStats.ts";
import { ConstellationMark } from "./glyphs.tsx";
import {
  Lead,
  leadHarness,
  Review,
  SpendHeadline,
  SpendWell,
  Well,
  Workers,
  WorkWell,
} from "./statsCharts.tsx";
import { useState } from "react";

/** The wells' place while there are no stats to show: reading, or why they couldn't be read. */
const Waiting = ({ view }: { readonly view: StatsView }) => (
  <p className="text-body text-text-subtle py-6 text-center">
    {StatsView.$match(view, {
      Reading: () => "Reading the constellation's history…",
      Ready: () => "Reading the constellation's history…",
      Failed: ({ error }) => `Couldn't read stats: ${error.message}`,
    })}
  </p>
);

const titleOf = (record: ConstellationRecord) => (taskId: string) =>
  record.constellation.tasks.find((t) => t.id === taskId)?.title ?? taskId;

const MEASURES = [
  { value: "cost", label: "Cost" },
  { value: "tokens", label: "Tokens" },
] as const;

/** The footer: when the shown stats were read, whether newer ones are coming, and Retry. */
const footerOf = ({ view, retry }: Stats) => {
  const shown = shownStats(view);
  const asOf = shown === null ? null : `As of ${clock(shown.stats.asOf)}`;

  return StatsView.$match(view, {
    Reading: () => undefined,
    Ready: ({ refreshing }) => ({ status: refreshing ? `${asOf} · refreshing` : asOf }),
    Failed: ({ error }) => ({
      status: asOf === null ? null : `${asOf} · Couldn't refresh stats: ${error.message}`,
      action: (
        <Button size="xs" variant="ghost" onClick={retry}>
          Retry
        </Button>
      ),
    }),
  });
};

const Notes = ({ view }: { readonly view: ConstellationStatsView }) => {
  const notes = statsCoverage(view);

  return notes.length === 0 ? null : (
    <div className="border-hairline flex flex-col gap-1 border-t border-dashed px-3.5 py-2.5">
      {notes.map((note) => (
        <p key={note} className="text-caption text-text-subtle">
          {note}
        </p>
      ))}
    </div>
  );
};

export const StatsPopover = ({
  hostKey,
  record,
  open,
  onOpenChange,
}: {
  readonly hostKey: string;
  readonly record: ConstellationRecord;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) => {
  const c = record.constellation;
  const stats = useConstellationStats(hostKey, c.id, c.revision, open);
  const [asked, setAsked] = useState<Measure>("cost");
  const shown = shownStats(stats.view);
  const panel = shown === null ? null : statsPanel(shown, titleOf(record), asked);

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <Button size="xs" variant="ghost" data-testid="constellation-stats">
          Stats
        </Button>
      </PopoverTrigger>
      <InstrumentPopoverContent
        align="end"
        data-testid="stats-popover"
        header={{
          mark: <ConstellationMark size={14} />,
          title: c.name,
          control:
            panel === null ? undefined : (
              <SegmentedControl
                variant="well"
                aria-label="Measure spend in"
                value={panel.measure}
                onValueChange={setAsked}
                options={MEASURES.map((m) => ({
                  ...m,
                  disabled: m.value === "cost" && !panel.priced,
                }))}
              />
            ),
        }}
        wells={
          shown === null || panel === null
            ? [<Waiting key="waiting" view={stats.view} />]
            : [
                <SpendWell key="spend" panel={panel} />,
                <WorkWell key="work" panel={panel}>
                  <Notes view={shown} />
                </WorkWell>,
              ]
        }
        footer={footerOf(stats)}
      />
    </Popover>
  );
};

/**
 * Shown at the top of a completed Constellation's rail, scrolling with its tasks: the popover's
 * instrument at rest, cost as its hero, the wells side by side when the tab is wide.
 */
export const CompletionCard = ({
  hostKey,
  record,
}: {
  readonly hostKey: string;
  readonly record: ConstellationRecord;
}) => {
  const c = record.constellation;
  const stats = useConstellationStats(hostKey, c.id, c.revision, true);
  const shown = shownStats(stats.view);
  const panel = shown === null ? null : statsPanel(shown, titleOf(record));

  return (
    <InstrumentCard
      aria-label={`Constellation ${c.state}`}
      data-testid="completion-card"
      className="mx-3 w-auto shrink-0"
      columns
      header={{
        mark: <ConstellationMark size={14} />,
        title: `Constellation ${c.state}`,
        state: completionHeadline(completionTally(c.tasks, record.projections)),
      }}
      wells={
        shown === null || panel === null
          ? [<Waiting key="waiting" view={stats.view} />]
          : [
              <Well key="spend" testId="completion-spend">
                <SpendHeadline panel={panel} />
                <Review review={panel.review} />
              </Well>,
              <Well key="work" testId="completion-work">
                <Workers workers={panel.workers} />
                <Lead lead={panel.lead} harness={leadHarness(panel)} />
                <Notes view={shown} />
              </Well>,
            ]
      }
      footer={footerOf(stats)}
    />
  );
};
