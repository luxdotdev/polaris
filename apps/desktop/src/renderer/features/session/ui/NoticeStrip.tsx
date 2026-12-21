/**
 * The composer's notice strip (Paper X-E): one notice at a time by priority, the rest behind
 * "+n"; the chevron expands every notice and the queued follow-ups. The working line reads the
 * agent's to-do in progress and opens its checklist above the composer. Nothing to know, no strip.
 */
import type { ApprovalRequest } from "@polaris/protocol";
import {
  Button,
  ChevronDownIcon,
  ChevronUpIcon,
  CloseIcon,
  cn,
  ContextRing,
  type Harness,
  harnessHue,
  PixelHandIcon,
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverTrigger,
  WorkingStrip,
} from "@polaris/ui";
import { type KeyboardEvent, type ReactNode, useState } from "react";
import { capacityReset } from "../../constellation/model/failure.ts";
import { FanOutRow } from "../../constellation/ui/fanout.tsx";
import { approvalNotice, type Notice, type NoticeMoon, stripLayout } from "../model/notices.ts";
import type { TodoList } from "../model/todoList.ts";
import type { UsageLow } from "../model/usageLow.ts";
import { leftPhrase, shortDuration, windowName } from "../../harness/model/limits.ts";
import { SubagentMoon } from "./subagentRow.tsx";
import { Step } from "./plan.tsx";
import { ScheduledList, ScheduledRow } from "./ScheduledTurns.tsx";
import type { ScheduledTurn } from "../model/scheduledTurns.ts";

export interface NoticeStripProps {
  readonly harness: Harness;
  readonly notices: ReadonlyArray<Notice>;
  readonly working:
    | {
        readonly elapsed: ReactNode;
        /** Absent once Stop is on its way, so a second press isn't invited. */
        readonly onStop?: (() => void) | undefined;
        readonly label?: ReactNode;
        readonly detail?: ReactNode;
        /** Names the line for the dither's bloom ("stopping"). */
        readonly status?: string | undefined;
        /** "Force stop", for a Turn whose Stop ran out of grace (`interruptUnconfirmedAt`). */
        readonly onForceStop?: (() => void) | undefined;
      }
    | undefined;
  /** A queued follow-up back into the draft. */
  readonly onUnqueue: (id: string) => void;
  /** Cancels a Schedule an agent made to send a Turn into this session. */
  readonly onCancelSchedule?: ((id: ScheduledTurn["id"]) => void) | undefined;
  /** The Harness's `/compact`, when it lists one. */
  readonly onCompact: (() => void) | null;
  readonly onDismissContext: (share: number) => void;
  /** Closes the usage notice until less is left (`usageLow`'s `dismissed`). */
  readonly onDismissUsage?: ((low: UsageLow) => void) | undefined;
  /** The clock usage low's countdown reads; its reading's own time until one is given. */
  readonly now?: number | undefined;
  readonly onSwitchModel: () => void;
  /** The fan-out suggestion's "Plan constellation", and its close. */
  readonly onPlanConstellation?: (() => void) | undefined;
  readonly onDismissFanOut?: (() => void) | undefined;
}

const ROW = "gap-row-x pr-gap relative flex h-[42px] shrink-0 items-center pl-[18px]";

const QueueGlyph = () => (
  <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" className="shrink-0">
    <path d="M2 3h8M2 6h8M2 9h5" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
  </svg>
);

const ClockGlyph = () => (
  <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" className="shrink-0">
    <circle cx="6" cy="6" r="4.75" fill="none" stroke="currentColor" strokeWidth="1.1" />
    <path d="M6 3.5V6l1.75 1.25" fill="none" stroke="currentColor" strokeWidth="1.1" />
  </svg>
);

/** A status-only usage reading: a dial with no fill, since there is no share to show. */
const DialGlyph = () => (
  <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" className="shrink-0">
    <path d="M1.75 8a4.25 4.25 0 1 1 8.5 0" fill="none" stroke="currentColor" strokeWidth="1.2" />
    <path
      d="M6 8l2-2.75"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.2"
      strokeLinecap="round"
    />
  </svg>
);

