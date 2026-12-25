/**
 * The Constellation tab in a Lead's Output (DESIGN.md, Constellation (DAG)): the header, the
 * rail list (virtualized), filters past 100 Tasks, the key-hint row, the empty state (C7).
 */
import { AnswerAction, LoopAction as LoopCommand } from "@polaris/protocol";
import { Button, cn, ContextMenu, ContextMenuTrigger } from "@polaris/ui";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Match } from "effect";
import { type KeyboardEvent, type Ref, useMemo, useRef } from "react";
import { useHeight } from "./height.ts";
import { openSessionReview } from "../../../routes/review.ts";
import { useApp, useCommands, useShellActions } from "../../../shell/hooks.ts";
import { constellationCommands } from "../client.ts";
import {
  useFacts,
  useLeadBranch,
  useLeaderless,
  useLedConstellations,
  useNavigatedConstellations,
} from "../hooks.ts";
import { unarchiveSession } from "../../session/archive.ts";
import { showLeadTab } from "../leadTab.ts";
import { hostKeyOf } from "../../../store/store.ts";
import {
  type Allowed,
  type AttentionItem,
  attentionItems,
  buildRail,
  foldsAbove,
  railStep,
  type ConstellationRecord,
  LANE_MAX,
  laneWidth,
  type LoopAction,
  nextNeedingYou,
  type RailRow,
  retrySetup,
  segments,
  type TaskRow,
} from "../model/index.ts";
import { useLoadHeld } from "../loadHeld.tsx";
import { type KeyAction, railKey } from "../model/keys.ts";
import {
  draftAbout,
  draftKey,
  leadKey,
  newDraft,
  type LeadUi,
  patchLeadUi,
  showConstellation,
  useLeadUi,
  useViewConstellation,
} from "../state.ts";
import { progressShown, railMarks, TabBody, tabBodyOf } from "../model/tabBody.ts";
import { focusedRowKey, focusedTaskId } from "../model/focusView.ts";
import { ConstellationMark } from "./glyphs.tsx";
import { laneStyle } from "./lane.tsx";
import { Filters, Header, KeyHints, type RowKeys } from "./header.tsx";
import { CompletionCard } from "./stats.tsx";
import { approveClaim, placeOf } from "./claimActions.ts";
import { type MenuActions, RowContextMenu, RowMenu } from "./menu.tsx";
import type { MessageDraft } from "./MessageLead.tsx";
import { LoopWell } from "./loop.tsx";
import { type RowHandlers, RowView } from "./rows.tsx";
import { OutputEmpty } from "../../../shell/OutputEmpty.tsx";
import { useAllowed, useViewer, type Viewer } from "./viewer.ts";
import { useWorkerPeek, WorkerPeek } from "./workerPeek.tsx";

export interface ConstellationTabProps {
  /** The Lead's Host, where the Constellation lives. */
  readonly hostKey: string;
  readonly record: ConstellationRecord;
}

const ESTIMATE = 30;

/** Keys that leave an open worker preview up; any other opens something in its place. */
const KEEPS_PEEK: ReadonlySet<KeyAction["kind"]> = new Set([
  "select",
  "next-needs-you",
  "toggle",
  "round",
]);

const MESSAGE_LEAD: RowKeys = [["m", "message lead"]];

const REVIEW_KEYS: RowKeys = [
  ["a", "accept"],
  ["s", "send back"],
];

const lastHint = (row: RailRow | undefined, allowed: Allowed): RowKeys => {
  if (!allowed.lead) return allowed.message ? MESSAGE_LEAD : [];

  return row?.kind === "task" && row.projection.state === "review" ? REVIEW_KEYS : MESSAGE_LEAD;
};

/** Scrolls a row into view once the virtualizer knows where it is. */
const indexOf = (rows: ReadonlyArray<RailRow>, key: string) => rows.findIndex((r) => r.key === key);

