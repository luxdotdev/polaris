/**
 * A Loop on the rail (DESIGN.md, Constellation → Loops; Paper "Polaris — Loops" L1–L5): its
 * header with the Round stepper, the exit condition's chip and last reading, the stop and
 * earlier-Round lines, and the well and return line its rows draw.
 */
import { hasClientCapability } from "../../bridge.ts";
import {
  Button,
  cn,
  type CssVars,
  DisclosureChevron,
  type Severity,
  SEVERITY_LABELS,
  SeverityBadge,
  SeverityGlyph,
} from "@polaris/ui";
import type { ReactNode } from "react";
import {
  type EndConfirm,
  type LeadDismissedList,
  type LoopAction,
  LoopLines,
  loopLinesOf,
  stopOf,
  type LoopReadingView,
  type LoopView,
  type ParentRow,
  type Pip,
  railX,
  type WellPart,
  LANE_MAX,
} from "../model/index.ts";
import { TaskGlyph } from "./glyphs.tsx";
import { IdLane, LaneSpacer } from "./lane.tsx";
import { useApp } from "../../../shell/hooks.ts";
import { useActsAsLead } from "./viewer.ts";
import { depthIndent, Rail } from "./rail.tsx";

export interface LoopHandlers {
  readonly onToggleGroup: (fold: string) => void;
  /** Shows Round `round` of the Loop `taskId` in its stepper. */
  readonly onRound: (taskId: string, round: number) => void;
  readonly onLoop: (taskId: string, action: LoopAction) => void;
  /** The End confirm open on the rail, kept outside the row so scrolling doesn't drop it. */
  readonly endConfirm: EndConfirm | null;
  readonly onConfirmEnd: (confirm: EndConfirm | null) => void;
}

export type { EndConfirm };

/** The loop glyph: an arc with its arrowhead, in `currentColor`. */
export const LoopGlyph = ({ className }: { readonly className?: string }) => (
  <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden className={cn("shrink-0", className)}>
    <path d="M9.6 4.2 A4 4 0 1 0 10 7" fill="none" stroke="currentColor" strokeWidth="1.4" />
    <path d="M10.2 1.6 V4.6 H7.2" fill="none" stroke="currentColor" strokeWidth="1.4" />
  </svg>
);

const PIP: Readonly<Record<Pip, string>> = {
  run: "bg-text-subtle",
  shown: "bg-text-strong",
  left: "border border-text-faint",
  skipped: "border border-dashed border-text-faint",
};

const Step = ({
  dir,
  disabled,
  onClick,
  label,
}: {
  readonly dir: "back" | "on";
  readonly disabled: boolean;
  readonly onClick: () => void;
  readonly label: string;
}) => (
  <button
    type="button"
    aria-label={label}
    disabled={disabled}
    onClick={onClick}
    className={cn(
      "grid size-4 cursor-default place-items-center rounded-[3px]",
      disabled ? "text-text-faint" : "text-text-subtle hover:bg-fill-hover hover:text-text-default"
    )}
  >
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
      <path
        d={dir === "back" ? "M6.5 3.5 L4 6 L6.5 8.5" : "M5 3.5 L7.5 6 L5 8.5"}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
      />
    </svg>
  </button>
);

/** Rounds the stepper has no pip for, past the ones it draws. */
const Elided = () => <span className="text-micro text-text-faint leading-none">…</span>;

/** "‹ Round 3 of 5 ●●●○○ ›": `[` and `]` step it too. */
const Stepper = ({ view, on }: { readonly view: LoopView; readonly on: LoopHandlers }) => (
  <span
    className="border-hairline rounded-control flex h-[22px] shrink-0 items-center gap-1.5 border px-1"
    data-testid="loop-stepper"
  >
    <Step
      dir="back"
      label="Earlier round"
      disabled={view.shown <= 1}
      onClick={() => on.onRound(view.taskId, view.shown - 1)}
    />
    <span className="text-caption text-text-strong tabular font-medium whitespace-nowrap">
      Round {view.shown} of {view.cap}
    </span>
    <span className="flex items-center gap-[3px]" aria-hidden data-testid="loop-pips">
      {view.elided.before ? <Elided /> : null}
      {view.pips.map((pip, n) => (
        <span key={n} className={cn("box-border size-1.5 rounded-full", PIP[pip])} />
      ))}
      {view.elided.after ? <Elided /> : null}
    </span>
    <Step
      dir="on"
      label="Later round"
      disabled={!view.earlier}
      onClick={() => on.onRound(view.taskId, view.shown + 1)}
    />
  </span>
);