/** "+1 ⌃": the notices behind this one; the chevron alone when only detail is folded. */
const More = ({
  count,
  open,
  onToggle,
}: {
  readonly count: number;
  readonly open: boolean;
  readonly onToggle: () => void;
}) => (
  <button
    type="button"
    onClick={onToggle}
    aria-expanded={open}
    aria-label={open ? "Show less" : count > 0 ? `${count} more` : "Show all"}
    data-testid="notice-more"
    className="text-caption text-text-subtle hover:text-text-default hover:bg-fill-hover tabular relative flex h-6 shrink-0 cursor-default items-center gap-1 rounded-full bg-[light-dark(#0000000a,#ffffff0d)] px-2"
  >
    {count > 0 ? `+${count}` : null}
    {open ? <ChevronUpIcon size={10} /> : <ChevronDownIcon size={10} />}
  </button>
);

interface RowProps {
  readonly notice: Notice;
  readonly props: NoticeStripProps;
  readonly more: ReactNode;
}

const Approval = ({
  request,
  moon,
  props,
  more,
}: {
  readonly request: ApprovalRequest;
  readonly moon: NoticeMoon | null;
  readonly props: NoticeStripProps;
  readonly more: ReactNode;
}) => {
  const view = approvalNotice(request);

  return (
    <div
      className={cn(ROW, "bg-[color-mix(in_oklab,var(--color-needs-you)_7%,transparent)]")}
      data-testid="notice-approval"
    >
      {moon === null ? (
        <PixelHandIcon size={14} className="text-needs-you shrink-0" />
      ) : (
        <SubagentMoon
          index={moon.index}
          working
          harness={moon.harness ?? props.harness}
          className="shrink-0"
        />
      )}
      <span className="text-body text-needs-you-text shrink-0 font-medium">
        {view.asker ?? harnessHue(props.harness).name} {view.wants}
      </span>
      {view.shown === null ? null : (
        <code
          title={view.shown}
          className="text-code-inline bg-well text-text-default min-w-0 truncate rounded-[5px] px-1.5 py-0.5 font-mono"
        >
          {view.shown}
        </code>
      )}
      <span className="flex-1" />
      {more}
      <span className="text-caption text-text-subtle shrink-0">Answer above</span>
    </div>
  );
};

const ForceStop = ({ props }: { readonly props: NoticeStripProps }) => {
  const force = props.working?.onForceStop;

  return force === undefined ? null : (
    <Button
      variant="secondary"
      size="sm"
      className="h-tree-row px-row-x relative rounded-full"
      title={`Restarts ${harnessHue(props.harness).name}; its other sessions are interrupted`}
      onClick={force}
      data-testid="force-stop"
    >
      Force stop
    </Button>
  );
};

/** The to-do in progress and "· 2 of 3"; the count stays as the item truncates. */
const TodoLabel = ({ list }: { readonly list: TodoList }) => (
  <span className="flex min-w-0 items-baseline">
    <span className="min-w-0 truncate">{list.label}</span>
    <span className="text-caption text-text-subtle tabular shrink-0 pl-1 font-normal">
      · {list.count}
    </span>
  </span>
);

const LINE = 40;

/** How far a key scrolls a list `page` tall; arrows by a line, Page keys by a page less a line. */
const scrollStep = (key: string, page: number): number | null => {
  switch (key) {
    case "ArrowDown":
      return LINE;
    case "ArrowUp":
      return -LINE;
    case "PageDown":
    case " ":
      return Math.max(LINE, page - LINE);
    case "PageUp":
      return -Math.max(LINE, page - LINE);
    case "Home":
      return -Infinity;
    case "End":
      return Infinity;
    default:
      return null;
  }
};

/** Scrolls the focused checklist itself, so its last item is reachable without a wheel. */
const scrollByKey = (event: KeyboardEvent<HTMLDivElement>) => {
  const list = event.currentTarget;
  const step = scrollStep(event.key, list.clientHeight);

  if (step === null) return;
  event.preventDefault();
  const end = Math.max(0, list.scrollHeight - list.clientHeight);

  list.scrollTop = Math.min(end, Math.max(0, list.scrollTop + step));
};

