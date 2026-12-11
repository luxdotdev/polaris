/**
 * Vulnerabilities (ENG-1086; DESIGN.md, Vulnerabilities; Paper "Polaris — Vulnerabilities"
 * V1–V5): Requests' shell for the selected Workspace. The sidebar on the ground over the horizon,
 * then one panel: its header, the list beside the open record or Sweep, and the status bar.
 */
import type {
  Sweep,
  SweepId,
  Vulnerability,
  VulnerabilityId,
  WorkspaceId,
} from "@polaris/protocol";
import { Button, cn, EmptyState, Horizon, PixelAlertIcon, PixelHourglassIcon } from "@polaris/ui";
import type { AwayState } from "@polaris/view-state";
import { Option } from "effect";
import type { ReactNode } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { IpcError } from "../../../../shared/api.ts";
import { useApp, useSelection, useShellActions } from "../../../shell/hooks.ts";
import { TopBar } from "../../../shell/TopBar.tsx";
import { useVulnerabilitiesIntent, vulnerabilitiesRoute } from "../../../routes/vulnerabilities.ts";
import { polaris } from "../../bridge.ts";
import { useOpenInEditor } from "../../editor-links/useOpenInEditor.ts";
import { useVulnerabilityBook } from "../data/hooks.tsx";
import { listHeading, sweepLabel } from "../model/copy.ts";
import { DEFAULT_FACETS, revealFacets, shown } from "../model/facets.ts";
import { EMPTY_BOOK, type VulnerabilitiesAt, type VulnerabilityBook } from "../model/feed.ts";
import {
  focusVulnerability,
  linkProblemStore,
  readView,
  updateView,
  useLinkProblem,
  useVulnerabilitiesView,
} from "../model/store.ts";
import { decodeIntent, type LinkProblem, linkProblem } from "../model/intent.ts";
import {
  detailPaneOf,
  DetailPaneView,
  sidebarOf,
  vulnerabilitiesErrorFact,
  vulnerabilitiesViewOf,
  VulnerabilitiesWorkbenchView,
} from "../model/view.ts";
import { Age } from "./bits.tsx";
import { Detail } from "./detail/Detail.tsx";
import { forgetSettledSweepStart } from "../model/sweepStart.ts";
import { NoSweepsYet } from "./Empty.tsx";
import { VulnerabilityList } from "./List.tsx";
import { VulnerabilitiesSidebar } from "./Sidebar.tsx";
import { StartSweepButton } from "./StartSweep.tsx";
import { FeedErrorBanner, HostAwayBanner, HostAwayPanel } from "./States.tsx";
import { VulnerabilitiesStatusBar } from "./StatusBar.tsx";
import { sweepMatches } from "./SweepFacets.tsx";
import { SweepDetail, SweepList } from "./Sweeps.tsx";

const Centered = ({
  testId,
  icon,
  title,
  fact,
}: {
  readonly testId: string;
  readonly icon: ReactNode;
  readonly title: string;
  readonly fact: string;
}) => (
  <div className="grid flex-1 place-items-center" data-testid={testId}>
    <EmptyState icon={icon} title={title} fact={fact} />
  </div>
);

/** "Last sweep 2h ago · S5", or how many run now. */
const LastSweep = ({ sweeps }: { readonly sweeps: ReadonlyArray<Sweep> }) => {
  const running = sweeps.filter((s) => s.endedAt === null).length;
  const last = sweeps.findLast((s) => s.endedAt !== null);

  if (running > 0)
    return <span className="text-caption text-text-subtle">{running} running now</span>;

  if (last?.endedAt == null) return null;

  return (
    <span className="text-caption text-text-subtle flex items-center gap-1">
      Last sweep <Age at={last.endedAt} /> ago · {sweepLabel(last.id)}
    </span>
  );
};

interface PanelProps {
  readonly at: VulnerabilitiesAt;
  readonly book: VulnerabilityBook;
}

interface ActProps {
  /** False while the Host is away (`canAct` from the workbench view). */
  readonly canAct: boolean;
}

