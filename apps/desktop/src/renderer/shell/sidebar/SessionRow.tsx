import type { Worktree } from "@polaris/protocol";
import { BranchIcon, cn, Row } from "@polaris/ui";
import { type KeyboardEvent, type ReactElement, useMemo } from "react";
import { slots } from "../../app/slots.tsx";
import { rowWaiting, type Waiting, waitingTasks } from "../../features/session/model/background.ts";
import { hasCapability } from "../../features/session/hooks.ts";
import { useLeadConstellation } from "../../features/constellation/hooks.ts";
import {
  ConstellationPeek,
  LivePeek,
  useLiveRun,
  useSpacePeek,
} from "../../features/constellation/ui/peek.tsx";
import { rowEntry } from "../../features/session/model/watchRuns.ts";
import { BackgroundTasksHover } from "../../features/session/ui/background.tsx";
import { SharedTitle } from "../../features/sharing/index.ts";
import { RenameField, SessionMenu, useRenaming } from "../../features/sessions/ui/SessionMenu.tsx";
import type { SessionEntry } from "../../store/hostModel.ts";
import { stageOf, viewedOf } from "../../routes/stage.ts";
import { shownState } from "../../routes/topBar.ts";
import { RowView, rowLabel, rowState, rowTone, sessionRowOf } from "./sessionRowView.ts";
import { ScheduleLine, ScheduleTitle } from "../../features/schedule/index.ts";
import { activityOf, age } from "../copy.ts";
import { SessionGlyph, SessionTile } from "../glyphs.tsx";
import { sessionKey } from "../../store/store.ts";
import { useApp, useSelection, useShellActions } from "../hooks.ts";
import { hasClientCapability } from "../../features/bridge.ts";

export interface SessionRowProps {
  readonly hostKey: string;
  readonly entry: SessionEntry;
  readonly now: number;
  /** Dismissed from Needs You on this Mac: the row shows calm until the session changes. */
  readonly dismissed?: boolean;
}

/** Row's `asChild` can't slot (it renders several children), so the row itself is the button. */
/** ↑/↓ move focus to the previous or next session row in the same sidebar. */
const moveFocus = (from: HTMLElement, by: number) => {
  const rows = [
    ...(from.closest("aside")?.querySelectorAll<HTMLElement>("[data-session-row]") ?? []),
  ];

  const next = rows[rows.indexOf(from) + by];

  next?.focus();
};

export const buttonProps = (select: () => void) => ({
  role: "button",
  tabIndex: 0,
  "data-session-row": "",
  onClick: select,
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      moveFocus(event.currentTarget, event.key === "ArrowDown" ? 1 : -1);

      return;
    }

    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    select();
  },
});

const NOT_WAITING: Waiting = { subagents: [], tasks: [] };

/**
 * What an Idle row waits on; nothing while it needs you. An open session's Subagents come from its
 * roster, so an ended one leaves the count when its card does.
 */
const useWaiting = (hostKey: string, entry: SessionEntry, dismissed: boolean): Waiting => {
  const { session } = entry;
  const asked = shownState(entry, dismissed) === "idle";

  // Only an Idle row reads the feed, so a Working one doesn't re-render on its deltas.
  const turns = useApp((s) =>
    asked ? s.sessions[sessionKey(hostKey, session.id)]?.turns : undefined
  );

  const streams = useApp((s) =>
    hasCapability(
      s.hosts.find((h) => h.key === hostKey),
      "session.subagents"
    )
  );

  return useMemo(
    () => (asked ? rowWaiting(session, turns, streams) : NOT_WAITING),
    [asked, session, turns, streams]
  );
};

/**
 * A row that needs you gets its hover card (the NeedsYouHover slot); one waiting on
 * background tasks lists them.
 */
export const WithHover = ({
  hostKey,
  entry,
  dismissed = false,
  children,
}: {
  readonly hostKey: string;
  readonly entry: SessionEntry;
  readonly dismissed?: boolean;
  readonly children: ReactElement;
}) => {
  const waiting = useWaiting(hostKey, entry, dismissed);
  const view = sessionRowOf({ entry, dismissed, activity: null, waiting });

  return (
    <HoverFor hostKey={hostKey} entry={entry} view={view}>
      {children}
    </HoverFor>
  );
};