/** The checklist, opened from its line above the composer, as wide as the line; focus moves in. */
const Checklist = ({ list, harness }: { readonly list: TodoList; readonly harness: Harness }) => (
  <PopoverContent
    side="top"
    align="start"
    sideOffset={8}
    aria-label={`To-do list, ${list.count}`}
    className="focus-visible:outline-starlight w-(--radix-popover-trigger-width) p-1.5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid"
    onKeyDown={scrollByKey}
    data-testid="todo-list"
  >
    {list.steps.map((step, n) => (
      <Step key={`${n}:${step.text}`} step={step} hue={harness} />
    ))}
  </PopoverContent>
);

/** Covers its whole line, so a click anywhere on it (or ↵) opens the checklist; Stop sits above it. */
const ListToggle = ({ list, open }: { readonly list: TodoList; readonly open: boolean }) => (
  <>
    <PopoverTrigger asChild>
      <button
        type="button"
        aria-label={`To-do list, ${list.count}: ${list.label}`}
        title={list.label}
        data-testid="todo-toggle"
        className="peer absolute inset-0 cursor-default focus-visible:-outline-offset-2"
      />
    </PopoverTrigger>
    <span className="text-text-subtle peer-hover:text-text-default peer-focus-visible:text-text-default pointer-events-none relative shrink-0">
      {open ? <ChevronUpIcon size={10} /> : <ChevronDownIcon size={10} />}
    </span>
  </>
);

/** A line that opens the agent's checklist: the working line, or the to-do row while it waits. */
const WithChecklist = ({
  list,
  harness,
  children,
}: {
  readonly list: TodoList;
  readonly harness: Harness;
  readonly children: (toggle: ReactNode) => ReactNode;
}) => {
  const [open, setOpen] = useState(false);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverAnchor asChild>
        <div className="flex flex-col" data-testid="notice-todo">
          {children(<ListToggle list={list} open={open} />)}
        </div>
      </PopoverAnchor>
      <Checklist list={list} harness={harness} />
    </Popover>
  );
};

const Working = ({
  todo,
  props,
  more,
}: {
  readonly todo: TodoList | null;
  props: NoticeStripProps;
  more: ReactNode;
}) => {
  const working = props.working;

  if (working === undefined) return null;

  const line = (toggle: ReactNode) => (
    <WorkingStrip
      harness={props.harness}
      elapsed={working.elapsed}
      onStop={working.onStop}
      status={working.status}
      detail={working.detail}
      trailing={
        <>
          {toggle}
          {more}
          <ForceStop props={props} />
        </>
      }
    >
      {todo === null ? working.label : <TodoLabel list={todo} />}
    </WorkingStrip>
  );

  return todo === null ? (
    line(null)
  ) : (
    <WithChecklist list={todo} harness={props.harness}>
      {line}
    </WithChecklist>
  );
};

const Queued = ({ count, more }: { readonly count: number; readonly more: ReactNode }) => (
  <div className={ROW} data-testid="notice-queued">
    <span className="text-text-subtle">
      <QueueGlyph />
    </span>
    <span className="text-body text-text-strong tabular shrink-0 font-medium">{count} queued</span>
    <span className="text-caption text-text-subtle min-w-0 truncate">
      · sent when this turn ends
    </span>
    <span className="flex-1" />
    {more}
  </div>
);

const RING = 2 * Math.PI * 4.75;

/** The todo list's progress mark: a neutral ring filled by the share of items done. */
const ProgressMark = ({ done, total }: { readonly done: number; readonly total: number }) => (
  <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" className="shrink-0">
    <circle
      cx="6"
      cy="6"
      r="4.75"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      opacity="0.3"
    />
    <circle
      cx="6"
      cy="6"
      r="4.75"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeDasharray={`${(RING * done) / total} ${RING}`}
      transform="rotate(-90 6 6)"
    />
  </svg>
);

