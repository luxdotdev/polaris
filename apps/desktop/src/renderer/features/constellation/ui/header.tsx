/**
 * The tab's header (DESIGN.md, Header): the mark, the name, "led by this session · running",
 * the progress strip, Stats, and the next thing that needs you as a chip (tab jumps to it).
 */
import {
  cn,
  Input,
  Kbd,
  PixelHandIcon,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@polaris/ui";
import type { RefObject } from "react";
import type { AttentionItem, ConstellationRecord, Filter, Rail, Segment } from "../model/index.ts";
import { StatsPopover } from "./stats.tsx";
import { ConstellationPicker, type PickerProps } from "./picker.tsx";
import { ConstellationMark } from "./glyphs.tsx";
import { ProgressStrip } from "./strip.tsx";

export interface HeaderProps {
  readonly record: ConstellationRecord;
  readonly segments: ReadonlyArray<Segment>;
  readonly top: AttentionItem | null;
  readonly onJump: (item: AttentionItem) => void;
  readonly hostKey: string;
  readonly statsOpen: boolean;
  readonly onStatsOpen: (open: boolean) => void;
  /** "led by this session" when the Lead's own view, else "led by {title}". */
  readonly ledBy: string;
  /** The selector at the row's end; it hides itself with a single Constellation. */
  readonly picker: Omit<PickerProps, "shownId">;
  /** The progress strip and Stats, from the tab's body view (`progressShown`). */
  readonly progress: boolean;
}

export const Header = (props: HeaderProps) => {
  const { record, segments, top, onJump, ledBy } = props;
  const c = record.constellation;
  const empty = !props.progress;
  const state = `${ledBy} · ${c.state}${c.tasks.length >= 100 ? ` · ${c.tasks.length} tasks` : ""}`;

  return (
    <div
      className="flex min-h-12 shrink-0 flex-wrap items-center gap-x-3 gap-y-2 px-4 pt-3 pb-2"
      data-testid="constellation-header"
    >
      {/* One row at any width: the state truncates first (never away), then the name; both show in full on hover. */}
      <span
        className="flex min-w-0 basis-full items-center gap-3"
        data-testid="constellation-title"
      >
        <ConstellationMark />
        <Tooltip>
          <TooltipTrigger asChild>
            <h2 className="text-heading-sm text-text-strong min-w-12 shrink truncate">{c.name}</h2>
          </TooltipTrigger>
          <TooltipContent>{c.name}</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <span
              className="text-body text-text-subtle min-w-16 shrink-[20] truncate"
              data-testid="constellation-state"
            >
              {state}
            </span>
          </TooltipTrigger>
          <TooltipContent>{state}</TooltipContent>
        </Tooltip>
        {empty ? null : <ProgressStrip segments={segments} />}
        <span className="ml-auto flex shrink-0 items-center gap-3">
          {empty ? null : (
            <StatsPopover
              hostKey={props.hostKey}
              record={record}
              open={props.statsOpen}
              onOpenChange={props.onStatsOpen}
            />
          )}
          <ConstellationPicker {...props.picker} shownId={c.id} />
        </span>
      </span>
      {top === null ? null : (
        <span className="flex basis-full justify-end">
          <button
            type="button"
            onClick={() => onJump(top)}
            className="bg-needs-you-fill text-needs-you-text text-caption rounded-control flex h-7 max-w-full min-w-0 cursor-default items-center gap-1.5 px-2.5 font-medium"
            data-testid="constellation-attention"
          >
            <PixelHandIcon size={12} className="text-needs-you shrink-0" />
            <span className="truncate">{top.text}</span>
            <Kbd variant="plain" className="text-needs-you-text/70">
              tab
            </Kbd>
          </button>
        </span>
      )}
    </div>
  );
};

const FILTERS: ReadonlyArray<readonly [Filter, string, string]> = [
  ["all", "All", "text-text-subtle"],
  ["needs-you", "Needs you", "text-needs-you-text"],
  ["review", "In review", "text-text-subtle"],
  ["working", "Working", "text-text-subtle"],
  ["done", "Done", "text-accepted-text"],
];

/** Large Constellations: filter chips with counts in their state colour, and "Filter tasks /". */
export const Filters = ({
  rail,
  filter,
  query,
  onFilter,
  onQuery,
  inputRef,
}: {
  readonly rail: Rail;
  readonly filter: Filter;
  readonly query: string;
  readonly onFilter: (f: Filter) => void;
  readonly onQuery: (q: string) => void;
  readonly inputRef: RefObject<HTMLInputElement | null>;
}) => (
  <div
    className="flex shrink-0 items-center gap-1 overflow-hidden px-4 pb-2"
    role="toolbar"
    aria-label="Filter tasks"
  >
    {FILTERS.map(([value, label, tone]) => (
      <button
        key={value}
        type="button"
        aria-pressed={filter === value}
        onClick={() => onFilter(value)}
        className={cn(
          "text-label rounded-control flex h-7 shrink-0 cursor-default items-center gap-1.5 px-2 whitespace-nowrap",
          filter === value
            ? "bg-fill-selected text-text-strong"
            : "text-text-default hover:bg-fill-hover"
        )}
      >
        {label}
        <span className={cn("tabular", tone)}>{rail.counts[value]}</span>
      </button>
    ))}
    <span className="flex-1" />
    <div className="relative w-44 min-w-24 shrink">
      <Input
        ref={inputRef}
        value={query}
        onChange={(e) => onQuery(e.target.value)}
        placeholder="Filter tasks"
        aria-label="Filter tasks"
        className="h-7 pr-7"
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            onQuery("");
            e.currentTarget.blur();
          }
        }}
      />
      <Kbd variant="plain" className="absolute top-1.5 right-2">
        /
      </Kbd>
    </div>
  </div>
);

/** The foot row: move, focus, fold, next that needs you, and the row's own key. */
/** A row's own keys, each a keycap and what it does. */
export type RowKeys = ReadonlyArray<readonly [key: string, label: string]>;

export const KeyHints = ({
  last,
  loops = false,
  enter = "focus",
}: {
  readonly last: RowKeys;
  /** What ↵ does: a Navigator's opens the Task's Logbook. */
  readonly enter?: string;
  /** The rail has a Loop: `[` and `]` step its Rounds. */
  readonly loops?: boolean;
}) => (
  // One line in a narrow panel: fold and tab give way first, nothing wraps.
  <div className="text-caption text-text-subtle border-hairline flex h-9 shrink-0 items-center gap-5 overflow-hidden border-t px-4 whitespace-nowrap *:shrink-0">
    <span>
      <Kbd variant="plain">↑↓</Kbd> move
    </span>
    <span>
      <Kbd variant="plain">↵</Kbd> {enter}
    </span>
    <span className="@max-[24rem]:hidden">
      <Kbd variant="plain">← →</Kbd> fold
    </span>
    <span className="@max-[33rem]:hidden">
      <Kbd variant="plain">tab</Kbd> next that needs you
    </span>
    {last.map(([key, label]) => (
      <span key={key}>
        <Kbd variant="plain">{key}</Kbd> {label}
      </span>
    ))}
    {loops ? (
      <span className="@max-[40rem]:hidden">
        <Kbd variant="plain">[ ]</Kbd> earlier or later round
      </span>
    ) : null}
  </div>
);
