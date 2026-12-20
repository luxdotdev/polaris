/**
 * The roster's Subagents as rows (`model/subagents.ts`), shared by the composer's moons
 * popover and the conversation's "Waiting on" hover: the moon (working while it works), agent
 * type, task, status and elapsed time. Each row opens the Subagent in Output's Subagent tab.
 */
import { Celestial, type Harness, Kicker, subagentMoon } from "@polaris/ui";
import { Predicate } from "effect";
import { useElapsed } from "../hooks.ts";
import { formatElapsed } from "../model/format.ts";
import type { RosterRow } from "../model/subagents.ts";
import { SubagentClock, subagentClockOf, subagentLiveOf } from "./subagentLive.ts";

/**
 * A Subagent's moon: its place among its Turn's Subagents; still once it has ended. Pass a Polaris
 * Subagent's own Harness (`subagentHarness`), so the mix of models shows (ADR 0143).
 */
export const SubagentMoon = ({
  index,
  working,
  harness,
  className,
}: {
  readonly index: number;
  readonly working: boolean;
  readonly harness: Harness | null;
  readonly className?: string;
}) =>
  harness === null ? null : (
    <Celestial
      body={subagentMoon(index)}
      harness={harness}
      size={16}
      working={working}
      dormant={!working}
      className={className}
    />
  );

/** How long it has run, ticking only while its clock runs; how long it took once ended. */
export const SubagentElapsed = ({
  startedAt,
  clock,
}: {
  readonly startedAt: string;
  readonly clock: SubagentClock;
}) => {
  const running = useElapsed(startedAt, Predicate.isTagged(clock, "Running"));

  const ms = SubagentClock.$match(clock, {
    Ended: ({ endedAt }) => Date.parse(endedAt) - Date.parse(startedAt),
    Running: () => running,
    Still: () => running,
    None: () => Number.NaN,
  });

  return (
    <span className="text-caption text-text-subtle tabular shrink-0">
      {Number.isNaN(ms) ? "" : formatElapsed(ms)}
    </span>
  );
};

export interface SubagentRowsProps {
  readonly rows: ReadonlyArray<RosterRow>;
  readonly harness: Harness | null;
  /** Why the session's Host is away; null when connected. */
  readonly away: string | null;
  readonly onOpen: (subagentId: string) => void;
}

/** A row's moon, agent type, task, status and elapsed time; ↓'s list draws the same. */
export const SubagentRowBody = ({
  row,
  harness,
  away,
}: {
  readonly row: RosterRow;
  readonly harness: Harness | null;
  readonly away: string | null;
}) => {
  // Only whether it works matters to the moon and clock, not how it ended.
  const status = row.working ? "working" : "completed";
  const live = subagentLiveOf({ status, ownWorking: false, feed: undefined, away });

  return (
    <>
      <SubagentMoon
        index={row.index}
        working={Predicate.isTagged(live, "Working")}
        harness={row.harness ?? harness}
      />
      <span className="text-label text-text-strong shrink-0">{row.agent}</span>
      <span className="text-body text-text-default min-w-0 flex-1 truncate">{row.task}</span>
      <span className="text-caption text-text-subtle max-w-[40%] shrink-0 truncate">
        {row.status}
      </span>
      <SubagentElapsed startedAt={row.startedAt} clock={subagentClockOf(live, row.endedAt)} />
    </>
  );
};

/** The rows, each a button that opens its Subagent. */
export const SubagentRows = ({ rows, harness, away, onOpen }: SubagentRowsProps) => (
  <ul className="flex flex-col" data-testid="subagent-rows">
    {rows.map((row) => (
      <li key={row.id}>
        <button
          type="button"
          onClick={() => onOpen(row.id)}
          data-testid="subagent-row"
          data-subagent={row.id}
          aria-label={`Open ${row.agent}: ${row.task}`}
          className="h-row gap-row-x hover:bg-fill-hover flex w-full min-w-0 cursor-default items-center rounded-full px-3 text-left"
        >
          <SubagentRowBody row={row} harness={harness} away={away} />
        </button>
      </li>
    ))}
  </ul>
);

/** The mono kicker over a roster list: "SUBAGENTS · 2 WORKING · 1 FINISHED". */
export const RosterKicker = ({ parts }: { readonly parts: ReadonlyArray<string> }) => (
  <Kicker parts={parts} className="block px-3 pt-2 pb-1.5" />
);
