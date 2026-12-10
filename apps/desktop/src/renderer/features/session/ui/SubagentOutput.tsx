/**
 * Output's Subagent tab, next to Changes: one Subagent's moon, agent type, task and status,
 * then its transcript streaming live through the inline card's renderers, its report last.
 * A Polaris Subagent adds a composer to message it. Closing it, or Escape, returns to Changes.
 */
import type { SessionId } from "@polaris/protocol";
import {
  Button,
  cn,
  CloseIcon,
  type Harness,
  IconButton,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@polaris/ui";
import {
  type KeyboardEvent,
  type ReactNode,
  type UIEvent,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import { useDeveloperModeOn } from "../../settings/developerModeSync.ts";
import { useHostAway, useSession } from "../hooks.ts";
import { cycleSubagent, followTarget } from "../model/subagentNav.ts";
import { findSubagent, type SubagentCard, subagentRoster } from "../model/subagents.ts";
import { useFrontSnapshot } from "../output/front/store.ts";
import { reportShown, showSubagent, uiKey } from "../state.ts";
import { SubagentReport, SubagentTranscript } from "./entries.tsx";
import { type SessionTarget, SessionTargetContext } from "./polarisTool/target.ts";
import { SubagentElapsed, SubagentMoon } from "./subagentRow.tsx";
import { polarisSource, subagentHarness, subagentName } from "../model/polarisSubagent.ts";
import { usePolarisCard } from "./polarisCard.tsx";
import { StillContext } from "./marks.tsx";
import { SubagentByline } from "./subagentByline.tsx";
import { SubagentComposer } from "./subagentComposer.tsx";
import { StopSubagent } from "./subagentStop.tsx";

/** One of Output's tabs: Changes, a Lead's Constellation. */
export const OutputTab = ({
  id,
  on,
  onClick,
  children,
}: {
  readonly id: string;
  readonly on: boolean;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) => (
  <Button
    variant={on ? "secondary" : "ghost"}
    className={cn(on && "text-text-strong")}
    aria-pressed={on}
    onClick={onClick}
    data-testid={`output-tab-${id}`}
  >
    {children}
  </Button>
);

export interface ShownSubagent {
  readonly card: SubagentCard;
  readonly index: number;
  /** ↓'s list previews it: Output puts back what it showed when the list closes. */
  readonly preview: boolean;
  /** The tab follows the newest running Subagent. */
  readonly follow: boolean;
}

/** The Subagent Output shows for this session, ↓'s preview first; null when none or gone. */
export const useShownSubagent = (hostKey: string, sessionId: SessionId): ShownSubagent | null => {
  const model = useSession(hostKey, sessionId);
  const inspectFolded = useDeveloperModeOn();
  const { subagent, preview: previewId } = useFrontSnapshot(uiKey(hostKey, sessionId)).context;
  const preview = findSubagent(model.turns, previewId, inspectFolded);

  if (preview !== null) return { ...preview, preview: true, follow: false };
  const kept = findSubagent(model.turns, subagent?.id ?? null, inspectFolded);

  return kept === null ? null : { ...kept, preview: false, follow: subagent?.follow === true };
};

export const closeSubagent = (hostKey: string, sessionId: string) =>
  showSubagent(uiKey(hostKey, sessionId), null);

const STATUS = {
  working: "working",
  completed: "finished",
  failed: "failed",
  interrupted: "stopped",
} as const;

/** ⌘[ or ⌘] (Ctrl elsewhere): the step through the roster it asks for; 0 for any other key. */
export const cycleStep = (event: {
  readonly key: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
}): 1 | -1 | 0 => {
  if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return 0;

  if (event.key === "[") return -1;

  return event.key === "]" ? 1 : 0;
};

/**
 * A kept Subagent tab: in follow mode it moves to the newest running Subagent, and ⌘[ / ⌘]
 * steps through the roster (outside the editor, which indents with them).
 */
export const useSubagentTabKeys = (
  hostKey: string,
  sessionId: SessionId,
  shown: ShownSubagent | null
) => {
  const turns = useSession(hostKey, sessionId).turns;
  const rows = useMemo(() => subagentRoster(turns).rows, [turns]);
  const key = uiKey(hostKey, sessionId);
  const kept = shown === null || shown.preview ? null : shown.card.id;
  const target = shown?.follow === true ? (followTarget(rows)?.id ?? null) : null;
  const latest = useRef(rows);

  useLayoutEffect(() => {
    latest.current = rows;
  });

  useEffect(() => {
    if (target !== null && kept !== null && target !== kept) showSubagent(key, target, true);
  }, [key, kept, target]);

  useEffect(() => {
    if (kept === null) return;

    const onKey = (event: globalThis.KeyboardEvent) => {
      const by = cycleStep(event);

      if (by === 0 || event.defaultPrevented) return;

      if (event.target instanceof Element && event.target.closest(".cm-editor") !== null) return;
      const next = cycleSubagent(latest.current, kept, by);

      if (next === null) return;
      event.preventDefault();
      showSubagent(key, next.id);
    };

    window.addEventListener("keydown", onKey);

    return () => window.removeEventListener("keydown", onKey);
  }, [key, kept]);
};

/** The Subagent's tab: its moon and agent type (in full on hover), and a close back to Changes. */
export const SubagentTab = ({
  shown,
  harness,
  onClose,
}: {
  readonly shown: ShownSubagent;
  readonly harness: Harness | null;
  readonly onClose: () => void;
}) => {
  const { subagent } = shown.card;
  const name = subagentName(subagent);

  return (
    <span className="flex items-center" data-testid="output-tab-subagent">
      <Tooltip>
        <TooltipTrigger asChild>
          <Button variant="secondary" className="text-text-strong gap-2" aria-pressed>
            <SubagentMoon
              index={shown.index}
              working={subagent.status === "working"}
              harness={subagentHarness(subagent, harness)}
            />
            <span className="max-w-40 truncate">{name}</span>
            {shown.preview || shown.follow ? (
              <span className="text-caption text-text-subtle" data-testid="subagent-tab-mode">
                {shown.preview ? "preview" : "following"}
              </span>
            ) : null}
          </Button>
        </TooltipTrigger>
        <TooltipContent>{name}</TooltipContent>
      </Tooltip>
      <IconButton
        size="sm"
        label="Close subagent"
        icon={<CloseIcon size={12} />}
        onClick={onClose}
        data-testid="subagent-close"
      />
    </span>
  );
};

/** Whether the pane is scrolled to (near) its end, where it keeps following new items. */
const atEnd = (el: HTMLElement) => el.scrollHeight - el.scrollTop - el.clientHeight < 24;

export interface SubagentPaneProps {
  readonly shown: ShownSubagent;
  readonly harness: Harness | null;
  readonly target: SessionTarget;
  readonly onClose: () => void;
  /** An item's "Open diff": Changes on the Subagent's Turn. */
  readonly onOpenDiff: () => void;
}

/** A Polaris Subagent's pane: its own session's transcript, Stop while that works, a composer. */
const PolarisPane = (props: SubagentPaneProps & { readonly session: SessionId }) => {
  const { target, session, shown } = props;
  const card = usePolarisCard(target.hostKey, session, shown.card);
  const own = useSession(target.hostKey, session);

  const ownWorking =
    own.session?.state === "working" || own.turns.at(-1)?.turn.status === "working";

  return (
    <PaneBody
      {...props}
      shown={{ ...shown, card }}
      working={card.subagent.status === "working" || ownWorking}
      session={session}
      ownWorking={ownWorking}
    />
  );
};

export const SubagentPane = (props: SubagentPaneProps) => {
  const session = polarisSource(props.shown.card.subagent)?.sessionId;

  return session === undefined ? (
    <PaneBody
      {...props}
      working={props.shown.card.subagent.status === "working"}
      session={null}
      ownWorking={false}
    />
  ) : (
    <PolarisPane {...props} session={session} />
  );
};

const PaneBody = ({
  shown,
  harness: parentHarness,
  target,
  onClose,
  onOpenDiff,
  working: shownWorking,
  session,
  ownWorking,
}: SubagentPaneProps & {
  /** It works now: the roster says so, or a Polaris Subagent's own session runs a Turn. */
  readonly working: boolean;
  readonly session: SessionId | null;
  /** A Polaris Subagent's own session runs a Turn: its composer steers or queues. */
  readonly ownWorking: boolean;
}) => {
  const { card } = shown;
  const { away } = useHostAway(target.hostKey);
  const stale = card.feed === "away";
  // Its Host away, nothing here is live: the moon and the clock stand still.
  const working = shownWorking && !stale;
  const { subagent } = card;
  const harness = subagentHarness(subagent, parentHarness);
  const name = subagentName(subagent);
  const scrollRef = useRef<HTMLDivElement>(null);
  const reportRef = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const key = uiKey(target.hostKey, target.sessionId);
  const atReport = useFrontSnapshot(key).context.subagent?.report === true && card.report !== null;

  useLayoutEffect(() => {
    follow.current = true;
  }, [card.id]);

  // While it works, each render may add items or text: keep the end in view unless scrolled up.
  useLayoutEffect(() => {
    const el = scrollRef.current;

    if (el !== null && follow.current) el.scrollTop = el.scrollHeight;
  });

  // A finished card's Report: the report's start at the top, once.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const report = reportRef.current;

    if (!atReport || el === null || report === null) return;
    el.scrollTop += report.getBoundingClientRect().top - el.getBoundingClientRect().top;
    follow.current = atEnd(el);
    reportShown(key);
  }, [atReport, key]);

  const onScroll = (event: UIEvent<HTMLDivElement>) => {
    follow.current = atEnd(event.currentTarget);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    event.preventDefault();
    event.stopPropagation();
    onClose();
  };

  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      onKeyDown={onKeyDown}
      data-testid="subagent-pane"
      data-status={subagent.status}
    >
      <header className="border-hairline gap-row-x flex shrink-0 items-center border-b px-4 py-3">
        <SubagentMoon index={shown.index} working={working} harness={harness} />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="text-caption text-text-subtle flex min-w-0 gap-1.5">
            <span className="shrink-0">{name}</span>
            <SubagentByline subagent={subagent} />
          </span>
          <span className="text-label text-text-strong truncate">{subagent.title}</span>
        </div>
        <span
          className="text-caption text-text-subtle max-w-[45%] min-w-0 shrink truncate"
          data-testid="subagent-status"
        >
          {stale && away !== null
            ? away
            : working
              ? (card.activity ?? STATUS.working)
              : STATUS[subagent.status]}
        </span>
        <SubagentElapsed
          startedAt={subagent.startedAt}
          endedAt={subagent.endedAt}
          working={working}
        />
        {shownWorking ? (
          <StopSubagent
            target={target}
            subagentId={subagent.id}
            label={name}
            explain
            session={session}
          />
        ) : null}
      </header>
      <div
        ref={scrollRef}
        onScroll={onScroll}
        tabIndex={0}
        aria-label={`${name} transcript`}
        className={cn(
          "flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto px-4 py-3 select-text",
          stale && "opacity-(--opacity-dimmed)"
        )}
        data-testid="subagent-pane-transcript"
        data-feed={card.feed ?? "live"}
      >
        <SessionTargetContext.Provider value={target}>
          <StillContext.Provider value={stale}>
            <SubagentTranscript card={card} ctx={{ hue: harness, onOpenDiff }} taskClamp={false} />
          </StillContext.Provider>
        </SessionTargetContext.Provider>
        <div ref={reportRef} data-testid="subagent-pane-report">
          <SubagentReport card={card} className="border-hairline mt-1.5 border-t pt-3" />
        </div>
      </div>
      {session === null ? null : (
        <SubagentComposer
          hostKey={target.hostKey}
          session={session}
          name={name}
          harness={polarisSource(subagent)?.harness ?? null}
          working={ownWorking}
        />
      )}
    </div>
  );
};
