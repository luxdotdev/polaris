/**
 * The list: rows under headings (the empty query's sections, or what Tab looked inside), or a
 * query's results. Each row has the focus diamond,
 * its glyph, the title, where it lives and its meta lane; a Lead nests its needs-you workers.
 */
import type { SessionId } from "@polaris/protocol";
import { BranchIcon, Celestial, cn, sessionCelestial, SeverityGlyph } from "@polaris/ui";
import type { ReactNode } from "react";
import { modKey } from "../../../../shared/chord.ts";
import { useApp } from "../../../shell/hooks.ts";
import { matchSpans } from "../model/ranking.ts";
import type { MissionItem, ReviewItem } from "../model/types.ts";
import { PullGlyph } from "../../pulls/ui/glyphs.tsx";
import { metaTone, rowDetail, rowMeta, WORKER_ASK } from "./copy.ts";
import { HOST_PLACE, SCHEDULE_PLACE, WORKSPACE_PLACE } from "./items.ts";
import type { ListGroup, Row } from "./rows.ts";

const SessionMark = ({
  hostKey,
  sessionId,
  lead,
}: {
  readonly hostKey: string;
  readonly sessionId: SessionId;
  readonly lead: boolean;
}) => {
  const entry = useApp((s) => s.hostModels[hostKey]?.sessions.get(sessionId));

  if (entry === undefined) return <span className="size-4 shrink-0" />;
  const { session } = entry;

  return (
    <Celestial
      body={sessionCelestial(session.celestial, lead)}
      harness={session.harness}
      size={16}
      working={session.state === "working"}
      dormant={session.state === "dormant"}
    />
  );
};

const placeGlyph = (item: Extract<MissionItem, { kind: "place" }>) => {
  if (item.placeId === HOST_PLACE) return "@";

  if (item.placeId.startsWith(`${WORKSPACE_PLACE}:`)) return "#";

  if (item.placeId.startsWith(`${SCHEDULE_PLACE}:`)) return "◷";

  return "›";
};

const FILE_GLYPH = "≡";

const GLYPH: Partial<Record<MissionItem["kind"], string>> = {
  action: ">",
  "dead-end": "+",
  turn: "↳",
  "changed-file": FILE_GLYPH,
};

const DESKTOP_ONLY_GLYPH = { terminal: ">_", editor: "{}" } as const;

const glyphOf = (item: MissionItem) => {
  if (item.kind === "place") return placeGlyph(item);

  return item.kind === "desktop-only" ? DESKTOP_ONLY_GLYPH[item.feature] : "";
};

const reviewMark = (target: ReviewItem["target"]): ReactNode => {
  if (target.kind === "pull") return <PullGlyph />;

  return target.kind === "finding" ? (
    <SeverityGlyph severity={target.severity} tone="text" />
  ) : (
    FILE_GLYPH
  );
};

const glyphNode = (item: MissionItem): ReactNode => {
  if (item.kind === "review") return reviewMark(item.target);

  return item.kind === "worktree" ? <BranchIcon size={14} /> : (GLYPH[item.kind] ?? glyphOf(item));
};

const Mark = ({ item }: { readonly item: MissionItem }) => {
  if (item.kind === "session" || item.kind === "lead") {
    return (
      <SessionMark hostKey={item.hostKey} sessionId={item.sessionId} lead={item.kind === "lead"} />
    );
  }

  return (
    <span className="text-text-subtle flex size-4 shrink-0 items-center justify-center font-mono text-[12px] leading-4">
      {glyphNode(item)}
    </span>
  );
};

/** The title with the query's words in strong. */
const Title = ({ text, query }: { readonly text: string; readonly query: string }) => {
  const parts: Array<ReactNode> = [];
  let from = 0;

  for (const [start, end] of matchSpans(query, text)) {
    parts.push(text.slice(from, start));
    parts.push(
      <b key={start} className="text-text-strong font-medium">
        {text.slice(start, end)}
      </b>
    );
    from = end;
  }

  parts.push(text.slice(from));

  return <>{parts}</>;
};

const TONE = {
  "needs-you": "text-needs-you-text",
  failed: "text-failed-text",
  subtle: "text-text-subtle",
} as const;

interface RowProps {
  readonly row: Row;
  readonly focused: boolean;
  /** ⌘1–9's number while ⌘ is held, in the focus lane. */
  readonly number: number | null;
  readonly query: string;
  readonly now: number;
  readonly onHover: (id: string) => void;
  readonly onOpen: (row: Row, review: boolean) => void;
}