const useHandlers = (at: VulnerabilitiesAt) => {
  const { selectSession } = useShellActions();
  const openInEditor = useOpenInEditor();
  const root = useApp((s) => s.hostModels[at.hostKey]?.workspaces.get(at.workspaceId)?.path);

  return {
    onOpenSession: (sessionId: Parameters<typeof selectSession>[0]["sessionId"]) =>
      selectSession({ hostKey: at.hostKey, sessionId }),
    onOpenLocation: (path: string, line: number | null) =>
      void openInEditor({
        hostKey: at.hostKey,
        path,
        root: root ?? null,
        workspaceId: at.workspaceId,
        line,
      }),
    onOpenSweep: (sweep: Sweep) => updateView(at, { tab: "sweeps", openSweep: sweep.id }),
    onShowFound: (sweep: Sweep) =>
      updateView(at, {
        tab: "vulnerabilities",
        open: null,
        facets: { ...DEFAULT_FACETS, status: null, sweep: sweep.id },
      }),
    onOpenVulnerability: (v: Vulnerability) =>
      updateView(at, {
        tab: "vulnerabilities",
        open: v.id,
        facets: { ...readView(at).facets, status: v.status },
      }),
  };
};

/** A record a link asked for: once the feed has it, select it and clear facets that hide it. */
const useReveal = (at: VulnerabilitiesAt, book: VulnerabilityBook) => {
  const focus = useVulnerabilitiesView(at).focus;

  useEffect(() => {
    if (focus === null) return;
    const v = book.vulnerabilities.find((r) => r.id === focus);

    if (v === undefined) updateView(at, { focus: null, open: null, missing: focus });
    else updateView(at, { focus: null, open: v.id, facets: revealFacets(v, readView(at).facets) });
  }, [at, book, focus]);
};

const VulnerabilitiesPanel = ({ at, book, canAct }: PanelProps & ActProps) => {
  const view = useVulnerabilitiesView(at);
  const list = useMemo(() => shown(book.vulnerabilities, view.facets), [book, view.facets]);

  useReveal(at, book);

  const open: Vulnerability | undefined =
    view.missing === null
      ? (book.vulnerabilities.find((v) => v.id === view.open) ?? list[0])
      : undefined;

  const handlers = useHandlers(at);
  const detail = detailPaneOf({ missing: view.missing, open });

  return (
    <div className="flex min-h-0 flex-1">
      <div className="border-hairline flex w-[46%] min-w-[360px] flex-col border-r">
        <VulnerabilityList
          shown={list}
          all={book.vulnerabilities}
          facets={view.facets}
          openId={open?.id ?? null}
          onOpen={(id: VulnerabilityId) => updateView(at, { open: id, missing: null })}
          onShowAll={() => updateView(at, { facets: { ...view.facets, status: null } })}
        />
      </div>
      {DetailPaneView.$match(detail, {
        Missing: ({ id }) => (
          <Centered
            testId="vulnerability-missing"
            icon={<PixelAlertIcon size={24} className="text-text-strong" />}
            title={`${id} isn’t in this workspace`}
            fact="It may have been merged into another record, or recorded on another host."
          />
        ),
        Record: ({ v }) => (
          <Detail key={v.id} at={at} v={v} sweeps={book.sweeps} hostAway={!canAct} {...handlers} />
        ),
        NoMatch: () => (
          <Centered
            testId="vulnerability-no-match"
            icon={<PixelHourglassIcon size={24} className="text-text-strong" />}
            title="No matching vulnerability"
            fact="Clear or change a filter to see recorded vulnerabilities."
          />
        ),
      })}
    </div>
  );
};

const SweepsPanel = ({ at, book }: PanelProps) => {
  const view = useVulnerabilitiesView(at);
  const list = book.sweeps.filter((s) => sweepMatches(s, view.sweepFacets)).toReversed();
  const open = book.sweeps.find((s) => s.id === view.openSweep) ?? list[0];
  const handlers = useHandlers(at);

  const title = useApp((s) =>
    open?.sessionId == null
      ? null
      : (s.hostModels[at.hostKey]?.sessions.get(open.sessionId)?.session.title ?? null)
  );

  return (
    <div className="flex min-h-0 flex-1">
      <div className="border-hairline flex w-[46%] min-w-[360px] flex-col border-r">
        <SweepList
          sweeps={list}
          openId={open?.id ?? null}
          onOpen={(id: SweepId) => updateView(at, { openSweep: id })}
        />
      </div>
      {open === undefined ? null : (
        <SweepDetail
          key={open.id}
          sweep={open}
          vulnerabilities={book.vulnerabilities}
          sessionTitle={title}
          onOpenSession={handlers.onOpenSession}
          onOpenVulnerability={handlers.onOpenVulnerability}
          onShowFound={handlers.onShowFound}
        />
      )}
    </div>
  );
};

