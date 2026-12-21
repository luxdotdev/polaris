/**
 * The worker preview (DESIGN.md, Worker preview): Space on a hovered or selected Task row opens a
 * card beside it with the worker's latest message and what it's doing now. The worker's feed is
 * open only while the card is.
 */
import { InstrumentPopoverContent, Kicker, Button, Popover, PopoverAnchor, cn } from "@polaris/ui";
import {
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useApp, useSessionFeed } from "../../../shell/hooks.ts";
import { hostKeyOf, sessionKey } from "../../../store/store.ts";
import { feedWell, latestMessage, LiveWell, Markdown } from "../../session/index.ts";
import {
  type AttemptData,
  type ConstellationRecord,
  type Facts,
  type Line,
  type RailRow,
  taskLine,
  type TaskRow,
} from "../model/index.ts";
import { PeekBody, peekBodyOf, peekStatus, peekTarget } from "../model/workerPeek.ts";
import { TaskGlyph } from "./glyphs.tsx";
import { LineView } from "./rows.tsx";

const WIDTH = 460;

const GAP = 10;

/** Room kept between the card and the window's edge when choosing its side. */
const EDGE = 12;

/** What ↵ on the row opens, in the words of the card's button. */
const openLabel = (row: TaskRow, enter: "focus" | "logbook") => {
  if (enter === "logbook") return "Open logbook";

  return row.attempt === null ? "Open task" : "Open worker";
};

/** The selected row's fill marks the place; a ring round the whole rail would say less. */
const NO_RING = { focusVisible: false };

type Side = "left" | "bottom";

const editable = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));

const rowKeyAt = (target: EventTarget | null) =>
  target instanceof Element
    ? (target.closest("[data-row-key]")?.getAttribute("data-row-key") ?? null)
    : null;

export interface WorkerPeekInput {
  readonly rail: RefObject<HTMLElement | null>;
  readonly rows: ReadonlyArray<RailRow>;
  readonly selected: string | null;
  readonly onSelect: (key: string) => void;
}

/**
 * The preview's open row and its triggers. Space means the row under the pointer until the
 * arrows move the selection, then the selected one, until the pointer moves again.
 */
export const useWorkerPeek = ({ rail, rows, selected, onSelect }: WorkerPeekInput) => {
  const [open, setOpen] = useState<{ readonly key: string; readonly side: Side } | null>(null);
  const [over, setOver] = useState(false);
  const hovered = useRef<string | null>(null);
  const pointing = useRef(false);

  const toggle = () => {
    const key = peekTarget(rows, pointing.current ? hovered.current : null, selected);

    if (key === null) return false;

    if (open?.key === key) {
      setOpen(null);

      return true;
    }

    const left = rail.current?.getBoundingClientRect().left ?? 0;

    setOpen({ key, side: left >= WIDTH + GAP + EDGE ? "left" : "bottom" });
    onSelect(key);
    // The rail takes the keys, so the arrows, Enter and Space go on from this row.
    rail.current?.focus({ preventScroll: true, ...NO_RING });

    return true;
  };

  useEffect(() => {
    if (!over) return undefined;

    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== " " || event.repeat || event.metaKey || event.ctrlKey || event.altKey)
        return;

      // The rail handles its own keys; a field keeps its spaces.
      if (editable(event.target)) return;

      if (event.target instanceof Node && rail.current?.contains(event.target)) return;

      if (toggle()) event.preventDefault();
    };

    window.addEventListener("keydown", onKey);

    return () => window.removeEventListener("keydown", onKey);
  });

  return {
    open,
    close: () => setOpen(null),
    /** The selection moved by key: an open card goes with it. */
    follow: (key: string) => {
      pointing.current = false;
      setOpen((now) => (now === null ? null : { ...now, key }));
    },
    /** Whether the preview took this key of the rail's. */
    keyDown: (event: KeyboardEvent<HTMLElement>): boolean => {
      // Esc closed the card before it got here: it doesn't also leave the focused worker.
      if (event.key === "Escape") return event.defaultPrevented;

      if (event.key !== " ") return false;

      // A button in the row keeps its Space.
      if (event.target instanceof Element && event.target.closest("button") !== null) return true;

      if (!event.repeat) toggle();
      event.preventDefault();

      return true;
    },
    railProps: {
      onMouseEnter: () => {
        pointing.current = true;
        setOver(true);
      },
      onMouseLeave: () => {
        hovered.current = null;
        setOver(false);
      },
      onMouseOver: (event: MouseEvent<HTMLElement>) => {
        hovered.current = rowKeyAt(event.target);
      },
      onMouseMove: (event: MouseEvent<HTMLElement>) => {
        // Scrolling under a still pointer sends a move of nothing.
        if (event.movementX !== 0 || event.movementY !== 0) pointing.current = true;
      },
      onWheel: () => {
        pointing.current = true;
      },
    },
  };
};

const Said = ({ children }: { readonly children: ReactNode }) => (
  <p className="text-body text-text-subtle px-3 py-2.5">{children}</p>
);

