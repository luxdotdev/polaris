/**
 * Exposure (ENG-1091; DESIGN.md, Exposure; Paper "Polaris — Exposure" E1–E4): what anyone can
 * reach without signing in, per Service of the selected Agent Session's checkout. The sidebar on
 * the ground over the horizon, then one panel: header, routes beside the open route, status bar.
 */
import { type ExposureService, type ExposureSnapshot, type Vulnerability } from "@polaris/protocol";
import { EmptyState, Horizon, PixelAlertIcon, PixelHourglassIcon } from "@polaris/ui";
import { type ReactNode, useEffect, useMemo } from "react";
import { openVulnerabilities } from "../../../routes/vulnerabilities.ts";
import { useApp, useSelection, useShellActions } from "../../../shell/hooks.ts";
import { TopBar } from "../../../shell/TopBar.tsx";
import { useOpenInEditor } from "../../editor-links/useOpenInEditor.ts";
import { useRequestsApi } from "../../requests/index.ts";
import { polaris } from "../../bridge.ts";
import { isCurrent, useExposureSnapshot, useProbe } from "../data/hooks.tsx";
import { openProbeSend } from "../data/openSend.ts";
import { useLinkedVulnerabilities } from "../data/vulnerabilities.ts";
import { groupRoutes, routeKey } from "../model/routes.ts";
import { sessionFor } from "../model/session.ts";
import { type ExposureAt, updateView, useExposureView } from "../model/store.ts";
import { PanelHeader } from "./PanelHeader.tsx";
import { RouteDetail } from "./RouteDetail.tsx";
import { RouteRows } from "./Routes.tsx";
import { ExposureSidebar } from "./Sidebar.tsx";
import { HostAway, NoRoutes, NoServices } from "./States.tsx";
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

const useHost = (hostKey: string) => {
  const host = useApp((s) => s.hosts.find((h) => h.key === hostKey));

  return { label: host?.label ?? "this host", away: host?.status.state !== "connected" };
};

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
      void openProbeSend(requests, session, id).then((send) => {
        if (send === null) return;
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

/** ⌘↵ probes the open Service, as its primary says. */
const useProbeKey = (run: (() => void) | null) => {
  useEffect(() => {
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
  readonly away: boolean;
}

/** The routes beside the open one; the first in group order when none is chosen. */
const Body = ({
  at,
  service,
  away,
  onProbe,
}: ServicePanelProps & { readonly onProbe: (() => void) | null }) => {
  const view = useExposureView(at);
  const host = useHost(at.hostKey);
  const actions = useActions(at);
  const linked = useLinkedVulnerabilities(at, service);
  const grouped = useMemo(() => groupRoutes(service.routes, view.filter), [service, view.filter]);
  const probing = view.probing.includes(service.id);
  const ordered = [...grouped.differs, ...grouped.open, ...grouped["signed-in"]];
  const open = ordered.find((r) => routeKey(r) === view.route) ?? ordered[0];

  return (
    <div className="flex min-h-0 flex-1">
      <RouteRows
        grouped={grouped}
        selected={open === undefined ? null : routeKey(open)}
        probing={probing}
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
          host={host.label}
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

const ServicePanel = ({
  at,
  service,
  away,
  current,
}: ServicePanelProps & { readonly current: boolean }) => {
  const view = useExposureView(at);
  const probe = useProbe(at);
  const actions = useActions(at);
  const probing = view.probing.includes(service.id);
  const off = away || !current || service.origin === null;
  const onProbe = off ? null : () => void probe(service.id);

  useProbeKey(probing ? null : onProbe);

  return (
    <>
      <PanelHeader
        at={at}
        service={service}
        probing={probing}
        probeError={view.probeError[service.id] ?? null}
        onProbe={onProbe}
        switching={!current}
      />
      {service.routes.length === 0 ? (
        <NoRoutes service={service} onOpenFolder={() => actions.openLocation(service.id, null)} />
      ) : (
        <Body at={at} service={service} away={away} onProbe={onProbe} />
      )}
    </>
  );
};

const Panel = ({
  at,
  snapshot,
  current,
}: {
  readonly at: ExposureAt;
  readonly snapshot: ExposureSnapshot;
  readonly current: boolean;
}) => {
  const view = useExposureView(at);
  const host = useHost(at.hostKey);
  const actions = useActions(at);
  const service = snapshot.services.find((s) => s.id === view.service) ?? snapshot.services[0];

  const workspace = useApp(
    (s) => s.hostModels[at.hostKey]?.workspaces.get(at.workspaceId)?.name ?? "this workspace"
  );

  return (
    <>
      {host.away ? (
        <HostAway
          host={host.label}
          scannedAt={snapshot.scannedAt}
          workspace={workspace}
          onReconnect={actions.reconnect}
          onHostsSettings={actions.hostsSettings}
        />
      ) : null}
      {service === undefined ? (
        <NoServices workspace={workspace} />
      ) : (
        <ServicePanel at={at} service={service} away={host.away} current={current} />
      )}
    </>
  );
};

const Workbench = ({ at }: { readonly at: ExposureAt }) => {
  const view = useExposureView(at);
  const loaded = useExposureSnapshot(at, view.environment);
  const snapshot = loaded.status === "ready" ? loaded.value : null;
  const current = isCurrent(loaded, view.environment);
  const selected = snapshot?.services.find((s) => s.id === view.service) ?? snapshot?.services[0];

  if (loaded.status === "failed")
    return (
      <Centered
        testId="exposure-unavailable"
        icon={<PixelAlertIcon size={24} className="text-text-strong" />}
        title={loaded.error.message}
        fact={loaded.error.fix ?? "Update the daemon in Settings → Hosts to map this checkout"}
      />
    );

  return (
    <div className="flex min-h-0 flex-1 gap-1.5 pr-1.5 pb-1.5" data-testid="exposure-mode">
      <div className="relative isolate flex min-h-0 shrink-0 flex-col">
        <ExposureSidebar
          at={at}
          snapshot={snapshot}
          selected={selected ?? null}
          current={current}
        />
        <Horizon />
      </div>
      <section className="border-hairline bg-panel shadow-panel flex min-w-0 flex-1 flex-col overflow-hidden rounded-[12px] border">
        {snapshot === null ? (
          <div className="flex-1" />
        ) : (
          <Panel at={at} snapshot={snapshot} current={current} />
        )}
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