const PanelHeader = ({
  at,
  book,
  empty,
  starting,
  canAct,
}: PanelProps &
  ActProps & {
    readonly empty: boolean;
    readonly starting: {
      open: boolean;
      scope: string;
      set: (open: boolean, scope?: string) => void;
    };
  }) => {
  const view = useVulnerabilitiesView(at);

  const heading =
    view.tab === "sweeps"
      ? { title: "Sweeps", note: `${book.sweeps.length} · newest first` }
      : listHeading(view.facets.status, shown(book.vulnerabilities, view.facets).length);

  return (
    <header className="border-hairline flex h-[52px] shrink-0 items-center gap-3 border-b px-4">
      <h2 className="text-body text-text-strong font-medium">
        {empty ? "Vulnerabilities" : heading.title}
      </h2>
      <span className="text-caption text-text-subtle min-w-0 truncate">
        {empty ? "none recorded yet" : heading.note}
      </span>
      {empty ? null : (
        <div className="ml-auto flex shrink-0 items-center gap-3">
          <LastSweep sweeps={book.sweeps} />
          <StartSweepButton
            at={at}
            sweeps={book.sweeps}
            scope={starting.scope}
            open={canAct && starting.open}
            disabled={!canAct}
            onOpenChange={(open) => starting.set(open)}
          />
        </div>
      )}
    </header>
  );
};

const FeedBanners = ({
  away,
  error,
  host,
  onReconnect,
  onHostsSettings,
  onRetry,
}: {
  readonly away: Option.Option<AwayState>;
  readonly error: Option.Option<IpcError>;
  readonly host: string;
  readonly onReconnect: () => void;
  readonly onHostsSettings: () => void;
  readonly onRetry: () => void;
}) => (
  <>
    {Option.isNone(away) ? null : (
      <HostAwayBanner
        connection={away.value}
        host={host}
        onReconnect={onReconnect}
        onHostsSettings={onHostsSettings}
      />
    )}
    {Option.isNone(error) ? null : <FeedErrorBanner error={error.value} onRetry={onRetry} />}
  </>
);

const Workbench = ({ at }: { readonly at: VulnerabilitiesAt }) => {
  const [retry, setRetry] = useState(0);
  const resource = useVulnerabilityBook(at, retry);
  const view = useVulnerabilitiesView(at);
  const { openSettings } = useShellActions();
  const [start, setStart] = useState({ open: false, scope: "" });
  const host = useApp((s) => s.hosts.find((h) => h.key === at.hostKey)?.label ?? "this host");

  const workspace = useApp(
    (s) => s.hostModels[at.hostKey]?.workspaces.get(at.workspaceId)?.name ?? "this workspace"
  );

  const starting = {
    ...start,
    set: (open: boolean, scope?: string) => setStart((s) => ({ open, scope: scope ?? s.scope })),
  };

  const reconnect = () => void polaris().request("host.retryNow", { hostKey: at.hostKey });
  const hostsSettings = () => openSettings("hosts");
  const retryWatch = () => setRetry((n) => n + 1);
  const resolved = vulnerabilitiesViewOf({ resource, tab: view.tab });
  const sidebar = sidebarOf(resolved);

  return (
    <div className="flex min-h-0 flex-1 gap-1.5 pr-1.5 pb-1.5" data-testid="vulnerabilities-mode">
      <div className="relative isolate flex min-h-0 shrink-0 flex-col">
        <VulnerabilitiesSidebar
          at={at}
          book={sidebar.book}
          recorded={sidebar.recorded}
          onSweepUnchecked={
            sidebar.canAct
              ? (parts) => {
                  // A new scope is a new start: the last settled one stops speaking for the form.
                  forgetSettledSweepStart(at);
                  starting.set(true, parts.join(", "));
                }
              : null
          }
        />
        <Horizon />
      </div>
      <section className="border-hairline bg-panel shadow-panel flex min-w-0 flex-1 flex-col overflow-hidden rounded-[12px] border">
        {VulnerabilitiesWorkbenchView.$match(resolved, {
          Loading: () => (
            <div className="grid flex-1 place-items-center" data-testid="vulnerabilities-loading">
              <p className="text-caption text-text-subtle">
                Reading this workspace’s vulnerabilities…
              </p>
            </div>
          ),
          AwayEmpty: ({ connection }) => (
            <HostAwayPanel
              connection={connection}
              host={host}
              workspace={workspace}
              onReconnect={reconnect}
              onHostsSettings={hostsSettings}
            />
          ),
          FailedEmpty: ({ error }) => (
            <div
              className="grid flex-1 place-items-center p-6"
              data-testid="vulnerabilities-unavailable"
            >
              <div className="flex flex-col items-center gap-3">
                <EmptyState
                  icon={<PixelAlertIcon size={24} className="text-text-strong" />}
                  title={error.message}
                  fact={vulnerabilitiesErrorFact(error)}
                />
                {error.code === "Unsupported" ? null : (
                  <Button size="sm" onClick={retryWatch}>
                    Retry
                  </Button>
                )}
              </div>
            </div>
          ),
          Empty: ({ away, error, canAct }) => (
            <>
              <FeedBanners
                away={away}
                error={error}
                host={host}
                onReconnect={reconnect}
                onHostsSettings={hostsSettings}
                onRetry={retryWatch}
              />
              <PanelHeader at={at} book={EMPTY_BOOK} empty starting={starting} canAct={canAct} />
              <NoSweepsYet at={at} canAct={canAct} />
            </>
          ),
          Tab: ({ book, tab, away, error, canAct }) => (
            <>
              <FeedBanners
                away={away}
                error={error}
                host={host}
                onReconnect={reconnect}
                onHostsSettings={hostsSettings}
                onRetry={retryWatch}
              />
              <PanelHeader at={at} book={book} empty={false} starting={starting} canAct={canAct} />
              <div
                className={cn(
                  "flex min-h-0 flex-1 flex-col",
                  Option.isSome(away) && "opacity-(--opacity-dimmed)"
                )}
              >
                {tab === "vulnerabilities" ? (
                  <VulnerabilitiesPanel at={at} book={book} canAct={canAct} />
                ) : (
                  <SweepsPanel at={at} book={book} />
                )}
              </div>
            </>
          ),
        })}
        <VulnerabilitiesStatusBar at={at} />
      </section>
    </div>
  );
};