/** The hover card a row's view calls for; the rows pass the view they already drew from. */
const HoverFor = ({
  hostKey,
  entry,
  view,
  children,
}: {
  readonly hostKey: string;
  readonly entry: SessionEntry;
  readonly view: RowView;
  readonly children: ReactElement;
}) =>
  RowView.$match(view, {
    NeedsYou: () => (
      <slots.NeedsYouHover hostKey={hostKey} sessionId={entry.session.id}>
        {children}
      </slots.NeedsYouHover>
    ),
    Waiting: (shown) => (
      <BackgroundTasksHover tasks={waitingTasks(shown.waiting)} side="right">
        {children}
      </BackgroundTasksHover>
    ),
    Plain: () => children,
  });

/**
 * A row whose session is using an app previews its live view on Space (Paper CU5); a Lead's
 * Space stays the Constellation's.
 */
const useLivePeekRow = (hostKey: string, entry: SessionEntry, lead: boolean) => {
  const peek = useSpacePeek();
  const run = useLiveRun(hostKey, entry.session.id);
  const on = !lead && run !== null && hasClientCapability("computerUse");

  return {
    rowProps: (onKeyDown: (event: KeyboardEvent<HTMLElement>) => void) =>
      on ? { ...peek.rowProps, onKeyDown: peek.keyDown(onKeyDown) } : {},
    wrap: (row: ReactElement) =>
      on ? (
        <LivePeek
          hostKey={hostKey}
          sessionId={entry.session.id}
          run={run}
          open={peek.open}
          onOpenChange={peek.setOpen}
        >
          {row}
        </LivePeek>
      ) : (
        row
      ),
  };
};

/** The row's session is the one on stage (`viewedOf`), not merely the one chosen. */
export const useOnStage = (hostKey: string, sessionId: string) => {
  const viewed = viewedOf(stageOf(useSelection()));

  return viewed?.hostKey === hostKey && viewed.sessionId === sessionId;
};

/** DESIGN.md, Session rows: Harness tile with the state inside, title, what it's doing, age. */
export const SessionRow = ({ hostKey, entry: live, now, dismissed = false }: SessionRowProps) => {
  const entry = rowEntry(live);
  const { selectSession } = useShellActions();
  const density = useApp((s) => s.density);
  const selected = useOnStage(hostKey, entry.session.id);
  const { session } = entry;
  const waiting = useWaiting(hostKey, entry, dismissed);

  // What a Working session is doing now, from its feed if open; a string, so deltas don't re-render.
  const activity = useApp((s) =>
    session.state === "working" ? activityOf(s.sessions[sessionKey(hostKey, session.id)]) : null
  );

  const view = sessionRowOf({ entry, dismissed, activity, waiting });
  const state = rowState(view);

  const rename = useRenaming();
  const lead = useLeadConstellation(hostKey, session.id) !== null;
  const livePeek = useLivePeekRow(hostKey, entry, lead);
  const button = buttonProps(() => selectSession({ hostKey, sessionId: session.id }));

  return (
    <HoverFor hostKey={hostKey} entry={entry} view={view}>
      <SessionMenu hostKey={hostKey} entry={entry} onRename={rename.start}>
        {livePeek.wrap(
          <Row
            {...button}
            {...livePeek.rowProps(button.onKeyDown)}
            aria-current={selected}
            data-state={state}
            variant="session"
            selected={selected}
            tone={rowTone(view)}
            leading={
              <SessionTile
                state={state}
                harness={session.harness}
                density={density}
                celestial={session.celestial}
                lead={lead}
              />
            }
            title={
              rename.renaming ? (
                <RenameField hostKey={hostKey} entry={entry} onDone={rename.stop} />
              ) : (
                <ScheduleTitle starter={session.starter} shown={density === "compact"}>
                  <SharedTitle hostKey={hostKey} sessionId={session.id}>
                    {session.title || "Untitled session"}
                  </SharedTitle>
                </ScheduleTitle>
              )
            }
            description={
              <ScheduleLine hostKey={hostKey} starter={session.starter}>
                {view.line}
              </ScheduleLine>
            }
            meta={
              <span data-testid="row-state" data-state={state} aria-label={rowLabel(view)}>
                {/* Compact drops the second line, so the wait takes the age's place. */}
                {RowView.$is("Waiting")(view) && density === "compact"
                  ? "waiting"
                  : age(session.createdAt, now)}
              </span>
            }
          />
        )}
      </SessionMenu>
    </HoverFor>
  );
};

