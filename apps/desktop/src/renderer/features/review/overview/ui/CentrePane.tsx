/**
 * Review's centre pane with its tabs (Paper R9): Overview, Changes (the diff, kept mounted
 * so it keeps its place), Conversation, Commits and Checks. Every Review opens on Overview;
 * revealing a place in the diff switches to Changes.
 */
import { cn } from "@polaris/ui";
import { Match } from "effect";
import { type ReactNode, useEffect, useState } from "react";
import type { OpenPull } from "../../../../../shared/api.ts";
import type { PullDetailView } from "../../../../../shared/github.ts";
import { useStore } from "zustand";
import { useCommands, useShellActions } from "../../../../shell/hooks.ts";
import { runRiskSummary, useRisk } from "../../../risk/data/riskStore.ts";
import { runWalkthrough, stopWalkthrough } from "../data/actions.ts";
import { useRiskRequest } from "../../../risk/data/request.ts";
import { refreshPullDetail, usePullDetailState } from "../../data/pullDetail.ts";
import { emptySurface, type ReviewSlotProps, surfaceStore } from "../../surface.ts";
import { useReveal } from "../../model/reveal.ts";
import { overviewOf, useWalkthroughs } from "../data/overview.ts";
import { count } from "../model/copy.ts";
import { setCommitScope, useCommitScope } from "../model/scope.ts";
import {
  cycleTab,
  PULL_TABS,
  SESSION_TABS,
  setTab,
  type TabId,
  tabFigures,
  useTab,
} from "../model/tabs.ts";
import { newSince } from "../model/timeline.ts";
import { PaneView, paneViewOf } from "../model/pane.ts";
import type { PullOverviewView } from "../model/types.ts";
import { shortSha } from "../model/botSummary.ts";
import { Checks } from "./Checks.tsx";
import { Commits } from "./Commits.tsx";
import { Conversation } from "./Conversation.tsx";
import { PullOverview, SessionOverview } from "./OverviewTab.tsx";
import { TabBar } from "./TabBar.tsx";
import type { WalkthroughActions } from "./Walkthrough.tsx";
import { hasClientCapability } from "../../../bridge.ts";
import { walkthroughActionsFor } from "../model/walkthroughClient.ts";
import type { PromptTurn } from "../model/prompts.ts";

export interface SessionInfo {
  readonly where: string;
  readonly scope: string;
  /** Each Daemon Turn's number as the UI shows it, by index, for the prompts. */
  readonly turns: ReadonlyMap<number, PromptTurn>;
  readonly onOpenSession: () => void;
}

export interface CentrePaneProps {
  readonly subjectKey: string;
  readonly slotProps: ReviewSlotProps;
  /** The diff, or what stands in for it. */
  readonly changes: ReactNode;
  readonly files: number | null;
  readonly viewed: number | null;
  readonly session: SessionInfo | null;
  /** The checkout's merge base: the first commit's parent when Commits narrows Changes. */
  readonly mergeBase: string | null;
}

const useNow = () => {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);

    return () => clearInterval(timer);
  }, []);

  return now;
};

/** Revealing a place in the diff (a finding, a path, a comment) shows Changes. */
const useRevealShowsChanges = (subjectKey: string) => {
  const revealing = useReveal(subjectKey);
  const nonce = revealing.matches("asked") ? (revealing.context.request?.nonce ?? null) : null;

  useEffect(() => {
    if (nonce !== null) setTab(subjectKey, "changes");
  }, [nonce, subjectKey]);
};

const useTabKeys = (subjectKey: string, tabs: ReadonlyArray<TabId>, current: TabId) => {
  const commands = useCommands();

  useEffect(() => {
    return commands.register({
      "review.nextTab": { run: () => setTab(subjectKey, cycleTab(tabs, current, 1)) },
      "review.previousTab": { run: () => setTab(subjectKey, cycleTab(tabs, current, -1)) },
    });
  }, [commands, subjectKey, tabs, current]);
};

const ScopeStrip = ({ subjectKey }: { readonly subjectKey: string }) => {
  const scope = useCommitScope(subjectKey);

  if (scope === null) return null;

  return (
    <div
      className="border-hairline bg-surface-sunken gap-gap px-panel flex h-9 shrink-0 items-center border-b"
      data-testid="commit-scope"
    >
      <span className="text-caption text-text-subtle">Showing</span>
      <span className="text-code-inline text-text-default font-mono">{shortSha(scope.oid)}</span>
      <span className="text-caption text-text-default min-w-0 flex-1 truncate">
        {scope.headline}
      </span>
      <button
        type="button"
        onClick={() => setCommitScope(subjectKey, null)}
        className="text-caption text-text-default hover:text-text-strong cursor-default font-medium"
      >
        All changes
      </button>
    </div>
  );
};