/** The to-do list's own row, while the Turn waits and there is no working line. */
const Todo = ({
  list,
  props,
  more,
}: {
  readonly list: TodoList;
  readonly props: NoticeStripProps;
  readonly more: ReactNode;
}) => (
  <WithChecklist list={list} harness={props.harness}>
    {(toggle) => (
      <div className={cn(ROW, "overflow-clip")}>
        <span className="text-text-subtle relative">
          <ProgressMark done={list.done} total={list.steps.length} />
        </span>
        <span className="text-body text-text-strong relative flex min-w-0 items-baseline font-medium">
          <TodoLabel list={list} />
        </span>
        <span className="flex-1" />
        {toggle}
        {more}
      </div>
    )}
  </WithChecklist>
);

const QueuedList = ({
  entries,
  onUnqueue,
}: {
  readonly entries: Extract<Notice, { kind: "queued" }>["entries"];
  readonly onUnqueue: (id: string) => void;
}) => (
  <ol className="flex flex-col gap-1.5 px-2.5 pb-2.5" data-testid="queued-list">
    {entries.map((entry, i) => (
      <li
        key={entry.id}
        className="bg-well gap-row-x flex h-[30px] items-center rounded-[10px] pr-1 pl-3"
      >
        <span className="text-caption text-text-subtle tabular w-3 shrink-0 font-mono">
          {i + 1}
        </span>
        <span className="text-body text-text-default min-w-0 flex-1 truncate">{entry.text}</span>
        <button
          type="button"
          aria-label="Back to the draft"
          title="Back to the draft"
          onClick={() => onUnqueue(entry.id)}
          className="text-text-subtle hover:text-text-default hover:bg-fill-hover grid size-6 shrink-0 cursor-default place-items-center rounded-full"
        >
          <CloseIcon size={10} />
        </button>
      </li>
    ))}
  </ol>
);

const Context = ({
  share,
  props,
  more,
}: {
  share: number;
  props: NoticeStripProps;
  more: ReactNode;
}) => (
  <div className={ROW} data-testid="notice-context">
    <ContextRing share={share} className="size-3" />
    <span className="text-body text-text-strong tabular shrink-0 font-medium">
      Context {Math.round(share * 100)}%
    </span>
    <span className="text-caption text-text-subtle min-w-0 truncate">· nearly full</span>
    <span className="flex-1" />
    {more}
    {props.onCompact === null ? null : (
      <Button variant="secondary" size="sm" className="rounded-full" onClick={props.onCompact}>
        Compact
      </Button>
    )}
    <button
      type="button"
      aria-label="Close"
      onClick={() => props.onDismissContext(share)}
      className="text-text-subtle hover:text-text-default hover:bg-fill-hover grid size-6 shrink-0 cursor-default place-items-center rounded-full"
    >
      <CloseIcon size={10} />
    </button>
  </div>
);

/** "Usage 8% left · Weekly (Opus) · resets in 2d", "5-hour limit reached · resets in 40m". */
export const usageWords = (low: UsageLow, now: number) => {
  const { limit } = low;
  const name = windowName(limit);

  const reset =
    limit.resetsAt === null ? null : `resets in ${shortDuration(Date.parse(limit.resetsAt) - now)}`;

  const used = limit.usedPercent;

  if (low.reached) return { title: `${name} limit reached`, detail: reset };

  if (used === null)
    return {
      title: `Near the ${name.charAt(0).toLowerCase()}${name.slice(1)} limit`,
      detail: reset,
    };

  return {
    title: `Usage ${leftPhrase(used)}`,
    detail: [name, reset].filter((p) => p !== null).join(" · "),
  };
};

const Usage = ({
  low,
  props,
  more,
}: {
  readonly low: UsageLow;
  readonly props: NoticeStripProps;
  readonly more: ReactNode;
}) => {
  const words = usageWords(low, props.now ?? Date.parse(low.limit.observedAt));

  return (
    <div className={ROW} data-testid="notice-usage">
      {low.left === null ? (
        <span className="text-text-subtle" data-testid="usage-status-glyph">
          <DialGlyph />
        </span>
      ) : (
        <ContextRing share={1 - low.left / 100} className="size-3" />
      )}
      <span className="text-body text-text-strong tabular shrink-0 font-medium">{words.title}</span>
      {words.detail === null ? null : (
        <span className="text-caption text-text-subtle tabular min-w-0 truncate">
          · {words.detail}
        </span>
      )}
      <span className="flex-1" />
      {more}
      <Button variant="secondary" size="sm" className="rounded-full" onClick={props.onSwitchModel}>
        Switch model
      </Button>
      {low.reached || props.onDismissUsage === undefined ? null : (
        <button
          type="button"
          aria-label="Close"
          onClick={() => props.onDismissUsage?.(low)}
          className="text-text-subtle hover:text-text-default hover:bg-fill-hover grid size-6 shrink-0 cursor-default place-items-center rounded-full"
        >
          <CloseIcon size={10} />
        </button>
      )}
    </div>
  );
};