/** The exit condition in its own words; ✓ once it held, "· not met" when it stopped short. */
const Chip = ({ view }: { readonly view: LoopView }) => (
  <span
    className="border-hairline rounded-control text-caption flex h-[22px] min-w-0 items-center gap-[5px] border px-[7px] whitespace-nowrap"
    data-testid="loop-condition"
  >
    {view.chip.met ? (
      <span className="text-accepted-text" aria-label="met">
        ✓
      </span>
    ) : null}
    {view.chip.parts.map((part) => (
      <span
        key={part.text}
        className={cn(
          "truncate",
          part.code === true ? "text-code-inline text-text-strong font-mono" : "text-text-default"
        )}
      >
        {part.text}
      </span>
    ))}
    {view.notMet ? <span className="text-text-subtle">· not met</span> : null}
  </span>
);

/** "▲ 1 High": a Severity with its count, as the Vulnerability count read it. */
export const SeverityCount = ({
  severity,
  count,
}: {
  readonly severity: Severity;
  readonly count: number;
}) => {
  const vars: CssVars = {
    "--severity-text": `var(--color-severity-${severity}-text)`,
    "--severity-fill": `var(--color-severity-${severity}-fill)`,
  };

  return (
    <span
      data-slot="severity-badge"
      data-severity={severity}
      className="rounded-control text-caption tabular inline-flex h-5 shrink-0 items-center gap-[5px] bg-(--severity-fill) px-1.5 font-medium text-(--severity-text)"
      style={vars}
    >
      <SeverityGlyph severity={severity} tone="text" />
      {count} {SEVERITY_LABELS[severity]}
    </span>
  );
};

const Reading = ({ reading }: { readonly reading: LoopReadingView | null }) => {
  if (reading === null)
    return <span className="text-caption text-text-faint">checked after each round</span>;

  if (reading.kind === "text")
    return (
      <span
        className={cn(
          "text-caption truncate",
          reading.failed ? "text-failed-text" : "text-text-subtle"
        )}
      >
        {reading.text}
      </span>
    );

  return (
    <span
      className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1"
      data-testid="loop-reading"
    >
      <span className="text-caption text-text-subtle">open</span>
      {reading.badges.map((b) => (
        <SeverityCount key={b.severity} severity={b.severity} count={b.count} />
      ))}
    </span>
  );
};

const ACTION_LABEL: Readonly<Record<LoopAction, string>> = {
  "raise-cap": "Raise cap",
  recheck: "Check again",
  end: "End loop",
};

const Actions = ({
  actions,
  onAction,
}: {
  readonly actions: ReadonlyArray<LoopAction>;
  readonly onAction: (action: LoopAction) => void;
}) => (
  <span className="flex shrink-0 items-center gap-1.5">
    {actions.map((action) =>
      action === "end" ? (
        <Button
          key={action}
          size="xs"
          variant="ghost"
          className="border-hairline text-text-default border"
          onClick={() => onAction(action)}
        >
          {ACTION_LABEL[action]}
        </Button>
      ) : (
        <Button key={action} size="xs" onClick={() => onAction(action)}>
          {ACTION_LABEL[action]}
        </Button>
      )
    )}
  </span>
);

/** End loop confirms in place: what ends and what keeps running. */
const ConfirmEnd = ({
  title,
  onEnd,
  onCancel,
}: {
  readonly title: string;
  readonly onEnd: () => void;
  readonly onCancel: () => void;
}) => (
  <span className="flex min-w-0 flex-1 items-center gap-2" data-testid="loop-end-confirm">
    <span className="text-caption text-text-default min-w-0 flex-1 truncate">
      End {title}? Running attempts finish; no new round starts.
    </span>
    <Button size="xs" variant="danger" onClick={onEnd}>
      End loop
    </Button>
    <Button size="xs" variant="ghost" onClick={onCancel}>
      Cancel
    </Button>
  </span>
);

const StateLane = ({ row }: { readonly row: ParentRow & { readonly loop: LoopView } }) => {
  const { state } = row.loop;

  if (state === null) return null;

  return (
    <span className="text-body flex min-w-[7.5rem] shrink-0 items-center justify-end gap-1.5 whitespace-nowrap @max-[26rem]:min-w-20">
      <span
        className={cn(
          state.tone === "accepted" && "text-accepted-text",
          state.tone === "needs-you" && "text-needs-you-text",
          state.tone === "faint" && "text-text-faint",
          state.tone === "neutral" && "text-text-default"
        )}
      >
        {state.word}
      </span>
      {state.detail === "" ? null : <span className="text-text-subtle">{state.detail}</span>}
    </span>
  );
};

const Line = ({ children }: { readonly children: ReactNode }) => (
  <div className="flex min-h-7 min-w-0 items-center gap-3">
    <LaneSpacer />
    <div className="flex min-w-0 flex-1 items-center gap-2">{children}</div>
  </div>
);

