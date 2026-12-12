/**
 * The Workspace's session list in the sidebar (the shell's `SessionList` slot): Pinned, then
 * the sessions (Active or Newest, ENG-609), Reviews (Paper 12), then Archived (ENG-679); Leads nest
 * their workers (C1), and a Navigator nests its Lead (ADR 0124).
 */
import { SectionHeader } from "@polaris/ui";
import { Match } from "effect";
import { useMemo } from "react";
import { useApp, useNav } from "../../../shell/hooks.ts";
import { SessionRow, WorktreeRows } from "../../../shell/sidebar/SessionRow.tsx";
import { inboxKey, useDismissedSessions } from "../../needs-you/index.ts";
import type { HostModel, SessionEntry } from "../../../store/hostModel.ts";
import {
  lookupIn,
  type SetupLookup,
  setupLookupIn,
  sidebarItems,
  type WorkerLookup,
} from "../model/leadGroups.ts";
import { sectionsOf } from "../model/sections.ts";
import { byTier, groupTierOf, navigatorTierOf, type Tier, tierOf } from "../model/tiers.ts";
import { useConstellations } from "../source.ts";
import { ArchivedGroup } from "./Archived.tsx";
import { LeadGroup } from "./LeadGroup.tsx";
import { NavigatorGroup } from "./NavigatorGroup.tsx";
import { ReviewsGroup, reviewsKey } from "./Reviews.tsx";
import { SortMenu, TieredItems } from "./SessionSort.tsx";

export interface SessionListProps {
  readonly hostKey: string;
  readonly model: HostModel;
  /** The Workspace's active sessions, in sidebar order. */
  readonly entries: ReadonlyArray<SessionEntry>;
  readonly now: number;
  /** Folds this list's Reviews group (`workspaceKey`). */
  readonly scope: string;
  /** Under an empty Sessions header: "None in polaris". */
  readonly empty: string;
  /** Shows the Workspace's archived sessions at the foot (ENG-679). */
  readonly workspaceId?: string;
}

/** Finds a worker's session on whichever Host runs it (`Attempt.hostId`). */
export const useWorkerLookup = (): WorkerLookup => {
  const hosts = useApp((s) => s.hosts);
  const models = useApp((s) => s.hostModels);

  return useMemo(() => lookupIn(hosts, models), [hosts, models]);
};

/** Finds workers still in worktree setup (no Attempt yet) on every Host. */
export const useSetupLookup = (): SetupLookup => {
  const hosts = useApp((s) => s.hosts);
  const models = useApp((s) => s.hostModels);

  return useMemo(() => setupLookupIn(hosts, models), [hosts, models]);
};

const worktreesBy = (model: HostModel, entry: SessionEntry) =>
  [...model.worktrees.values()].filter((w) => w.createdBySessionId === entry.session.id);

type Item = ReturnType<typeof sidebarItems>["items"][number];

const entryOf = Match.type<Item>().pipe(
  Match.discriminatorsExhaustive("kind")({
    session: (item) => item.entry,
    lead: (item) => item.group.lead,
    navigator: (item) => item.group.navigator,
  })
);

/** Constellation items are never dismissed, so only a plain session reads `quiet`. */
const itemTierIn = (hostKey: string, dismissed: ReadonlySet<string>) =>
  Match.type<Item>().pipe(
    Match.discriminatorsExhaustive("kind")({
      session: (item): Tier =>
        tierOf(item.entry, dismissed.has(inboxKey(hostKey, item.entry.session.id))),
      lead: (item): Tier => groupTierOf(item.group),
      navigator: (item): Tier => navigatorTierOf(item.group),
    })
  );

const itemKey = Match.type<Item>().pipe(
  Match.discriminatorsExhaustive("kind")({
    session: (item) => `${item.entry.session.id}`,
    lead: (item) => item.group.key,
    navigator: (item) => item.group.key,
  })
);

const Items = ({
  hostKey,
  model,
  items,
  now,
  dismissed,
}: {
  readonly hostKey: string;
  readonly model: HostModel;
  readonly items: ReadonlyArray<Item>;
  readonly now: number;
  readonly dismissed: ReadonlySet<string>;
}) =>
  items.map(
    Match.type<Item>().pipe(
      Match.discriminatorsExhaustive("kind")({
        navigator: (item) => (
          <NavigatorGroup key={item.group.key} hostKey={hostKey} group={item.group} now={now} />
        ),
        lead: (item) => (
          <LeadGroup key={item.group.key} hostKey={hostKey} group={item.group} now={now} />
        ),
        session: (item) => (
          <div key={item.entry.session.id} className="flex flex-col">
            <SessionRow
              hostKey={hostKey}
              entry={item.entry}
              now={now}
              dismissed={dismissed.has(inboxKey(hostKey, item.entry.session.id))}
            />
            <WorktreeRows worktrees={worktreesBy(model, item.entry)} />
          </div>
        ),
      })
    )
  );

export const SessionList = ({
  hostKey,
  model,
  entries,
  now,
  scope,
  empty,
  workspaceId,
}: SessionListProps) => {
  const views = useConstellations(hostKey);
  const lookup = useWorkerLookup();
  const setups = useSetupLookup();
  const sort = useNav((s) => s.sessionSort);
  const dismissed = useDismissedSessions();
  const itemTier = useMemo(() => itemTierIn(hostKey, dismissed), [hostKey, dismissed]);

  const { pinned, sessions, reviews } = useMemo(
    () => sectionsOf(sidebarItems({ hostKey, entries, views, lookup, setups }).items, entryOf),
    [hostKey, entries, views, lookup, setups]
  );

  return (
    <>
      {pinned.length === 0 ? null : (
        <>
          <SectionHeader>Pinned</SectionHeader>
          <Items hostKey={hostKey} model={model} items={pinned} now={now} dismissed={dismissed} />
        </>
      )}
      <SectionHeader
        className={pinned.length === 0 ? undefined : "pt-2"}
        empty={sessions.length === 0 ? empty : undefined}
        action={<SortMenu />}
      >
        Sessions
      </SectionHeader>
      {sort === "newest" ? (
        <Items hostKey={hostKey} model={model} items={sessions} now={now} dismissed={dismissed} />
      ) : (
        <TieredItems
          items={byTier(sessions, itemTier)}
          keyOf={itemKey}
          tierOf={itemTier}
          render={(items) => (
            <Items hostKey={hostKey} model={model} items={items} now={now} dismissed={dismissed} />
          )}
        />
      )}
      <ReviewsGroup
        foldKey={reviewsKey(scope)}
        entries={reviews.map(entryOf)}
        quiet={(e) => dismissed.has(inboxKey(hostKey, e.session.id))}
      >
        <Items hostKey={hostKey} model={model} items={reviews} now={now} dismissed={dismissed} />
      </ReviewsGroup>
      {workspaceId === undefined ? null : (
        <ArchivedGroup
          hostKey={hostKey}
          model={model}
          workspaceId={workspaceId}
          scope={scope}
          now={now}
        />
      )}
    </>
  );
};

/** "2 constellations" for the sidebar footer, or null with none in the Workspace. */
export const useConstellationCount = (hostKey: string | null, workspaceId: string | null) => {
  const views = useConstellations(hostKey);

  return views.filter(
    (v) => v.constellation.workspaceId === workspaceId && v.constellation.state !== "archived"
  ).length;
};
