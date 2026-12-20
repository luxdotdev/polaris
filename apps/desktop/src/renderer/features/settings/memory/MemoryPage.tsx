import { type HostId, SHARED_MEMORY_CAPABILITY, type WorkspaceId } from "@polaris/protocol";
import {
  SettingsButton,
  SettingsCard,
  SettingsEmpty,
  SettingsPage,
  SettingsSelect,
  SettingsToggleRow,
  SettingsWell,
} from "@polaris/ui";
import { type ReactNode, useCallback, useState } from "react";
import type { HostView } from "../../../../shared/api.ts";
import { useApp, useConnection, useSelection, useShellActions } from "../../../shell/hooks.ts";
import { stateWords } from "../../../shell/hostCopy.ts";
import { polaris, hasClientCapability } from "../../bridge.ts";
import { useUserAccess } from "../../userAccess/store.ts";
import { HostPicker, pickable } from "../editor/HostPicker.tsx";
import { sectionInfo } from "../model/sections.ts";
import { Navigator } from "./Navigator.tsx";
import { memoryFailure, type MemoryRead, useMemoryRead } from "./reads.ts";
import {
  canRead,
  canWrite,
  hostMemoryViewOf,
  HostMemoryView,
  needsHosts,
  SettingRead,
  showsFiles,
  showsWriteFailure,
} from "./view.ts";

/** Open hosts, where this Client manages Hosts (not the Web App). */
const offersHosts = (view: Parameters<typeof needsHosts>[0]) =>
  needsHosts(view) && hasClientCapability("machines");

const HOST_ONLY = "*host-only";

const HostMemory = ({
  host,
  hostId,
  initial,
}: {
  readonly host: HostView;
  readonly hostId: HostId;
  readonly initial: WorkspaceId | null;
}) => {
  const workspaces = useApp((s) => s.hostModels[host.key]?.workspaces);
  const access = useUserAccess(host.key);
  const { store } = useConnection();
  const { openSettings } = useShellActions();
  const [selected, setSelected] = useState<string>(initial ?? HOST_ONLY);
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [deniedEpoch, setDeniedEpoch] = useState<number | null>(null);

  // A write's failure is about the connection it was made on; a reconnect starts without it.
  const [failure, setFailure] = useState<{
    readonly epoch: number;
    readonly message: string;
  } | null>(null);

  const { epoch } = host.status;
  const connected = pickable(host);
  const supported = host.status.capabilities.includes(SHARED_MEMORY_CAPABILITY);
  // Treat a live refusal as authoritative even while the access feed still says held.
  const denied = deniedEpoch === epoch;
  const standing = access === undefined ? "unknown" : access.standing === "held" ? "held" : "other";
  // Only the read gate, before the view: a refused or unsupported Host is never asked.
  const allowed = connected && supported && !denied && standing === "held";

  const onAccessDenied = useCallback(() => {
    const current = store.getState().hosts.find((h) => h.key === host.key)?.status;

    if (current?.epoch === epoch && current.host?.hostId === hostId) setDeniedEpoch(epoch);
  }, [store, host.key, hostId, epoch]);

  const setting = useCallback(
    () => polaris().request("memory.enabled", { hostKey: host.key, hostId, epoch }),
    [host.key, hostId, epoch]
  );

  // The last value stays through a re-read, so the files never unmount while it lands.
  const { value, last } = useMemoryRead(allowed ? `${epoch}/${refresh}` : null, setting, {
    onAccessDenied,
  });

  const view = hostMemoryViewOf({
    connected,
    supported,
    denied,
    access: standing,
    setting: settingOf(value),
    last: last === null ? "none" : last ? "on" : "off",
  });

  const writable = canWrite(view) && !busy;
  // While the switch saves, the files neither read nor write, nor change Workspace.
  const readable = canRead(view) && !busy;
  const files = showsFiles(view);
  const workspace = workspaces?.get(selected);
  const workspaceId = workspace?.id ?? null;

  const refetch = () => {
    setFailure(null);
    setRefresh((n) => n + 1);
  };

  const change = async (next: boolean) => {
    if (!writable) return;
    setBusy(true);
    setFailure(null);

    try {
      const saved = await polaris().request("memory.setEnabled", {
        hostKey: host.key,
        hostId,
        epoch,
        enabled: next,
      });

      if (saved.ok) refetch();
      else if (saved.error.code === "UserAccessRequired") onAccessDenied();
      else setFailure({ epoch, message: memoryFailure(saved.error) });
    } catch {
      setFailure({ epoch, message: "Couldn’t reach the host. Refresh before trying again." });
    } finally {
      setBusy(false);
    }
  };

  const shownFailure = showsWriteFailure(view) && failure?.epoch === epoch ? failure.message : null;

  return (
    <>
      <SettingsCard
        title="Experimental pilot"
        status={
          HostMemoryView.$is("Offline")(view)
            ? `${host.label} · ${stateWords(host.status.state) ?? "not connected"}`
            : undefined
        }
        action={
          offersHosts(view) ? (
            <SettingsButton onClick={() => openSettings("hosts")}>Open hosts</SettingsButton>
          ) : undefined
        }
      >
        <SettingsWell>
          <SettingsToggleRow
            title="Shared memory on this host"
            caption="Eligible private agent sessions on this host can save and recall lessons. Off by default."
            checked={files}
            disabled={!writable}
            onCheckedChange={(next) => void change(next)}
          />
        </SettingsWell>
        <HostNotice host={host} view={view} retry={refetch} />
        {shownFailure !== null && (
          <p role="alert" className="px-gap text-caption text-text-subtle">
            {shownFailure}
          </p>
        )}
      </SettingsCard>
      {files && (
        <SettingsCard
          title="Memory files"
          aside={
            <SettingsSelect
              label="Workspace"
              disabled={!readable}
              value={workspace?.id ?? HOST_ONLY}
              options={[
                { value: HOST_ONLY, label: "Host only" },
                ...[...(workspaces?.values() ?? [])]
                  .toSorted((a, b) => a.name.localeCompare(b.name))
                  .map((w) => ({ value: w.id, label: w.name })),
              ]}
              onChange={setSelected}
            />
          }
          status={
            workspace === undefined
              ? `Host-wide lessons on ${host.label}`
              : `${workspace.name} on ${host.label} · includes host-wide lessons`
          }
        >
          <Navigator
            key={workspaceId ?? HOST_ONLY}
            host={host}
            hostId={hostId}
            workspaceId={workspaceId}
            connected={readable}
            writable={writable}
            onAccessDenied={onAccessDenied}
          />
        </SettingsCard>
      )}
    </>
  );
};

