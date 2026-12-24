/**
 * Exposure (ENG-1091; DESIGN.md, Exposure; Paper "Polaris — Exposure" E1–E4): what anyone can
 * reach without signing in, per Service of the selected Agent Session's checkout. The sidebar on
 * the ground over the horizon, then one panel: header, routes beside the open route, status bar.
 */
import { type ExposureService, SendLookup, type Vulnerability } from "@polaris/protocol";
import { Button, EmptyState, Horizon, PixelAlertIcon, PixelHourglassIcon } from "@polaris/ui";
import { type AwayState, ResourceView } from "@polaris/view-state";
import { Option } from "effect";
import { type ReactNode, useLayoutEffect, useMemo, useState } from "react";
import type { IpcError } from "../../../../shared/api.ts";
import { openVulnerabilities } from "../../../routes/vulnerabilities.ts";
import { useApp, useSelection, useShellActions } from "../../../shell/hooks.ts";
import { TopBar } from "../../../shell/TopBar.tsx";
import { useOpenInEditor } from "../../editor-links/useOpenInEditor.ts";
import { openLoggedSend, useRequestsApi } from "../../requests/index.ts";
import { polaris } from "../../bridge.ts";
import { useExposureApi, useExposureSnapshot } from "../data/hooks.tsx";
import { useLinkedVulnerabilities } from "../data/vulnerabilities.ts";
import {
  isQueued,
  type ProbeScene,
  ProbeView,
  runProbe,
  targetOf,
  useProbeView,
} from "../model/probe.ts";
import { groupRoutes, routeKey } from "../model/routes.ts";
import { sessionFor } from "../model/session.ts";
import { type ExposureAt, updateView, useExposureView } from "../model/store.ts";
import {
  exposureErrorFact,
  exposureViewOf,
  ExposureWorkbenchView,
  sidebarOf,
} from "../model/view.ts";
import { PanelHeader } from "./PanelHeader.tsx";
import { RouteDetail } from "./RouteDetail.tsx";
import { RouteRows } from "./Routes.tsx";
import { ExposureSidebar } from "./Sidebar.tsx";
import { HostAway, HostAwayPanel, NoRoutes, NoServices } from "./States.tsx";
import { ExposureStatusBar } from "./StatusBar.tsx";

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

/** A failed watch: what went wrong, and a way out even when nothing was kept from before. */
const FailedPanel = ({
  error,
  onRetry,
  onClearEnvironment,
}: {
  readonly error: IpcError;
  readonly onRetry: (() => void) | null;
  readonly onClearEnvironment: (() => void) | null;
}) => (
  <div className="grid flex-1 place-items-center p-6" data-testid="exposure-unavailable">
    <div className="flex flex-col items-center gap-3">
      <EmptyState
        icon={<PixelAlertIcon size={24} className="text-text-strong" />}
        title={error.message}
        fact={exposureErrorFact(error)}
      />
      <div className="flex items-center gap-2">
        {onClearEnvironment === null ? null : (
          <Button size="sm" variant="ghost" onClick={onClearEnvironment}>
            Use no environment
          </Button>
        )}
        {onRetry === null ? null : (
          <Button size="sm" onClick={onRetry}>
            Retry
          </Button>
        )}
      </div>
    </div>
  </div>
);

const useHostLabel = (hostKey: string) =>
  useApp((s) => s.hosts.find((h) => h.key === hostKey)?.label ?? "this host");

const useActions = (at: ExposureAt) => {
  const { setMode, openSettings, selectSession } = useShellActions();
  const openInEditor = useOpenInEditor();
  const requests = useRequestsApi();
  const cwd = useApp((s) => s.hostModels[at.hostKey]?.sessions.get(at.sessionId)?.session.cwd);
  const session = { hostKey: at.hostKey, sessionId: at.sessionId };

  return {
    openLocation: (path: string, line: number | null) =>
      void openInEditor({
        hostKey: at.hostKey,
        path,
        root: cwd ?? null,
        workspaceId: at.workspaceId,
        line,
      }),
    openSend: (id: string) =>
      void openLoggedSend(requests, session, SendLookup.cases.ById.make({ id })).then((opened) => {
        if (opened !== "opened") return;
        selectSession(session);
        setMode("requests");
      }),
    openVulnerability: (v: Vulnerability) =>
      openVulnerabilities(
        { setMode },
        {
          view: "vulnerabilities",
          hostKey: at.hostKey,
          workspaceId: at.workspaceId,
          vulnerabilityId: v.id,
        }
      ),
    reconnect: () => void polaris().request("host.retryNow", { hostKey: at.hostKey }),
    hostsSettings: () => openSettings("hosts"),
  };
};