/** A compact one-line session row (machine groups, "Needs you elsewhere"). */
export const CompactSessionRow = ({
  hostKey,
  entry: live,
  meta,
  dismissed = false,
}: SessionRowProps & { readonly meta: string }) => {
  const entry = rowEntry(live);
  const { selectSession } = useShellActions();
  const selected = useOnStage(hostKey, entry.session.id);

  const view = sessionRowOf({
    entry,
    dismissed,
    activity: null,
    waiting: useWaiting(hostKey, entry, dismissed),
  });

  const state = rowState(view);
  const rename = useRenaming();
  // A Lead outside its group (machine groups, Pinned, Needs you elsewhere) still previews on Space.
  const lead = useLeadConstellation(hostKey, entry.session.id) !== null;
  const peek = useSpacePeek();
  const livePeek = useLivePeekRow(hostKey, entry, lead);
  const button = buttonProps(() => selectSession({ hostKey, sessionId: entry.session.id }));

  const row = (
    <Row
      {...button}
      {...livePeek.rowProps(button.onKeyDown)}
      {...(lead ? { ...peek.rowProps, onKeyDown: peek.keyDown(button.onKeyDown) } : {})}
      aria-current={selected}
      data-state={state}
      selected={selected}
      // DESIGN.md Session rows: the selected row is the raised card, grouped rows too.
      className={cn(selected && "border-hairline bg-row-selected hover:bg-row-selected")}
      tone={rowTone(view)}
      leading={
        <span className="flex size-4 items-center justify-center">
          <SessionGlyph state={state} harness={entry.session.harness} size={14} />
        </span>
      }
      title={
        rename.renaming ? (
          <RenameField hostKey={hostKey} entry={entry} onDone={rename.stop} />
        ) : (
          <ScheduleTitle starter={entry.session.starter}>
            <SharedTitle hostKey={hostKey} sessionId={entry.session.id}>
              {entry.session.title || "Untitled session"}
            </SharedTitle>
          </ScheduleTitle>
        )
      }
      meta={meta}
    />
  );

  return (
    <HoverFor hostKey={hostKey} entry={entry} view={view}>
      <SessionMenu hostKey={hostKey} entry={entry} onRename={rename.start}>
        {lead ? (
          <ConstellationPeek
            hostKey={hostKey}
            leadSessionId={entry.session.id}
            open={peek.open}
            onOpenChange={peek.setOpen}
          >
            {row}
          </ConstellationPeek>
        ) : (
          livePeek.wrap(row)
        )}
      </SessionMenu>
    </HoverFor>
  );
};

/** Worktrees a session created, nested under its row as tree rows. */
export const WorktreeRows = ({ worktrees }: { readonly worktrees: ReadonlyArray<Worktree> }) =>
  worktrees.length === 0 ? null : (
    <ul className="flex flex-col pl-[calc(var(--density-harness-tile)+var(--density-row-x))]">
      {worktrees.map((wt) => (
        <li
          key={wt.id}
          title={wt.path}
          className={cn(
            "flex h-tree-row items-center gap-1.5 px-row-x text-caption text-text-subtle"
          )}
        >
          <BranchIcon size={12} className="text-text-faint shrink-0" />
          <span className="text-code-inline truncate font-mono">
            {wt.branch ?? wt.head.slice(0, 7)}
          </span>
        </li>
      ))}
    </ul>
  );
