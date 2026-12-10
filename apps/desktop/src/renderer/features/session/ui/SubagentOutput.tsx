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
import { feedStill, findSubagent, type SubagentCard, subagentRoster } from "../model/subagents.ts";
import { polarisFeed } from "../model/polarisCard.ts";
import { useFrontSnapshot } from "../output/front/store.ts";
import { reportShown, showSubagent, uiKey } from "../state.ts";
import { SubagentReport, SubagentTranscript } from "./entries.tsx";
import { type SessionTarget, SessionTargetContext } from "./polarisTool/target.ts";
import { SubagentElapsed, SubagentMoon } from "./subagentRow.tsx";
import { polarisSource, subagentHarness, subagentName } from "../model/polarisSubagent.ts";
import { usePolarisCard } from "./polarisCard.tsx";
import { StillContext } from "./marks.tsx";
import { SubagentByline } from "./subagentByline.tsx";
import { CATCHING_UP, SubagentComposer, useCanSteer } from "./subagentComposer.tsx";
import { type UserItem } from "./entries.tsx";
import { useSubagentSteers } from "./subagentSteers.tsx";
import { useSharedQueue } from "./useSharedQueue.tsx";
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

/** A Polaris Subagent's own feed is current: connected and its Snapshot in. */
const usePolarisFeedLive = (hostKey: string, session: SessionId) => {
  const model = useSession(hostKey, session);
  const { state } = useHostAway(hostKey);

  return !feedStill(polarisFeed(model, state));
};

/** The tab's moon: it moves only while what the tab shows is current (the pane's guard). */
const TabMoon = ({
  hostKey,
  shown,
  harness,
  current,
}: {
  readonly hostKey: string;
  readonly shown: ShownSubagent;
  readonly harness: Harness | null;
  readonly current: boolean;
}) => {
  const { subagent } = shown.card;
  const { away } = useHostAway(hostKey);

  return (
    <SubagentMoon
      index={shown.index}
      working={subagent.status === "working" && away === null && current}
      harness={subagentHarness(subagent, harness)}
    />
  );
};

const PolarisTabMoon = (
  props: Omit<Parameters<typeof TabMoon>[0], "current"> & {
    readonly session: SessionId;
  }
) => <TabMoon {...props} current={usePolarisFeedLive(props.hostKey, props.session)} />;

/** The Subagent's tab: its moon and agent type (in full on hover), and a close back to Changes. */
export const SubagentTab = ({
  hostKey,
  shown,
  harness,
  onClose,
}: {
  readonly hostKey: string;
  readonly shown: ShownSubagent;
  readonly harness: Harness | null;
  readonly onClose: () => void;
}) => {
  const { subagent } = shown.card;
  const name = subagentName(subagent);
  const session = polarisSource(subagent)?.sessionId;

  return (
    <span className="flex items-center" data-testid="output-tab-subagent">
      <Tooltip>
        <TooltipTrigger asChild>
          <Button variant="secondary" className="text-text-strong gap-2" aria-pressed>
            {session === undefined ? (
              <TabMoon hostKey={hostKey} shown={shown} harness={harness} current />
            ) : (
              <PolarisTabMoon hostKey={hostKey} shown={shown} harness={harness} session={session} />
            )}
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

/** What only a Polaris Subagent's pane has: its steers, its queue and its composer. */
interface PolarisParts {
  readonly session: SessionId;
  readonly pending: ReactNode;
  readonly renderUser: (item: UserItem) => ReactNode;
  readonly footer: ReactNode;
}

/** A Polaris Subagent's pane: its own session's transcript, Stop while that works, a composer. */
const PolarisPane = (props: SubagentPaneProps & { readonly session: SessionId }) => {
  const { target, session, shown } = props;
  const { hostKey } = target;
  const card = usePolarisCard(hostKey, session, shown.card);
  const own = useSession(hostKey, session);
  const catchingUp = card.feed === "stale" || card.feed === "loading";
  const source = polarisSource(shown.card.subagent);
  const name = subagentName(shown.card.subagent);
  const harness = source?.harness ?? null;

  // Whether it works counts only from a feed that caught up: a cached Turn may be over.
  const ownWorking =
    own.synchronized &&
    (own.session?.state === "working" || own.turns.at(-1)?.turn.status === "working");

  const canSteer = useCanSteer(hostKey, harness, ownWorking);
  const steers = useSubagentSteers({ hostKey, session, model: own, harness, canSteer });
  const queue = useSharedQueue(hostKey, session, own);

  const footer = (
    <>
      {queue.view}
      <SubagentComposer
        hostKey={hostKey}
        session={session}
        name={name}
        harness={harness}
        working={ownWorking}
        catchingUp={catchingUp}
        onSteer={steers.steer}
      />
    </>
  );

  return (
    <PaneBody
      {...props}
      shown={{ ...shown, card }}
      working={card.subagent.status === "working" || ownWorking}
      polaris={{ session, pending: steers.pending, renderUser: steers.renderUser, footer }}
    />
  );
};

export const SubagentPane = (props: SubagentPaneProps) => {
  const session = polarisSource(props.shown.card.subagent)?.sessionId;

  return session === undefined ? (
    <PaneBody {...props} working={props.shown.card.subagent.status === "working"} polaris={null} />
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
  polaris,
}: SubagentPaneProps & {
  /** It works now: the roster says so, or a Polaris Subagent's own session runs a Turn. */
  readonly working: boolean;
  readonly polaris: PolarisParts | null;
}) => {
  const { card } = shown;
  const { away } = useHostAway(target.hostKey);
  // Its Host away or its feed catching up: what shows is kept, dimmed and stilled.
  const stale = feedStill(card.feed);
  // Nothing here is live: the moon and the clock stand still.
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
            <SubagentByline subagent={subagent} className="min-w-0 shrink" />
          </span>
          <span className="text-label text-text-strong truncate">{subagent.title}</span>
        </div>
        <span
          className="text-caption text-text-subtle max-w-[45%] min-w-0 shrink truncate"
          data-testid="subagent-status"
        >
          {stale
            ? (away ?? CATCHING_UP)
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
            session={polaris?.session ?? null}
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
            <SubagentTranscript
              card={card}
              ctx={{ hue: harness, onOpenDiff, renderUser: polaris?.renderUser }}
              taskClamp={false}
            />
          </StillContext.Provider>
        </SessionTargetContext.Provider>
        <div ref={reportRef} data-testid="subagent-pane-report">
          <SubagentReport card={card} className="border-hairline mt-1.5 border-t pt-3" />
        </div>
        {polaris?.pending}
      </div>
      {polaris?.footer}
    </div>
  );
};