/** The other Constellation whose Lead dismissed it, by name while this Client knows it. */
const DismissedBy = ({ constellationId }: { readonly constellationId: string }) => {
  const name = useApp((s) => {
    for (const host of Object.values(s.constellations)) {
      const known = [...host.listed.values()].find((c) => c.id === constellationId);

      if (known !== undefined) return known.name;
    }

    return null;
  });

  return (
    <span className="text-text-subtle max-w-[40%] shrink-0 truncate" title={name ?? undefined}>
      {name === null ? "· by another constellation's lead" : `· by the lead of ${name}`}
    </span>
  );
};

/** What the Lead dismissed to reach the count (ADR 0146), in the lane under the reading. */
const LeadDismissed = ({ list }: { readonly list: LeadDismissedList }) => (
  <div className="flex min-w-0 gap-3">
    <LaneSpacer />
    <div className="flex min-w-0 flex-1 flex-col gap-0.5 py-0.5" data-testid="loop-lead-dismissed">
      <span className="text-caption text-text-subtle">
        {list.entries.some((e) => e.by !== undefined)
          ? "Dismissed by leads"
          : "Dismissed by the lead"}{" "}
        ·{" "}
        <span className="tabular" data-testid="loop-lead-dismissed-count">
          {list.entries.length + list.more}
        </span>
      </span>
      {list.entries.map((e) => (
        <span
          key={e.id}
          className="text-caption text-text-default flex min-w-0 items-center gap-1.5"
        >
          <SeverityBadge severity={e.severity} />
          <span className="text-text-subtle shrink-0 font-mono">{e.id}</span>
          <span className="shrink-0">{e.reason}</span>
          <span className="text-text-subtle min-w-0 truncate" title={e.note}>
            {e.note}
          </span>
          {e.by === undefined ? null : <DismissedBy constellationId={e.by} />}
          {e.reopened ? <span className="text-text-subtle shrink-0">· reopened by you</span> : null}
        </span>
      ))}
      {list.more > 0 ? (
        <span
          className="text-caption text-text-subtle flex flex-wrap items-center gap-x-1.5"
          data-testid="loop-lead-dismissed-more"
        >
          <span>
            and <span className="tabular">{list.more}</span> more
          </span>
          {list.leftOut.bySeverity.map((s) => (
            <SeverityCount key={s.severity} severity={s.severity} count={s.count} />
          ))}
          {list.leftOut.unknown === 0 || list.leftOut.bySeverity.length === 0 ? null : (
            <span>
              <span className="tabular">{list.leftOut.unknown}</span> of unknown severity
            </span>
          )}
          <span>· the full list is in Vulnerabilities</span>
        </span>
      ) : null}
    </div>
    <span className="w-6 shrink-0" />
  </div>
);

const Aside = ({ text }: { readonly text: string | null }) =>
  text === null ? null : (
    <span className="text-caption text-text-subtle min-w-0 shrink-[99999] truncate" title={text}>
      {text}
    </span>
  );

/** The line under the reading: why it stopped, or an earlier Round's span and the way back. */
const Note = ({
  note,
  back,
  round = 0,
}: {
  readonly note: string | null;
  readonly back: (() => void) | null;
  readonly round?: number;
}) =>
  note === null ? null : (
    <Line>
      <span className="text-caption text-text-subtle min-w-0 flex-1 truncate">{note}</span>
      {back === null ? null : (
        <Button
          size="xs"
          variant="ghost"
          className="border-hairline text-text-default border"
          onClick={back}
        >
          Back to round {round}
        </Button>
      )}
      <span className="w-6 shrink-0" />
    </Line>
  );