const jumpLabelOf = (tab: TabId, newCommits: number) => {
  if (tab === "changes") return null;

  return newCommits > 0 ? `Review ${count(newCommits, "new commit")}` : "Review changes";
};

const Scroll = ({ tab, children }: { readonly tab: TabId; readonly children: ReactNode }) => (
  <div
    role="tabpanel"
    id={`review-panel-${tab}`}
    aria-labelledby={`review-tab-${tab}`}
    className="absolute inset-0 overflow-y-auto"
  >
    {children}
  </div>
);

/** Commits pushed since the viewer's last review, for "Review 2 new commits". */
const commitsSince = (overview: PullOverviewView | null) => {
  const oid = overview?.viewerLastReview?.commitOid ?? null;

  if (overview === null || oid === null) return 0;
  const at = overview.commits.findIndex((c) => c.oid === oid);

  return at === -1 ? 0 : overview.commits.length - 1 - at;
};

const newsOf = (overview: PullOverviewView | null) => {
  const news: Partial<Record<TabId, string>> = {};

  const fresh =
    overview === null ? [] : newSince(overview.timeline, overview.viewerLastReview?.at ?? null);

  if (fresh.length > 0) news.conversation = `${fresh.length} new`;

  return news;
};

const hintsOf = (files: number | null, viewed: number | null) => {
  const hints: Partial<Record<TabId, string>> = {};

  if (files !== null) hints.changes = `${count(files, "file")}, ${viewed ?? 0} viewed`;

  return hints;
};

/** The walkthrough's actions; "Not now" hides an ask for this head until the Review reopens. */
const useWalkthroughModel = (
  subjectKey: string,
  slotProps: ReviewSlotProps,
  pick: (tab: TabId) => void
) => {
  const actions = useShellActions();
  const walkthroughs = useWalkthroughs(subjectKey);
  const request = useRiskRequest(slotProps);
  const [notNow, setNotNow] = useState<string | null>(null);
  const risk = useRisk(subjectKey);
  const run = request === null ? null : () => void runRiskSummary(subjectKey, request, true);
  const ran = risk.kind === "ready" ? { hostKey: risk.hostKey, summaryId: risk.summary.id } : null;

  const all: WalkthroughActions = {
    onRun: run,
    onNotNow: () => setNotNow(walkthroughs.full?.head ?? ""),
    onStop: ran === null ? null : () => void stopWalkthrough(ran.hostKey, ran.summaryId),
    onRetry:
      ran === null
        ? run
        : () => void runWalkthrough(ran.hostKey, ran.summaryId, request?.context ?? null),
    onOtherHost: () => actions.openSettings("reviewer"),
    onReviewChanges: () => pick("changes"),
  };

  const actionsOf = walkthroughActionsFor(all, hasClientCapability("localHostRpcs"));
  const asked = walkthroughs.full?.state === "waiting" && walkthroughs.full.head === notNow;

  return { ...actionsOf, walkthroughs: asked ? { ...walkthroughs, full: null } : walkthroughs };
};

interface PanelsProps {
  readonly tab: "conversation" | "commits" | "checks";
  readonly subjectKey: string;
  readonly pull: OpenPull;
  readonly detail: PullDetailView;
  readonly overview: PullOverviewView;
  readonly paths: ReadonlyArray<string>;
  readonly now: number;
  readonly mergeBase: string | null;
  readonly pick: (tab: TabId) => void;
}

/** A pull request's Conversation, Commits and Checks. */
const PullPanel = ({
  tab,
  subjectKey,
  pull,
  detail,
  overview,
  paths,
  now,
  mergeBase,
  pick,
}: PanelsProps) =>
  Match.value(tab).pipe(
    Match.when("conversation", () => (
      <Conversation
        pull={pull}
        subjectKey={subjectKey}
        paths={paths}
        now={now}
        overview={overview}
        viewer={detail.viewerLogin}
        pending={detail.pendingReview !== null}
      />
    )),
    Match.when("commits", () => (
      <Commits
        subjectKey={subjectKey}
        commits={overview.commits}
        mergeBase={mergeBase}
        now={now}
        onPicked={() => pick("changes")}
      />
    )),
    Match.when("checks", () => <Checks runs={overview.checkRuns} />),
    Match.exhaustive
  );