/**
 * ⌘↵ probes the open Service, as its primary says. A layout effect, so the key listens as soon as
 * the primary shows enabled: a passive one runs later, and a press in between was lost.
 */
const useProbeKey = (run: (() => void) | null) => {
  useLayoutEffect(() => {
    if (run === null) return undefined;

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.repeat) {
        e.preventDefault();
        run();
      }
    };

    window.addEventListener("keydown", onKey);

    return () => window.removeEventListener("keydown", onKey);
  }, [run]);
};

interface ServicePanelProps {
  readonly at: ExposureAt;
  readonly service: ExposureService;
  readonly scene: ProbeScene;
}

/** The routes beside the open one; the first in group order when none is chosen. */
const Body = ({
  at,
  service,
  scene,
  probe,
  onProbe,
}: ServicePanelProps & { readonly probe: ProbeView; readonly onProbe: (() => void) | null }) => {
  const { away } = scene;
  const view = useExposureView(at);
  const hostLabel = useHostLabel(at.hostKey);
  const actions = useActions(at);
  const linked = useLinkedVulnerabilities(at, service);
  const grouped = useMemo(() => groupRoutes(service.routes, view.filter), [service, view.filter]);
  const probing = ProbeView.$is("Probing")(probe);
  const ordered = [...grouped.differs, ...grouped.open, ...grouped["signed-in"]];
  const open = ordered.find((r) => routeKey(r) === view.route) ?? ordered[0];

  return (
    <div className="flex min-h-0 flex-1">
      <RouteRows
        grouped={grouped}
        selected={open === undefined ? null : routeKey(open)}
        queued={(route) => isQueued(probe, route)}
        stale={away}
        linked={linked}
        signedInOpen={view.signedInOpen}
        onSelect={(route) => updateView(at, { route })}
        onToggleSignedIn={() => updateView(at, { signedInOpen: !view.signedInOpen })}
      />
      {open === undefined ? null : (
        <RouteDetail
          key={routeKey(open)}
          route={open}
          host={hostLabel}
          vulnerability={linked(open)}
          onProbe={onProbe}
          probing={probing}
          onOpenHandler={() => actions.openLocation(open.handler.file, open.handler.line)}
          onOpenSend={away ? null : actions.openSend}
          onOpenVulnerability={actions.openVulnerability}
        />
      )}
    </div>
  );
};

/** Probes the Service where the scene stands; the feed sends the answers. */
const useRunProbe = (scene: ProbeScene, service: ExposureService) => {
  const api = useExposureApi();

  return () =>
    void runProbe(targetOf(scene, service.id), service, async () => {
      const result = await api.probe(scene.at, service.id, scene.environment);

      return result.ok ? { ok: true } : { ok: false, message: result.error.message };
    });
};

const ServicePanel = ({
  at,
  service,
  scene,
  hasRoutes,
}: ServicePanelProps & { readonly hasRoutes: boolean }) => {
  const actions = useActions(at);
  const probe = useProbeView(scene, service);
  const run = useRunProbe(scene, service);
  const onProbe = ProbeView.$is("Ready")(probe) ? run : null;

  useProbeKey(onProbe);

  return (
    <>
      <PanelHeader
        at={at}
        service={service}
        probe={probe}
        onProbe={onProbe}
        switching={!scene.current}
      />
      {hasRoutes ? (
        <Body at={at} service={service} scene={scene} probe={probe} onProbe={onProbe} />
      ) : (
        <NoRoutes service={service} onOpenFolder={() => actions.openLocation(service.id, null)} />
      )}
    </>
  );
};

const AwayBanner = ({
  away,
  host,
  scannedAt,
  workspace,
  onReconnect,
  onHostsSettings,
}: {
  readonly away: Option.Option<AwayState>;
  readonly host: string;
  readonly scannedAt: number | null;
  readonly workspace: string;
  readonly onReconnect: () => void;
  readonly onHostsSettings: () => void;
}) =>
  Option.isNone(away) ? null : (
    <HostAway
      connection={away.value}
      host={host}
      scannedAt={scannedAt}
      workspace={workspace}
      onReconnect={onReconnect}
      onHostsSettings={onHostsSettings}
    />
  );