const settingOf = (value: MemoryRead<boolean>): SettingRead => {
  if (!("ok" in value)) return SettingRead.Loading();

  if (!value.ok) return SettingRead.Failed({ message: memoryFailure(value.error) });

  return value.value ? SettingRead.On() : SettingRead.Off();
};

const Notice = ({ children, role }: { readonly children: ReactNode; readonly role?: string }) => (
  <SettingsEmpty>
    {role === undefined ? children : <span role={role}>{children}</span>}
  </SettingsEmpty>
);

const HostNotice = ({
  host,
  view,
  retry,
}: {
  readonly host: HostView;
  readonly view: HostMemoryView;
  readonly retry: () => void;
}) =>
  HostMemoryView.$match(view, {
    Refused: () => (
      <Notice role="alert">
        Shared memory access was refused on {host.label}. Reconnect to check user access again.
      </Notice>
    ),
    Offline: ({ files }) => (
      <Notice role="status">
        Memory is read-only until {host.label} reconnects.{" "}
        {files ? "Only the last loaded view is available." : "No memory view has loaded."}
      </Notice>
    ),
    OlderDaemon: () => <Notice>Shared memory needs a newer daemon on {host.label}.</Notice>,
    CheckingAccess: () => <Notice role="status">Checking user access on {host.label}…</Notice>,
    NoAccess: () => (
      <Notice>
        This desktop app needs user access on {host.label} to view or change shared memory.
      </Notice>
    ),
    Reading: () => <Notice role="status">Reading shared memory settings…</Notice>,
    ReadFailed: ({ message }) => (
      <SettingsEmpty>
        <span role="alert">{message}</span> <SettingsButton onClick={retry}>Retry</SettingsButton>
      </SettingsEmpty>
    ),
    Off: () => (
      <Notice>
        Shared memory is off on {host.label}. Agent sessions that receive saved lessons can’t be
        shared, even after you turn the pilot off.
      </Notice>
    ),
    On: () => null,
  });

export const MemoryPage = () => {
  const info = sectionInfo("memory");
  const hosts = useApp((s) => s.hosts);
  const listed = useApp((s) => s.hostsListed);
  const selection = useSelection();
  const [picked, setPicked] = useState<string | null>(null);
  const initial = hosts.find((h) => h.key === selection.hostKey) ?? hosts[0];
  const host = picked === null ? initial : hosts.find((h) => h.key === picked);
  const hostId = host?.status.host?.hostId;

  const missingHost =
    hosts.length === 0 ? "No hosts yet" : "This host is no longer listed. Choose another host.";

  return (
    <SettingsPage title={info.title} blurb={info.blurb} scope="Each host">
      <SettingsCard
        title="Host"
        aside={
          <HostPicker hosts={hosts} value={host?.key ?? null} onChange={setPicked} includeOffline />
        }
      >
        {host === undefined && (
          <SettingsEmpty>{listed ? missingHost : "Loading hosts…"}</SettingsEmpty>
        )}
      </SettingsCard>
      {host !== undefined && hostId === undefined && (
        <SettingsEmpty>
          {host.label} · {stateWords(host.status.state) ?? "connecting"}. No memory view has loaded.
        </SettingsEmpty>
      )}
      {host !== undefined && hostId !== undefined && (
        <HostMemory
          key={`${host.key}/${hostId}`}
          host={host}
          hostId={hostId}
          initial={host.key === selection.hostKey ? selection.workspaceId : null}
        />
      )}
    </SettingsPage>
  );
};