/** A Loop's header row: its title line, then the stepper and chip, the reading, and its note. */
export const LoopRowView = ({
  row,
  on,
  step,
  tally,
  actions = true,
}: {
  readonly row: ParentRow & { readonly loop: LoopView };
  readonly on: LoopHandlers;
  readonly step: number;
  /** End loop, Raise cap and Check again; Mission Control's drill-in leaves them to the tab. */
  readonly actions?: boolean;
  /** The leaves' tally for the state lane while the Loop runs. */
  readonly tally: ReactNode;
}) => {
  const lead = useActsAsLead();
  const { loop: view, task } = row;

  const lines = loopLinesOf({
    view,
    lead,
    actions: actions && hasClientCapability("localHostRpcs"),
    confirm: on.endConfirm,
  });

  const act = (action: LoopAction) =>
    action === "end" ? on.onConfirmEnd(stopOf(view)) : on.onLoop(view.taskId, action);

  return (
    <div
      className="flex w-full items-stretch pt-1 pr-3 pb-1 pl-3 @max-[26rem]:pr-1.5"
      data-parent={task.id}
      data-loop={view.status}
    >
      <Rail
        tree={row.tree}
        step={step}
        accepted={view.status === "exited"}
        trail={
          <button
            type="button"
            aria-expanded={row.open}
            aria-label={`${row.open ? "Fold" : "Open"} ${task.id}`}
            onClick={() => on.onToggleGroup(row.fold)}
            className="grid cursor-default place-items-center"
          >
            <DisclosureChevron open={row.open} className="text-text-subtle" />
          </button>
        }
      >
        <TaskGlyph glyph={row.glyph} harness={null} />
      </Rail>
      <div className="flex min-w-0 flex-1 flex-col" style={depthIndent(row.tree.depth)}>
        <div className="flex min-h-7 min-w-0 items-center gap-3">
          <IdLane
            id={task.id}
            max={LANE_MAX.tab}
            className={row.glyph === "needs-you" ? "text-needs-you-text" : "text-text-subtle"}
          />
          <span className="text-body text-text-strong flex min-w-24 flex-1 items-center gap-1.5 @max-[26rem]:min-w-10">
            <LoopGlyph className="text-text-subtle" />
            <span className="truncate">{task.title}</span>
          </span>
          {view.state === null ? tally : <StateLane row={row} />}
          <span className="w-6 shrink-0" />
        </div>
        <Line>
          <Stepper view={view} on={on} />
          <Chip view={view} />
        </Line>
        <Line>
          <Reading reading={view.reading} />
          <span className="flex-1" />
          {LoopLines.$is("Acting")(lines) ? (
            <Actions actions={lines.actions} onAction={act} />
          ) : (
            <Aside text={lines.aside} />
          )}
          <span className="w-6 shrink-0" />
        </Line>
        {view.leadDismissed === null ? null : <LeadDismissed list={view.leadDismissed} />}
        {LoopLines.$match(lines, {
          ConfirmingEnd: () => (
            <Line>
              <ConfirmEnd
                title={task.title}
                onEnd={() => {
                  on.onConfirmEnd(null);
                  on.onLoop(view.taskId, "end");
                }}
                onCancel={() => on.onConfirmEnd(null)}
              />
              <span className="w-6 shrink-0" />
            </Line>
          ),
          Acting: ({ note }) => <Note note={note} back={null} />,
          Reading: ({ note, back }) => (
            <Note
              note={note}
              back={back ? () => on.onRound(view.taskId, view.round) : null}
              round={view.round}
            />
          ),
        })}
      </div>
    </div>
  );
};

/** The row's inset into the tab (its `pl-3`), where the rail's x is measured from. */
const INSET = 12;

/** The return line's lane: the rail column's right edge. */
const RETURN_X = INSET + 54;

/** The glyph's centre from a row's top, as the rail draws it. */
const MID = 14;

const STROKE = "stroke-text-strong/22";

/** Its part of the line that runs from the Loop's last child back up to its first. */
const ReturnLine = ({ part }: { readonly part: WellPart["line"] }) => {
  if (part === "none") return null;

  if (part === "through")
    return (
      <span
        className={cn("bg-text-strong/22 absolute inset-y-0 w-[1.5px]")}
        style={{ left: RETURN_X }}
      />
    );

  const start = part === "start";

  return (
    <svg
      aria-hidden
      className="pointer-events-none absolute"
      style={{ left: RETURN_X - 8, top: start ? MID - 5 : 0, overflow: "visible" }}
      width="10"
      height={MID + 5}
    >
      {start ? (
        <>
          <path
            d={`M1 5 H3 Q8.75 5 8.75 10 V${MID + 600}`}
            fill="none"
            className={STROKE}
            strokeWidth="1.5"
          />
          <path d="M3.5 2 L0.5 5 L3.5 8" fill="none" className={STROKE} strokeWidth="1.5" />
        </>
      ) : (
        <path
          d={`M8.75 0 V${MID - 5} Q8.75 ${MID} 3 ${MID} H1`}
          fill="none"
          className={STROKE}
          strokeWidth="1.5"
        />
      )}
    </svg>
  );
};

/**
 * The well behind a Loop's rows (`surface` at 2%, a hairline): a row draws its slice, the
 * Loop's row the top, its last row the bottom, and its part of the return line.
 */
export const LoopWell = ({ part, step }: { readonly part: WellPart; readonly step: number }) => (
  <span
    aria-hidden
    className="pointer-events-none absolute inset-0 -z-10 overflow-hidden"
    data-well={part.loop}
  >
    <span
      className={cn(
        "border-hairline bg-text-strong/[0.02] absolute inset-y-0 right-0 border-x",
        part.top && "rounded-t-row top-0.5 border-t",
        part.bottom && "rounded-b-row bottom-0.5 border-b"
      )}
      style={{ left: INSET + railX(part.depth, step) - 6 }}
    />
    <ReturnLine part={part.line} />
  </span>
);