const Workbench = ({ at }: { readonly at: ExposureAt }) => {
  const view = useExposureView(at);
  const [retry, setRetry] = useState(0);
  const resource = useExposureSnapshot(at, view.environment, retry);
  const hostLabel = useHostLabel(at.hostKey);
  const actions = useActions(at);

  const workspace = useApp(
    (s) => s.hostModels[at.hostKey]?.workspaces.get(at.workspaceId)?.name ?? "this workspace"
  );

  const shown = exposureViewOf({
    resource,
    environment: view.environment,
    selectedServiceId: view.service,
  });

  const sidebar = sidebarOf(shown);
  const epoch = useApp((s) => s.hosts.find((h) => h.key === at.hostKey)?.status.epoch ?? 0);

  const scene: ProbeScene = {
    at,
    environment: view.environment,
    epoch,
    away: ResourceView.$is("Away")(resource),
    current: sidebar.current,
  };

  return (
    <div className="flex min-h-0 flex-1 gap-1.5 pr-1.5 pb-1.5" data-testid="exposure-mode">
      <div className="relative isolate flex min-h-0 shrink-0 flex-col">
        <ExposureSidebar
          at={at}
          snapshot={sidebar.snapshot}
          selected={sidebar.selected}
          current={sidebar.current}
          scene={scene}
        />
        <Horizon />
      </div>
      <section className="border-hairline bg-panel shadow-panel flex min-w-0 flex-1 flex-col overflow-hidden rounded-[12px] border">
        {ExposureWorkbenchView.$match(shown, {
          Loading: () => (
            <div className="grid flex-1 place-items-center" data-testid="exposure-loading">
              <p className="text-caption text-text-subtle">Mapping this checkout’s services…</p>
            </div>
          ),
          AwayEmpty: ({ connection }) => (
            <HostAwayPanel
              connection={connection}
              host={hostLabel}
              workspace={workspace}
              onReconnect={actions.reconnect}
              onHostsSettings={actions.hostsSettings}
            />
          ),
          Failed: ({ error, canRetry, canClearEnvironment }) => (
            <FailedPanel
              error={error}
              onRetry={canRetry ? () => setRetry((n) => n + 1) : null}
              onClearEnvironment={
                canClearEnvironment ? () => updateView(at, { environment: null }) : null
              }
            />
          ),
          NoServices: ({ away, scannedAt }) => (
            <>
              <AwayBanner
                away={away}
                host={hostLabel}
                scannedAt={scannedAt}
                workspace={workspace}
                onReconnect={actions.reconnect}
                onHostsSettings={actions.hostsSettings}
              />
              <NoServices workspace={workspace} />
            </>
          ),
          NoRoutes: ({ snapshot, service, away }) => (
            <>
              <AwayBanner
                away={away}
                host={hostLabel}
                scannedAt={snapshot.scannedAt}
                workspace={workspace}
                onReconnect={actions.reconnect}
                onHostsSettings={actions.hostsSettings}
              />
              <ServicePanel at={at} service={service} scene={scene} hasRoutes={false} />
            </>
          ),
          Routes: ({ snapshot, service, away }) => (
            <>
              <AwayBanner
                away={away}
                host={hostLabel}
                scannedAt={snapshot.scannedAt}
                workspace={workspace}
                onReconnect={actions.reconnect}
                onHostsSettings={actions.hostsSettings}
              />
              <ServicePanel at={at} service={service} scene={scene} hasRoutes />
            </>
          ),
        })}
        <ExposureStatusBar at={at} />
      </section>
    </div>
  );
};

export const ExposureMode = () => {
  const { hostKey, workspaceId, sessionId: selected } = useSelection();

  const sessionId = useApp((s) =>
    hostKey === null || workspaceId === null
      ? null
      : sessionFor(s.hostModels[hostKey]?.sessions.values() ?? [], workspaceId, selected)
  );

  return (
    <>
      <TopBar />
      <main className="flex min-h-0 flex-1 flex-col">
        {hostKey === null || workspaceId === null ? (
          <Centered
            testId="exposure-no-workspace"
            icon={<PixelHourglassIcon size={24} className="text-text-strong" />}
            title="No workspace selected"
            fact="Exposure shows what each service in the selected workspace lets anyone reach"
          />
        ) : sessionId === null ? (
          <Centered
            testId="exposure-no-session"
            icon={<PixelHourglassIcon size={24} className="text-text-strong" />}
            title="No agent session in this workspace yet"
            fact="Exposure maps the services in an agent session’s checkout; start one to see them"
          />
        ) : (
          <Workbench
            key={`${hostKey}\u0000${sessionId}`}
            at={{ hostKey, workspaceId, sessionId }}
          />
        )}
      </main>
    </>
  );
};