/**
 * A link's intent (`openVulnerabilities`), decoded and dropped when malformed. It opens its exact
 * Host and Workspace, or says why it can't; it never falls back to another Workspace.
 */
const useIntent = (selected: { hostKey: string | null; workspaceId: WorkspaceId | null }) => {
  const raw = useVulnerabilitiesIntent();
  const { selectWorkspace } = useShellActions();
  const hosts = useApp((s) => s.hosts);
  const models = useApp((s) => s.hostModels);

  useEffect(() => {
    if (raw === null) return;
    vulnerabilitiesRoute.setState({ intent: null });
    const intent = decodeIntent(raw);

    if (intent === null) return;
    const at = { hostKey: intent.hostKey, workspaceId: intent.workspaceId };
    const problem = linkProblem(at, hosts, models);

    linkProblemStore.setState({ problem });

    if (problem !== null) return;

    if (at.hostKey !== selected.hostKey || at.workspaceId !== selected.workspaceId)
      selectWorkspace(at);

    if (intent.vulnerabilityId === null) updateView(at, { tab: "vulnerabilities", missing: null });
    else focusVulnerability(at, intent.vulnerabilityId);
  }, [raw, hosts, models, selectWorkspace, selected.hostKey, selected.workspaceId]);
};

/** A link's problem stays until the user selects a Workspace or dismisses it. */
const useClearProblemOnMove = (hostKey: string | null, workspaceId: WorkspaceId | null) => {
  const first = useRef(true);

  useEffect(() => {
    if (first.current) {
      first.current = false;

      return;
    }

    linkProblemStore.setState({ problem: null });
  }, [hostKey, workspaceId]);
};

const LinkProblemNotice = ({ problem }: { readonly problem: LinkProblem }) => (
  <div className="grid flex-1 place-items-center" data-testid="vulnerabilities-link-problem">
    <div className="flex flex-col items-center gap-3">
      <EmptyState
        icon={<PixelAlertIcon size={24} className="text-text-strong" />}
        title={problem.title}
        fact={problem.fact}
      />
      <Button size="sm" onClick={() => linkProblemStore.setState({ problem: null })}>
        Show the selected workspace
      </Button>
    </div>
  </div>
);

export const VulnerabilitiesMode = () => {
  const { hostKey, workspaceId } = useSelection();
  const problem = useLinkProblem();

  useIntent({ hostKey, workspaceId });
  useClearProblemOnMove(hostKey, workspaceId);

  return (
    <>
      <TopBar />
      <main className="flex min-h-0 flex-1 flex-col">
        {problem !== null ? (
          <LinkProblemNotice problem={problem} />
        ) : hostKey === null || workspaceId === null ? (
          <Centered
            testId="vulnerabilities-no-workspace"
            icon={<PixelHourglassIcon size={24} className="text-text-strong" />}
            title="No workspace selected"
            fact="Vulnerabilities shows the selected workspace’s sweeps and what they found"
          />
        ) : (
          <Workbench key={`${hostKey}\u0000${workspaceId}`} at={{ hostKey, workspaceId }} />
        )}
      </main>
    </>
  );
};