const useTabActions = (
  props: ConstellationTabProps,
  setDraft: (d: MessageDraft | null) => void,
  viewer: Viewer | null,
  allowed: Allowed
) => {
  const { hostKey, record } = props;
  const c = record.constellation;
  const key = leadKey(hostKey, c.leadSessionId);
  const shell = useShellActions();
  const hosts = useApp((s) => s.hosts);
  const commands = useCommands();
  const leadBranch = useLeadBranch(hostKey, c.leadSessionId);

  // A Navigator has no focus in its Intent: a Task opens in its Logbook tab instead.
  const focus = (row: TaskRow) => {
    if (allowed.lead) {
      patchLeadUi(key, () => ({
        focus: { kind: "task", taskId: row.task.id, constellationId: c.id },
        selected: row.key,
      }));

      return;
    }

    patchLeadUi(key, () => ({ selected: row.key }));

    if (viewer !== null) showLeadTab(hostKey, viewer.sessionId, "logbook");
  };

  const menu: MenuActions = {
    onFocus: focus,
    onReview: (row, mode) => {
      if (row.attempt === null || !allowed.lead) return;
      patchLeadUi(key, () => ({
        focus: { kind: "task", taskId: row.task.id, constellationId: c.id },
        selected: row.key,
        review: { attemptId: row.attempt?.id ?? "", mode },
      }));
    },
    onOpenInReview: (row) => {
      const worker = row.attempt === null ? null : hostKeyOf(hosts, row.attempt.hostId);

      if (allowed.lead && worker !== null && row.attempt !== null)
        openSessionReview(shell, worker, row.attempt.sessionId);
    },
    onApprove: (row) => {
      if (row.attempt === null || !allowed.lead) return;
      void approveClaim(hostKey, record, row.attempt, placeOf(row.attempt, leadBranch));
    },
    onMessageLead: (row, authority) => setDraft(draftAbout(row.task.id, row.task.title, authority)),
  };

  const answer = (proposalId: string, accept: boolean) =>
    void constellationCommands.answer(
      hostKey,
      {
        constellationId: c.id,
        action: AnswerAction.cases.Proposal.make({ proposalId, accept, reason: "" }),
      },
      accept ? "Couldn't accept the proposal" : "Couldn't decline the proposal"
    );

  const retry = (row: TaskRow) => {
    if (row.setup === null) return;
    void constellationCommands.dispatch(
      hostKey,
      retrySetup(row.setup, c.hostId),
      `Couldn't retry ${row.task.id}`
    );
  };

  const startWorker = (row: TaskRow) => {
    const worker = row.attempt === null ? null : hostKeyOf(hosts, row.attempt.hostId);

    if (worker === null || row.attempt === null) return;
    void constellationCommands.startWorker(
      worker,
      { constellationId: c.id, attemptId: row.attempt.id },
      `Couldn't start ${row.task.id}`
    );
  };

  const toggle = (group: string, open: boolean) =>
    patchLeadUi(key, (ui) => ({ folds: new Map(ui.folds).set(group, open) }));

  const showRound = (loop: string, round: number) =>
    patchLeadUi(key, (ui) => ({ rounds: new Map(ui.rounds).set(loop, round) }));

  const loopAction = (taskId: string, action: LoopAction) => {
    const loop = c.loops?.find((l) => l.taskId === taskId);

    if (loop === undefined) return;

    const command = Match.value(action).pipe(
      Match.when("raise-cap", () => LoopCommand.cases.RaiseCap.make({ cap: loop.cap + 1 })),
      Match.when("recheck", () => LoopCommand.cases.Recheck.make({})),
      Match.when("end", () => LoopCommand.cases.End.make({ reason: null })),
      Match.exhaustive
    );

    void constellationCommands.loop(
      hostKey,
      { constellationId: c.id, taskId: loop.taskId, action: command },
      action === "end" ? `Couldn't end ${taskId}` : `Couldn't change ${taskId}`
    );
  };

  const messageLead = () => {
    if (!allowed.lead) {
      // A Navigator's note to the Lead, read in its next Turn (ADR 0124).
      if (allowed.message) setDraft(newDraft("Message the lead", "conversation"));

      return;
    }

    patchLeadUi(key, () => ({ focus: null }));
    commands.run("session.focusComposer");
  };

  return {
    key,
    id: c.id,
    menu,
    answer,
    retry,
    startWorker,
    toggle,
    focus,
    messageLead,
    showRound,
    loopAction,
  };
};

type Actions = ReturnType<typeof useTabActions>;