const RowView = ({ row, focused, number, query, now, onHover, onOpen }: RowProps) => {
  const { item, worker } = row;
  const title = worker?.title ?? item.title;
  const detail = worker === undefined ? rowDetail(item) : "";
  const meta = worker === undefined ? rowMeta(item, now) : WORKER_ASK[worker.ask];
  const tone = worker === undefined ? metaTone(item) : "needs-you";

  return (
    <div
      id={row.domId}
      role="option"
      aria-selected={focused}
      tabIndex={-1}
      data-testid="mission-control-row"
      data-row-id={row.id}
      onPointerEnter={() => onHover(row.id)}
      // The prompt keeps focus: a press must not move it.
      onMouseDown={(event) => {
        event.preventDefault();

        if (event.button === 0) onOpen(row, modKey(event));
      }}
      className={cn(
        "h-row gap-gap rounded-row px-row-x flex shrink-0 cursor-default items-center",
        focused && "bg-fill-selected"
      )}
    >
      <span
        className={cn(
          "w-3.5 shrink-0 font-mono text-[11px] leading-[14px]",
          focused ? "text-text-strong" : "text-text-faint"
        )}
        aria-hidden
      >
        {number ?? (focused ? "◆" : "◇")}
      </span>
      {worker === undefined ? null : (
        <span className="border-hairline -ml-1 h-full w-3 shrink-0 border-l" aria-hidden />
      )}
      {worker === undefined ? (
        <Mark item={item} />
      ) : (
        <span className="text-needs-you-text shrink-0 font-mono text-[11px] leading-[14px]">
          {worker.taskId}
        </span>
      )}
      <span className="flex min-w-0 flex-1 items-baseline gap-2 overflow-hidden">
        <span
          className={cn(
            "text-body truncate",
            focused ? "text-text-strong" : "text-text-default",
            item.kind === "desktop-only" && "opacity-(--opacity-dimmed)"
          )}
        >
          <Title text={title} query={query} />
        </span>
        {detail === "" ? null : (
          <span className="text-text-subtle max-w-[140px] min-w-0 shrink truncate font-mono text-[11px] leading-[14px]">
            {detail}
          </span>
        )}
      </span>
      {meta === "" ? null : (
        <span
          className={cn("shrink-0 text-right font-mono text-[11px] leading-[14px]", TONE[tone])}
        >
          {meta}
        </span>
      )}
    </div>
  );
};

const Label = ({ children }: { readonly children: ReactNode }) => (
  <div className="text-text-subtle px-row-x pt-2.5 pb-1 font-mono text-[11px] leading-[14px] tracking-[0.06em] whitespace-nowrap uppercase">
    {children}
  </div>
);

export interface ListProps {
  /** The rows under their headings; null lists `rows` without any. */
  readonly groups: ReadonlyArray<ListGroup> | null;
  /** What the rows are, for a screen reader. */
  readonly label?: string;
  readonly rows: ReadonlyArray<Row>;
  readonly focusedId: string | null;
  readonly query: string;
  readonly now: number;
  readonly onHover: (id: string) => void;
  /** `review` when ⌘ is held: open it in Review, as ⌘↵ does. */
  readonly onOpen: (row: Row, review: boolean) => void;
  readonly onPointerMove: () => void;
  readonly onScroll: () => void;
  readonly empty: string;
  /** A row's ⌘1–9 number while ⌘ is held; null otherwise. */
  readonly numberOf: (id: string) => number | null;
}

export const List = ({
  groups,
  label = "Places",
  rows,
  focusedId,
  query,
  now,
  onHover,
  onOpen,
  onPointerMove,
  onScroll,
  empty,
  numberOf,
}: ListProps) => {
  const view = (row: Row) => (
    <RowView
      key={row.id}
      row={row}
      focused={row.id === focusedId}
      number={numberOf(row.id)}
      query={query}
      now={now}
      onHover={onHover}
      onOpen={onOpen}
    />
  );

  const body =
    rows.length === 0 ? (
      <div className="text-caption text-text-subtle px-row-x py-3">{empty}</div>
    ) : groups === null ? (
      rows.map(view)
    ) : (
      groups.map((group) => (
        <div key={group.id} role="group" aria-label={group.label} className="flex flex-col">
          <Label>
            {group.label}
            {group.overflow > 0 ? ` · +${group.overflow}` : null}
          </Label>
          {group.rows.map(view)}
        </div>
      ))
    );

  return (
    <div
      id="mission-control-list"
      role="listbox"
      aria-label={label}
      onPointerMove={onPointerMove}
      onScroll={onScroll}
      // The rows' fill insets by row-x, so their content starts on the panel edge with the prompt.
      className="flex min-h-0 flex-col overflow-y-auto px-[calc(var(--spacing-panel)-var(--spacing-row-x))] pt-1.5 pb-2.5"
    >
      {body}
    </div>
  );
};