const Section = ({ title, children }: { readonly title: string; readonly children: ReactNode }) => (
  <div className="flex flex-col gap-1 px-3 py-2.5">
    <Kicker>{title}</Kicker>
    <div className="text-body text-text-default max-h-44 overflow-y-auto [overflow-wrap:anywhere]">
      {children}
    </div>
  </div>
);

/** The row's own second line, unless the live well already says what it's doing. */
const stateLine = (line: Line | null, live: boolean) =>
  line === null || (live && line.kind === "liveness") ? null : (
    <div className="px-3 py-2" data-testid="worker-peek-line">
      <LineView line={line} />
    </div>
  );

const wellsOf = (
  row: TaskRow,
  rowLine: Line | null,
  body: PeekBody,
  onOpen: () => void
): readonly [ReactNode] | readonly [ReactNode, ReactNode] =>
  PeekBody.$match(body, {
    Brief: ({ text, gate }) =>
      [
        text === "" ? (
          <Said key="brief">{gate ? "The lead accepts a gate itself" : "No worker yet"}</Said>
        ) : (
          <Section key="brief" title="Brief">
            <Markdown text={text} live={false} />
          </Section>
        ),
      ] as const,
    NoHost: () => [<Said key="host">This worker&apos;s host isn&apos;t connected</Said>] as const,
    Opening: () => [<Said key="opening">Opening the session…</Said>] as const,
    Worker: ({ message, well }) => {
      const line = stateLine(rowLine, well !== null);

      const said =
        message === null ? null : (
          <Section key="message" title="Latest message">
            <Markdown text={message.text} live={message.live} />
          </Section>
        );

      const doing =
        well === null && line === null ? null : (
          <div
            key="now"
            className={cn("flex flex-col", well !== null && line !== null && "pb-0.5")}
          >
            {well === null ? null : (
              <LiveWell well={well} ctx={{ hue: row.harness, onOpenDiff: onOpen, bare: true }} />
            )}
            {line}
          </div>
        );

      if (said !== null && doing !== null) return [said, doing] as const;

      return [said ?? doing ?? <Said key="quiet">Nothing said yet</Said>] as const;
    },
  });

/** The worker's session, its feed open while this is mounted. */
const useWorkerFeed = (attempt: AttemptData | null) => {
  const workerHost = useApp((s) => (attempt === null ? null : hostKeyOf(s.hosts, attempt.hostId)));
  const sessionId = workerHost === null ? null : (attempt?.sessionId ?? null);

  useSessionFeed(workerHost ?? "", sessionId);

  const model = useApp((s) =>
    workerHost === null || sessionId === null
      ? undefined
      : s.sessions[sessionKey(workerHost, sessionId)]
  );

  return { workerHost, model };
};

export interface WorkerPeekProps {
  readonly rail: RefObject<HTMLElement | null>;
  readonly record: ConstellationRecord;
  readonly row: TaskRow;
  readonly side: Side;
  readonly facts: Facts;
  /** What Enter does here: "focus", or a Navigator's "logbook". */
  readonly enter: "focus" | "logbook";
  readonly onOpen: () => void;
  readonly onClose: () => void;
}

export const WorkerPeek = (props: WorkerPeekProps) => {
  const { rail, record, row, side, facts, enter, onOpen, onClose } = props;
  const anchor = useRef<Element | null>(null);
  const { workerHost, model } = useWorkerFeed(row.attempt);
  const turns = model?.turns;
  const message = useMemo(() => latestMessage(turns ?? []), [turns]);
  const current = turns?.at(-1);
  const well = useMemo(() => (current === undefined ? null : feedWell(current)), [current]);
  const body = peekBodyOf({ row, workerHost, model, message, well });
  const line = useMemo(() => taskLine(record, facts, row.task), [record, facts, row.task]);
  const context = row.attempt === null ? null : facts.worker(row.attempt).contextPercent;

  // Before the anchor's own effect reads it, so the card moves with the row it shows.
  useLayoutEffect(() => {
    anchor.current = rail.current?.querySelector(`[data-row-key="${CSS.escape(row.key)}"]`) ?? null;
  });

  return (
    <Popover open onOpenChange={(next) => (next ? undefined : onClose())}>
      <PopoverAnchor virtualRef={anchor} />
      <InstrumentPopoverContent
        side={side}
        align="start"
        sideOffset={side === "left" ? GAP : 4}
        aria-label={`${row.task.id} preview`}
        data-testid="worker-peek"
        className="w-[460px] max-w-[calc(100vw-24px)]"
        // The rail keeps focus, so Space, the arrows and Enter still reach it.
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        onFocusOutside={(event) => event.preventDefault()}
        header={{
          mark: <TaskGlyph glyph={row.look.glyph} harness={row.harness} size={16} />,
          title: row.task.title,
          state: [row.task.id, row.look.word].join(" · "),
        }}
        wells={wellsOf(row, line, body, onOpen)}
        footer={{
          status: peekStatus(row, context),
          action: (
            <Button size="sm" variant="secondary" className="rounded-full" onClick={onOpen}>
              {openLabel(row, enter)}
            </Button>
          ),
        }}
      />
    </Popover>
  );
};