const runKey = (
  action: KeyAction,
  ctx: {
    readonly actions: Actions;
    readonly ui: LeadUi;
    readonly items: ReadonlyArray<AttentionItem>;
    readonly jump: (taskId: string) => void;
    readonly filter: () => void;
    /** The Round a Loop's stepper shows now. */
    readonly shownRound: (loop: string) => number | null;
    readonly allowed: Allowed;
  }
) => {
  const { actions } = ctx;

  if (!ctx.allowed.lead && (action.kind === "review" || action.kind === "handover")) return;

  switch (action.kind) {
    case "select":
      return patchLeadUi(actions.key, () => ({ selected: action.key }));
    case "focus":
      return actions.focus(action.row);
    case "toggle":
      return actions.toggle(action.group, action.open);
    case "handover":
      return patchLeadUi(actions.key, () => ({
        focus: { kind: "handover", revision: action.revision, constellationId: actions.id },
      }));
    case "review":
      return actions.menu.onReview(action.row, action.mode);
    case "next-needs-you": {
      const selected = ctx.ui.selected?.replace(/^task:/, "") ?? null;
      const next = nextNeedingYou(ctx.items, selected);

      return next === null ? undefined : ctx.jump(next);
    }

    case "message-lead":
      return actions.messageLead();
    case "filter":
      return ctx.filter();
    case "back":
      return patchLeadUi(actions.key, () => ({ focus: null, review: null }));
    case "round": {
      const shown = ctx.shownRound(action.loop);

      return shown === null ? undefined : actions.showRound(action.loop, shown + action.by);
    }
  }
};

/**
 * The header's selector and "led by": a Navigator picks among the Constellations it navigates,
 * under its own key, so the Lead's tab keeps what the Lead chose.
 */
const usePicking = (hostKey: string, leadSessionId: string, viewer: Viewer | null) => {
  const navigating = viewer?.role === "navigator";
  const ledHere = useLedConstellations(hostKey, leadSessionId);
  const navigated = useNavigatedConstellations(hostKey, viewer?.sessionId ?? "");

  const leadTitle = useApp(
    (s) => s.hostModels[hostKey]?.sessions.get(leadSessionId)?.session.title ?? null
  );

  return navigating
    ? {
        led: navigated,
        key: leadKey(hostKey, viewer.sessionId),
        ledBy: `led by ${leadTitle ?? "the lead"}`,
      }
    : { led: ledHere, key: leadKey(hostKey, leadSessionId), ledBy: "led by this session" };
};

const Empty = ({ onAdd }: { readonly onAdd: (() => void) | null }) => (
  <OutputEmpty
    testId="constellation-empty"
    icon={<ConstellationMark size={24} />}
    title="No tasks yet"
    fact="Tasks appear here as the lead maps them."
    action={
      onAdd === null ? null : (
        <Button variant="secondary" onClick={onAdd}>
          Add a task
        </Button>
      )
    }
  />
);

const bodyOf = (record: ConstellationRecord, ui: LeadUi, rows: number) =>
  tabBodyOf({
    tasks: record.constellation.tasks.length,
    proposals: record.proposals.length,
    state: record.constellation.state,
    filtering: ui.filter !== "all" || ui.query.trim() !== "",
    rows,
  });

/** Above the rows: the completion card, and the line for a filter that hides every row. */
const RailHead = ({
  body,
  cardRef,
  hostKey,
  record,
}: {
  readonly body: TabBody;
  readonly cardRef: Ref<HTMLDivElement>;
  readonly hostKey: string;
  readonly record: ConstellationRecord;
}) =>
  TabBody.$match(body, {
    NoTasks: () => null,
    Rail: ({ card, nothingMatches }) => (
      <>
        {card ? (
          <div ref={cardRef} className="pt-0.5 pb-2">
            <CompletionCard hostKey={hostKey} record={record} />
          </div>
        ) : null}
        {nothingMatches ? (
          <p className="text-body text-text-subtle px-3 py-6 text-center">No tasks match</p>
        ) : null}
      </>
    ),
  });

