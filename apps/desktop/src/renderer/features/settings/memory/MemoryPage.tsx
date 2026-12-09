import {
  type HostId,
  SHARED_MEMORY_CAPABILITY,
  type UserAccessStanding,
  type WorkspaceId,
} from "@polaris/protocol";
import {
  SettingsButton,
  SettingsCard,
  SettingsEmpty,
  SettingsPage,
  SettingsSelect,
  SettingsToggleRow,
  SettingsWell,
} from "@polaris/ui";
import { useCallback, useState } from "react";
import type { HostView } from "../../../../shared/api.ts";
import { useApp, useConnection, useSelection, useShellActions } from "../../../shell/hooks.ts";
import { stateWords } from "../../../shell/hostCopy.ts";
import { polaris } from "../../bridge.ts";
import { useUserAccess } from "../../userAccess/store.ts";
import { HostPicker, pickable } from "../editor/HostPicker.tsx";
import { sectionInfo } from "../model/sections.ts";
import { Navigator } from "./Navigator.tsx";
import { memoryFailure, useMemoryRead } from "./reads.ts";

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
  const [failure, setFailure] = useState<string | null>(null);
  const { epoch } = host.status;
  const connected = pickable(host);
  const supported = host.status.capabilities.includes(SHARED_MEMORY_CAPABILITY);
  // Treat a live refusal as authoritative even while the access feed still says held.
  const denied = deniedEpoch === epoch;
  const allowed = connected && supported && !denied && access?.standing === "held";

  const onAccessDenied = useCallback(() => {
    const current = store.getState().hosts.find((h) => h.key === host.key)?.status;

    if (current?.epoch === epoch && current.host?.hostId === hostId) setDeniedEpoch(epoch);
  }, [store, host.key, hostId, epoch]);

  const setting = useCallback(
    () => polaris().request("memory.enabled", { hostKey: host.key, hostId, epoch }),
    [host.key, hostId, epoch]
  );

  const { value, last } = useMemoryRead(allowed ? `${epoch}/${refresh}` : null, setting, {
    retain: String(refresh),
    onAccessDenied,
  });

  const known = "ok" in value && value.ok;

  const enabled = connected
    ? known && value.value
    : !denied && last === true && (access === undefined || access.standing === "held");

  const workspace = workspaces?.get(selected);
  const workspaceId = workspace?.id ?? null;

  const refetch = () => {
    setFailure(null);
    setRefresh((n) => n + 1);
  };

  const change = async (next: boolean) => {
    if (!allowed || !known || busy) return;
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
      else setFailure(memoryFailure(saved.error));
    } catch {
      setFailure("Couldn’t reach the host. Refresh before trying again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <SettingsCard
        title="Experimental pilot"
        status={
          connected
            ? undefined
            : `${host.label} · ${stateWords(host.status.state) ?? "not connected"}`
        }
        action={
          connected && !denied ? undefined : (
            <SettingsButton onClick={() => openSettings("hosts")}>Open hosts</SettingsButton>
          )
        }
      >
        <SettingsWell>
          <SettingsToggleRow
            title="Shared memory on this host"
            caption="Eligible private agent sessions on this host can save and recall lessons. Off by default."
            checked={enabled}
            disabled={!allowed || !known || busy}
            onCheckedChange={(next) => void change(next)}
          />
        </SettingsWell>
        <HostNotice
          host={host}
          connected={connected}
          supported={supported}
          access={access?.standing}
          denied={denied}
          value={value}
          retry={refetch}
        />
        {failure !== null && (
          <p role="alert" className="px-gap text-caption text-text-subtle">
            {failure}
          </p>
        )}
      </SettingsCard>
      {enabled && (
        <SettingsCard
          title="Memory files"
          aside={
            <SettingsSelect
              label="Workspace"
              disabled={!connected}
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
            connected={allowed}
            writable={allowed && !busy}
            refresh={refetch}
            onAccessDenied={onAccessDenied}
          />
        </SettingsCard>
      )}
    </>
  );
};

type HostNoticeProps = {
  readonly host: HostView;
  readonly connected: boolean;
  readonly supported: boolean;
  readonly access: UserAccessStanding | undefined;
  readonly denied: boolean;
  readonly value: ReturnType<typeof useMemoryRead<boolean>>["value"];
  readonly retry: () => void;
};

const HostNotice = ({
  host,
  connected,
  supported,
  access,
  denied,
  value,
  retry,
}: HostNoticeProps) => {
  if (denied)
    return (
      <SettingsEmpty>
        <span role="alert">
          Shared memory access was refused on {host.label}. Reconnect to check user access again.
        </span>
      </SettingsEmpty>
    );

  if (!connected)
    return (
      <SettingsEmpty>
        <span role="status">
          Memory is read-only until {host.label} reconnects. Only the last loaded view is available.
        </span>
      </SettingsEmpty>
    );

  if (!supported)
    return <SettingsEmpty>Shared memory needs a newer daemon on {host.label}.</SettingsEmpty>;

  if (access === undefined)
    return (
      <SettingsEmpty>
        <span role="status">Checking user access on {host.label}…</span>
      </SettingsEmpty>
    );

  if (access !== "held")
    return (
      <SettingsEmpty>
        This desktop app needs user access on {host.label} to view or change shared memory.
      </SettingsEmpty>
    );

  if (!("ok" in value))
    return (
      <SettingsEmpty>
        <span role="status">Reading shared memory settings…</span>
      </SettingsEmpty>
    );

  if (!value.ok)
    return (
      <SettingsEmpty>
        <span role="alert">{memoryFailure(value.error)}</span>{" "}
        <SettingsButton onClick={retry}>Retry</SettingsButton>
      </SettingsEmpty>
    );

  if (!value.value)
    return (
      <SettingsEmpty>
        Shared memory is off on {host.label}. Agent sessions that receive saved lessons can’t be
        shared, even after you turn the pilot off.
      </SettingsEmpty>
    );

  return null;
};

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
