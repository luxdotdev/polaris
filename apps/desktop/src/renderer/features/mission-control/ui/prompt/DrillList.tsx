/**
 * The drill-in's list (DESIGN.md, Mission Control: Drill-in; MC4-C2): the progress strip, then
 * the Constellation tab's own rail rows (groups, nested parents, a Loop's well with its stepper,
 * exit condition and open Severity), each an option the prompt's keys move through.
 */
import { cn } from "@polaris/ui";
import { type MouseEvent, useMemo } from "react";
import {
  LANE_MAX,
  laneWidth,
  type RailRow,
  railStep,
  segments,
  type TaskRow,
} from "../../../constellation/model/index.ts";
import { laneStyle } from "../../../constellation/ui/lane.tsx";
import { LoopWell } from "../../../constellation/ui/loop.tsx";
import { type RowHandlers, RowView } from "../../../constellation/ui/rows.tsx";
import { ProgressStrip } from "../../../constellation/ui/strip.tsx";
import { acceptedLine } from "../../constellation/index.ts";
import { Footer } from "../chrome.tsx";
import { DRILL_COPY, DRILL_GONE, drillKeyHints, insideKeyHints } from "./copy.ts";
import { type DrillRow, isDrillRow } from "./drill.ts";
import type { DrillView } from "./hooks.ts";
import { numberOf } from "./keys.ts";
import type { DrillKind } from "./state.ts";

/** Rail keys hold spaces and colons; options get short stable DOM ids. */
const domIds = new Map<string, string>();

export const drillDomId = (key: string) => {
  let id = domIds.get(key);

  if (id === undefined) {
    id = `mc-drill-${domIds.size + 1}`;
    domIds.set(key, id);
  }

  return id;
};

const counted = (tasks: ReadonlyArray<TaskRow>) => {
  const live = tasks.filter((t) => t.projection.state !== "canceled");

  return acceptedLine(live.filter((t) => t.projection.state === "done").length, live.length);
};

export interface DrillListProps {
  readonly drill: DrillView;
  readonly focusedId: string | null;
  readonly numbered: boolean;
  readonly handlers: RowHandlers;
  readonly onHover: (id: string) => void;
  readonly onPick: (row: DrillRow) => void;
  readonly onPointerMove: () => void;
  readonly onScroll: () => void;
}

interface OptionProps extends Pick<DrillListProps, "handlers" | "onHover" | "onPick"> {
  readonly row: RailRow;
  readonly drill: DrillView;
  readonly focused: boolean;
  readonly number: number | null;
  readonly step: number;
}

/** The prompt keeps focus: a press never moves it, and a row's own buttons still click. */
const keepFocus = (event: MouseEvent) => event.preventDefault();

const Option = ({ row, drill, focused, number, step, handlers, onHover, onPick }: OptionProps) => {
  const well = drill.wells.get(row.key);
  const wellView = well === undefined ? null : <LoopWell part={well} step={step} />;
  const body = <RowView row={row} on={handlers} large={drill.large} step={step} actions={false} />;

  if (!isDrillRow(row))
    return (
      <div
        role="presentation"
        className="rounded-row relative"
        data-row-id={row.key}
        onMouseDown={keepFocus}
      >
        {wellView}
        {body}
      </div>
    );

  return (
    <div
      id={drillDomId(row.key)}
      role="option"
      aria-selected={focused}
      tabIndex={-1}
      data-testid="mission-control-drill-row"
      data-row-id={row.key}
      onPointerEnter={() => onHover(row.key)}
      onMouseDown={(event) => {
        keepFocus(event);

        if (event.button !== 0) return;

        if (event.target instanceof Element && event.target.closest("button") !== null) return;
        onPick(row);
      }}
      // The tab's translucent fill, so a Loop's well and return line show through.
      className={cn("rounded-row relative", focused && "bg-fill-selected/60")}
    >
      {wellView}
      {number === null ? null : (
        <span
          className="text-text-subtle pointer-events-none absolute top-[7px] left-1 font-mono text-[11px] leading-[14px]"
          aria-hidden
          data-drill-number
        >
          {number}
        </span>
      )}
      {body}
    </div>
  );
};

export const DrillList = ({
  drill,
  focusedId,
  numbered,
  handlers,
  onHover,
  onPick,
  onPointerMove,
  onScroll,
}: DrillListProps) => {
  const strip = useMemo(() => segments(drill.tasks), [drill.tasks]);
  const step = railStep(drill.depth);

  return (
    <div className="@container flex min-h-0 flex-1 flex-col">
      {drill.flat ? null : (
        <div className="px-panel flex shrink-0 items-center gap-3 pt-2.5 pb-1.5">
          <ProgressStrip segments={strip} />
          <span className="text-text-subtle shrink-0 font-mono text-[11px] leading-[14px]">
            {counted(drill.tasks)}
          </span>
        </div>
      )}
      <div
        id="mission-control-list"
        role="listbox"
        aria-label={DRILL_COPY.listLabel}
        onPointerMove={onPointerMove}
        onScroll={onScroll}
        style={laneStyle(laneWidth(drill.ids, LANE_MAX.tab))}
        // At 440px a Loop's Severity badges and a group's tally wrap rather than overlap or clip.
        className="px-gap flex min-h-0 flex-col overflow-y-auto pt-1 pb-2.5 [&_[data-testid=group-tally]]:flex-wrap [&_[data-testid=loop-reading]]:flex-wrap [&_[data-testid=loop-reading]]:gap-y-1 [&_[data-testid=loop-reading]]:py-1"
      >
        {drill.rows.length === 0 ? (
          <div className="text-caption text-text-subtle px-row-x py-3">{DRILL_COPY.noMatch}</div>
        ) : (
          drill.rows.map((row) => (
            <Option
              key={row.key}
              row={row}
              drill={drill}
              focused={row.key === focusedId}
              number={numbered ? numberOf(drill.focusIds, row.key) : null}
              step={step}
              handlers={handlers}
              onHover={onHover}
              onPick={onPick}
            />
          ))
        )}
      </div>
    </div>
  );
};

/** The list once what was drilled into has left the store. */
export const DrillGone = ({ kind }: { readonly kind: DrillKind }) => (
  <div className="px-gap pt-1">
    <div role="status" className="text-caption text-text-subtle px-row-x py-3">
      {DRILL_GONE[kind]}
    </div>
  </div>
);

const NO_PREFIXES: ReadonlyArray<readonly [string, string]> = [];

/** The footer while drilled in: that level's keys, no prefixes (they don't apply there). */
export const DrillFooter = ({ kind }: { readonly kind: DrillKind }) => (
  <Footer keys={kind === "lead" ? drillKeyHints() : insideKeyHints(kind)} prefixes={NO_PREFIXES} />
);