const Limited = ({
  resetsAt,
  props,
  more,
}: {
  readonly resetsAt: string | null;
  readonly props: NoticeStripProps;
  readonly more: ReactNode;
}) => (
  <div className={ROW} data-testid="notice-limited">
    <span className="text-text-subtle">
      <ClockGlyph />
    </span>
    <span className="text-body text-text-strong shrink-0 font-medium">
      {harnessHue(props.harness).name}'s usage limit reached
    </span>
    <span className="text-caption text-text-subtle min-w-0 truncate">
      · {capacityReset(resetsAt)}
    </span>
    <span className="flex-1" />
    {more}
    <Button variant="secondary" size="sm" className="rounded-full" onClick={props.onSwitchModel}>
      Switch model
    </Button>
  </div>
);

const NoticeRow = ({ notice, props, more }: RowProps) => {
  switch (notice.kind) {
    case "approval":
      return <Approval request={notice.request} moon={notice.moon} props={props} more={more} />;
    case "working":
      return <Working todo={notice.todo} props={props} more={more} />;
    case "todo":
      return <Todo list={notice.list} props={props} more={more} />;
    case "queued":
      return <Queued count={notice.entries.length} more={more} />;
    case "scheduled":
      return (
        <ScheduledRow entries={notice.entries} next={notice.next} className={ROW} more={more} />
      );
    case "context":
      return <Context share={notice.share} props={props} more={more} />;
    case "usage":
      return <Usage low={notice.low} props={props} more={more} />;
    case "limited":
      return <Limited resetsAt={notice.resetsAt} props={props} more={more} />;
    case "fanout":
      return (
        <FanOutRow
          subagents={notice.subagents}
          className={ROW}
          more={more}
          onPlan={() => props.onPlanConstellation?.()}
          onDismiss={() => props.onDismissFanOut?.()}
        />
      );
  }
};

/** The rows a notice folds: the queued follow-ups, or the scheduled Turns. */
const Folded = ({ notice, props }: { notice: Notice; props: NoticeStripProps }) => {
  if (notice.kind === "queued")
    return <QueuedList entries={notice.entries} onUnqueue={props.onUnqueue} />;

  if (notice.kind === "scheduled")
    return (
      <ScheduledList entries={notice.entries} onCancel={(id) => props.onCancelSchedule?.(id)} />
    );

  return null;
};

/** A notice and, when expanded, the rows it folds. */
const Expanded = ({ notice, props }: { notice: Notice; props: NoticeStripProps }) => (
  <div className="border-hairline border-t">
    <NoticeRow notice={notice} props={props} more={null} />
    <Folded notice={notice} props={props} />
  </div>
);

export const NoticeStrip = (props: NoticeStripProps) => {
  const [open, setOpen] = useState(false);
  const { shown, behind: rest } = stripLayout(props.notices);
  const [top] = shown;

  if (top === undefined) return null;

  const folds = rest.length > 0 || top.kind === "queued" || top.kind === "scheduled";

  const more = folds ? (
    <More count={rest.length} open={open} onToggle={() => setOpen(!open)} />
  ) : null;

  return (
    <div
      className={cn(
        "border-hairline flex shrink-0 flex-col",
        (top.kind !== "working" || open) && "border-b"
      )}
      data-testid="notice-strip"
    >
      <NoticeRow notice={top} props={props} more={more} />
      {open ? <Folded notice={top} props={props} /> : null}
      {open ? rest.map((n) => <Expanded key={n.kind} notice={n} props={props} />) : null}
    </div>
  );
};