export const ConstellationTab = (props: ConstellationTabProps) => {
  const { hostKey, record } = props;
  const c = record.constellation;
  const viewer = useViewer();
  const viewerDraft = draftKey(hostKey, viewer?.sessionId ?? c.leadSessionId);
  const setDraft = (draft: MessageDraft | null) => patchLeadUi(viewerDraft, () => ({ draft }));
  const allowed = useAllowed(c.state);
  const actions = useTabActions(props, setDraft, viewer, allowed);
  const ui = useLeadUi(actions.key);

  useViewConstellation(actions.key, c.id);
  const load = useLoadHeld(record);
  const facts = useFacts(record, load.held);
  const leaderless = useLeaderless(hostKey, c);
  const picking = usePicking(hostKey, c.leadSessionId, viewer);
  const scrollRef = useRef<HTMLDivElement>(null);
  const filterRef = useRef<HTMLInputElement>(null);
  const [cardRef, cardHeight] = useHeight();

  const rail = useMemo(
    () =>
      buildRail(record, facts, {
        folds: ui.folds,
        filter: ui.filter,
        query: ui.query,
        rounds: ui.rounds,
      }),
    [record, facts, ui.folds, ui.filter, ui.query, ui.rounds]
  );

  const items = useMemo(() => attentionItems(rail.tasks, facts), [rail, facts]);
  const strip = useMemo(() => segments(rail.tasks), [rail]);
  const { rows } = rail;
  const step = railStep(rail.depth);
  const marks = railMarks(ui.selected, focusedRowKey(ui.focus, c.id));

  const body = bodyOf(record, ui, rows.length);
  const card = TabBody.$match(body, { NoTasks: () => false, Rail: ({ card: shown }) => shown });
  const above = card ? cardHeight : 0;

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ESTIMATE,
    getItemKey: (index) => rows[index]?.key ?? index,
    overscan: 8,
    paddingStart: 2,
    paddingEnd: 16,
    scrollMargin: above,
  });

  const peek = useWorkerPeek({
    rail: scrollRef,
    rows,
    selected: ui.selected,
    onSelect: (selected) => patchLeadUi(actions.key, () => ({ selected })),
  });

  const jump = (taskId: string) => {
    const rowKey = `task:${taskId}`;

    peek.follow(rowKey);

    for (const fold of foldsAbove(record, taskId)) actions.toggle(fold, true);
    patchLeadUi(actions.key, () => ({ selected: rowKey }));
    requestAnimationFrame(() => {
      const at = indexOf(rail.rows, rowKey);

      if (at >= 0) virtualizer.scrollToIndex(at, { align: "auto" });
    });
  };

  const onJump = (item: AttentionItem) => (item.taskId === null ? undefined : jump(item.taskId));

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target instanceof HTMLInputElement || event.metaKey || event.ctrlKey || event.altKey)
      return;

    if (peek.keyDown(event)) return;
    const action = railKey(event.key, rows, ui.selected, rail.wells);

    if (action === null || (action.kind === "next-needs-you" && items.length === 0)) return;
    event.preventDefault();

    if (!KEEPS_PEEK.has(action.kind)) peek.close();
    runKey(action, {
      actions,
      ui,
      items,
      jump,
      filter: () => filterRef.current?.focus(),
      shownRound,
      allowed,
    });

    if (action.kind === "select") {
      peek.follow(action.key);
      const at = indexOf(rows, action.key);

      if (at >= 0) virtualizer.scrollToIndex(at, { align: "auto" });
    }
  };

  const shownRound = (loop: string) => {
    const row = rows.find((r) => r.kind === "parent" && r.task.id === loop);

    return row?.kind === "parent" && row.loop !== null ? row.loop.shown : null;
  };

  const handlers: RowHandlers = {
    onRound: actions.showRound,
    onLoop: actions.loopAction,
    endConfirm: ui.endConfirm,
    onConfirmEnd: (endConfirm) => patchLeadUi(actions.key, () => ({ endConfirm })),
    onToggleGroup: (group) => {
      const header = rows.find(
        (r) =>
          (r.kind === "group" && r.group === group) || (r.kind === "parent" && r.fold === group)
      );

      actions.toggle(
        group,
        header?.kind === "group" || header?.kind === "parent" ? !header.open : true
      );
    },
    onFocus: actions.focus,
    onReview: actions.menu.onReview,
    onApprove: actions.menu.onApprove,
    onRetrySetup: actions.retry,
    onStartWorker: actions.startWorker,
    onProposal: actions.answer,
    onHandover: (revision) =>
      patchLeadUi(actions.key, () => ({
        focus: { kind: "handover", revision, constellationId: c.id },
      })),
    menu: (row) => (
      <RowMenu
        row={row}
        on={actions.menu}
        allowed={allowed}
        open={ui.menu === row.key}
        onOpenChange={(open) => patchLeadUi(actions.key, () => ({ menu: open ? row.key : null }))}
      />
    ),
  };

  // Only a row on screen can hold the card.
  const peeked = virtualizer
    .getVirtualItems()
    .map((item) => rows[item.index])
    .find((row) => row !== undefined && row.key === peek.open?.key);

  return (
    <section
      aria-label={`Constellation ${c.name}`}
      className="@container flex h-full min-h-0 min-w-0 flex-1 flex-col"
      data-testid="constellation-tab"
    >
      {load.probes}
      <Header
        record={record}
        segments={strip}
        top={items[0] ?? null}
        onJump={onJump}
        hostKey={hostKey}
        progress={progressShown(body)}
        statsOpen={ui.stats}
        onStatsOpen={(stats) => patchLeadUi(actions.key, () => ({ stats }))}
        ledBy={picking.ledBy}
        onUnarchiveLead={leaderless ? () => void unarchiveSession(hostKey, c.leadSessionId) : null}
        picker={{
          led: picking.led,
          harness: facts.lead.harness,
          onPick: (id) =>
            showConstellation(
              picking.key,
              id,
              picking.led.map((l) => l.id)
            ),
        }}
      />
      {rail.large ? (
        <Filters
          rail={rail}
          filter={ui.filter}
          query={ui.query}
          onFilter={(filter) => patchLeadUi(actions.key, () => ({ filter }))}
          onQuery={(query) => patchLeadUi(actions.key, () => ({ query }))}
          inputRef={filterRef}
        />
      ) : null}
      {TabBody.$match(body, {
        NoTasks: () => (
          <Empty
            onAdd={
              allowed.message
                ? () => setDraft(newDraft("Add a task", "conversation", "Add a task: "))
                : null
            }
          />
        ),
        Rail: () => (
          <div
            ref={scrollRef}
            role="list"
            aria-label="Tasks"
            tabIndex={0}
            onKeyDown={onKeyDown}
            {...peek.railProps}
            className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain px-1"
            style={laneStyle(laneWidth(rail.ids, LANE_MAX.tab))}
            data-testid="constellation-rail"
          >
            <RailHead body={body} cardRef={cardRef} hostKey={hostKey} record={record} />
            <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
              {virtualizer.getVirtualItems().map((item) => {
                const row = rows[item.index];

                if (row === undefined) return null;
                const selected = row.key === marks.current;
                const focused = row.key === marks.focused;
                const well = rail.wells.get(row.key);

                const body = (
                  <div
                    role="listitem"
                    aria-current={selected ? "true" : undefined}
                    data-selected={selected ? "" : undefined}
                    className={cn(
                      "group/row rounded-row relative",
                      selected && "bg-fill-selected/60",
                      focused && "bg-fill-selected/30",
                      row.kind === "task" && "hover:bg-fill-hover/60"
                    )}
                    onClick={(e) => {
                      if (e.target instanceof Element && e.target.closest("button") !== null)
                        return;
                      patchLeadUi(actions.key, () => ({ selected: row.key }));

                      // A Navigator's click only selects: its Logbook tab follows the selection.
                      if (row.kind === "task" && allowed.lead) actions.focus(row);
                    }}
                  >
                    {well === undefined ? null : <LoopWell part={well} step={step} />}
                    <RowView row={row} on={handlers} large={rail.large} step={step} />
                  </div>
                );

                return (
                  <div
                    key={item.key}
                    ref={virtualizer.measureElement}
                    data-index={item.index}
                    data-row-key={row.key}
                    className="absolute top-0 left-0 w-full"
                    style={{ transform: `translateY(${item.start - above}px)` }}
                  >
                    {row.kind === "task" && row.attempt !== null ? (
                      <ContextMenu>
                        <ContextMenuTrigger asChild>{body}</ContextMenuTrigger>
                        <RowContextMenu row={row} on={actions.menu} allowed={allowed} />
                      </ContextMenu>
                    ) : (
                      body
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        ),
      })}
      {peeked?.kind === "task" && peek.open !== null ? (
        <WorkerPeek
          rail={scrollRef}
          record={record}
          row={peeked}
          side={peek.open.side}
          facts={facts}
          enter={allowed.lead ? "focus" : "logbook"}
          onOpen={() => {
            peek.close();
            actions.focus(peeked);
          }}
          onClose={peek.close}
        />
      ) : null}
      <KeyHints
        loops={(c.loops ?? []).length > 0}
        enter={allowed.lead ? "focus" : "logbook"}
        last={
          allowed.lead && focusedTaskId(ui.focus, c.id) !== null
            ? MESSAGE_LEAD
            : lastHint(
                rows.find((r) => r.key === ui.selected),
                allowed
              )
        }
      />
    </section>
  );
};