/** A tab's reading column; `tab` names the panel for the TabBar's `aria-controls`. */
const Overview = ({ tab, children }: { readonly tab: TabId; readonly children: ReactNode }) => (
  <Scroll tab={tab}>
    <div className="mx-auto flex w-full max-w-[720px] flex-col px-5 py-4">{children}</div>
  </Scroll>
);

const PullUnreadable = ({
  pull,
  message,
}: {
  readonly pull: OpenPull;
  readonly message: string;
}) => (
  <div
    className="gap-gap flex flex-col items-center py-6 text-center"
    data-testid="pull-unreadable"
  >
    <p className="text-caption text-text-default">Couldn’t read the pull request</p>
    <p className="text-caption text-text-subtle">{message}</p>
    <button
      type="button"
      onClick={() => void refreshPullDetail(pull)}
      className="text-caption text-text-default hover:text-text-strong cursor-default font-medium"
    >
      Try again
    </button>
  </div>
);

const ChangesPanel = ({
  shown,
  subjectKey,
  children,
}: {
  readonly shown: boolean;
  readonly subjectKey: string;
  readonly children: ReactNode;
}) => (
  <div
    role="tabpanel"
    id="review-panel-changes"
    aria-labelledby="review-tab-changes"
    aria-hidden={!shown}
    inert={!shown}
    className={cn("absolute inset-0 flex flex-col", !shown && "invisible")}
  >
    <ScopeStrip subjectKey={subjectKey} />
    {children}
  </div>
);

export const CentrePane = (props: CentrePaneProps) => {
  const { subjectKey, slotProps, changes, files, viewed, session, mergeBase } = props;
  const { subject } = slotProps;
  const tabs = session === null ? PULL_TABS : SESSION_TABS;
  const current = useTab(subjectKey);
  const tab = tabs.includes(current) ? current : "overview";
  const now = useNow();
  const paths = useStore(surfaceStore, (s) => (s[subjectKey] ?? emptySurface).paths);
  const detail = usePullDetailState(subject.kind === "pull" ? subject.pull : NO_PULL);
  const view = paneViewOf({ subject: session === null ? "pull" : "session", tab, detail });
  // The TabBar's counts come from the detail whatever tab is shown, Changes included.
  const overview = session === null && detail.kind === "ok" ? overviewOf(detail.detail) : null;
  const pick = (next: TabId) => setTab(subjectKey, next);
  const walkthrough = useWalkthroughModel(subjectKey, slotProps, pick);

  useRevealShowsChanges(subjectKey);
  useTabKeys(subjectKey, tabs, tab);

  const common = {
    ...walkthrough,
    subjectKey,
    paths,
    now,
    onConversation: () => pick("conversation"),
  };

  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col"
      data-testid="review-centre"
      data-tab={tab}
    >
      <TabBar
        tabs={tabs}
        current={tab}
        figures={tabFigures(files, session === null ? overview : null)}
        hints={hintsOf(files, viewed)}
        news={newsOf(overview)}
        onPick={pick}
        jumpLabel={jumpLabelOf(tab, commitsSince(overview))}
      />
      <div className="relative min-h-0 flex-1">
        <ChangesPanel shown={tab === "changes"} subjectKey={subjectKey}>
          {changes}
        </ChangesPanel>
        {PaneView.$match(view, {
          Changes: () => null,
          SessionOverview: () =>
            session === null ? null : (
              <Overview tab={tab}>
                <SessionOverview {...common} {...session} />
              </Overview>
            ),
          ReadingPull: () => (
            <Overview tab={tab}>
              <p className="text-caption text-text-subtle py-6 text-center">
                Reading the pull request…
              </p>
            </Overview>
          ),
          PullUnreadable: ({ error }) =>
            subject.kind === "pull" ? (
              <Overview tab={tab}>
                <PullUnreadable pull={subject.pull} message={error.message} />
              </Overview>
            ) : null,
          PullTab: (shown) =>
            subject.kind === "pull" && overview !== null ? (
              shown.tab === "overview" ? (
                <Overview tab="overview">
                  <PullOverview
                    {...common}
                    pull={subject.pull}
                    detail={shown.detail}
                    overview={overview}
                  />
                </Overview>
              ) : (
                <Scroll tab={shown.tab}>
                  <PullPanel
                    tab={shown.tab}
                    subjectKey={subjectKey}
                    pull={subject.pull}
                    detail={shown.detail}
                    overview={overview}
                    paths={paths}
                    now={now}
                    mergeBase={mergeBase}
                    pick={pick}
                  />
                </Scroll>
              )
            ) : null,
        })}
      </div>
    </div>
  );
};

const NO_PULL: Pick<OpenPull, "repo" | "number"> = { repo: { owner: "", name: "" }, number: 0 };
