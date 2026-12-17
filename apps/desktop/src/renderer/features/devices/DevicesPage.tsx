/**
 * Settings → Devices (DESIGN.md, Settings redesign SR-08; ENG-461): the reach map from linked
 * devices through the Polaris Relay to each host, then the linked devices, Link a device and Unlink.
 */
import {
  SettingsButton,
  SettingsCard,
  SettingsEmpty,
  SettingsPage,
  SettingsWell,
} from "@polaris/ui";
import type { HostView } from "../../../shared/api.ts";
import { useStore } from "zustand";
import { useApp, useShellActions } from "../../shell/hooks.ts";
import { userAccess } from "../userAccess/store.ts";
import { useNow } from "../../shell/useNow.ts";
import { sectionInfo } from "../settings/model/sections.ts";
import { DeviceRow } from "./DeviceRow.tsx";
import { linking as linkingPanel } from "./link.ts";
import { LinkPanel, useLink } from "./LinkPanel.tsx";
import { Match } from "effect";
import {
  type DeviceSummary,
  devicesOf,
  enrolsOf,
  hostAccessOf,
  type LinkedBody,
  linkedBodyOf,
  takesDevices,
  type UnlinkReach,
  unlinkReachOf,
} from "./model.ts";
import { ReachMap } from "./ReachMap.tsx";
import { reachLine } from "./reach.ts";
import { useDeviceBusy, useDevices } from "./useDevices.ts";

const ScreenGlyph = () => (
  <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
    <rect x="1.5" y="2.5" width="9" height="6" rx="1" fill="none" stroke="currentColor" />
    <path d="M4 10.5h4" stroke="currentColor" />
  </svg>
);

/** A device's row, busy while its Unlink or Retry is out (04-2). */
const Row = ({
  device,
  hostLabels,
  now,
  reach,
  actions,
  onUnlink,
  onRetry,
  refresh,
}: {
  readonly device: DeviceSummary;
  readonly hostLabels: ReadonlyArray<string>;
  readonly now: number;
  readonly reach: UnlinkReach;
  readonly actions: ReturnType<typeof useDevices>["actions"];
  readonly onUnlink: () => void;
  readonly onRetry: () => void;
  readonly refresh: string;
}) => (
  <DeviceRow
    device={device}
    hostLabels={hostLabels}
    now={now}
    busy={useDeviceBusy(actions, device)}
    reach={reach}
    refresh={refresh}
    onUnlink={onUnlink}
    onRetry={onRetry}
  />
);

/** A device's row; its Unlink sends to the Hosts the confirmation it was pressed on named. */
const DeviceListRow = ({
  reach,
  unlink,
  ...row
}: Omit<Parameters<typeof Row>[0], "onUnlink"> & {
  readonly unlink: ReturnType<typeof useDevices>["unlink"];
}) => <Row {...row} reach={reach} onUnlink={() => unlink(row.device, reach)} />;

/** The page for `hosts`; "Turn on" and "Open hosts" call `onOpenHosts`. */
export const Devices = ({
  hosts,
  onOpenHosts: toHosts,
}: {
  readonly hosts: ReadonlyArray<HostView>;
  readonly onOpenHosts: () => void;
}) => {
  const { relays, reload, unlink, share, actions } = useDevices(hosts);
  const link = useLink(reload);
  const now = useNow();
  const info = sectionInfo("devices");
  const devices = devicesOf(relays);
  const labelOf = (key: string) => hosts.find((h) => h.key === key)?.label ?? key;
  const access = useStore(userAccess);

  const accessOf = (key: string) => {
    const host = hosts.find((h) => h.key === key);
    const enrols = host?.status.state === "connected" && enrolsOf(host.status.capabilities);

    return hostAccessOf(enrols, access[key]);
  };

  const epochOf = (key: string) => hosts.find((h) => h.key === key)?.status.epoch ?? 0;

  const colourOf = (key: string) =>
    hosts.find((h) => h.key === key)?.colour ?? "var(--color-text-subtle)";

  const canLink = relays.some((h) => takesDevices(h) && h.route.connected);
  const linking = linkingPanel(link.panel);
  const body = linkedBodyOf({ devices: devices.length, canLink, linking });

  return (
    <SettingsPage
      title={info.title}
      blurb="Your phone, linked once, reaches every relay host. Unlinking cuts it off at once."
      scope="All relay hosts"
      scopeIcon={<ScreenGlyph />}
    >
      <SettingsCard
        title="Reach"
        aside={reachLine(relays, devices, now)}
        status="Only hosts with the Polaris Relay on"
        action={<SettingsButton onClick={toHosts}>Open hosts</SettingsButton>}
      >
        <SettingsWell rows={false}>
          <ReachMap
            hosts={relays}
            devices={devices}
            colourOf={colourOf}
            now={now}
            onTurnOn={toHosts}
          />
        </SettingsWell>
      </SettingsCard>
      <SettingsCard
        title="Linked devices"
        aside={
          canLink && !linking ? (
            <SettingsButton variant="primary" onClick={link.start}>
              Link a device
            </SettingsButton>
          ) : undefined
        }
      >
        {Match.value<LinkedBody>(body).pipe(
          Match.when("list", () => (
            <SettingsWell>
              {devices.map((device) => (
                <DeviceListRow
                  key={device.noiseKey}
                  device={device}
                  hostLabels={device.on.map((o) => labelOf(o.hostKey))}
                  now={now}
                  reach={unlinkReachOf(relays, device, accessOf)}
                  refresh={device.on
                    .map((o) => `${o.hostKey}:${o.id}:${epochOf(o.hostKey)}`)
                    .join("|")}
                  actions={actions}
                  unlink={unlink}
                  onRetry={() => share(device)}
                />
              ))}
            </SettingsWell>
          )),
          Match.when("link-one", () => (
            <SettingsEmpty>
              No linked devices yet. Link your phone once; it reaches every relay host.
            </SettingsEmpty>
          )),
          Match.when("turn-relay-on", () => (
            <SettingsEmpty>Turn on the Polaris Relay for a host to link a device.</SettingsEmpty>
          )),
          Match.when("none", () => null),
          Match.exhaustive
        )}
        <LinkPanel
          panel={link.panel}
          labelOf={labelOf}
          onCancel={link.close}
          onRetry={link.retry}
          onDismiss={link.dismiss}
        />
        <p className="pl-gap text-caption text-text-subtle flex min-h-10 items-center">
          {devices.some((d) => d.kind === "web-app")
            ? "Each one can do anything you can do here, except link devices. Browsers reach only hosts with Web App access on."
            : "Each one can do anything you can do here."}
        </p>
      </SettingsCard>
    </SettingsPage>
  );
};

export const DevicesPage = () => {
  const hosts = useApp((s) => s.hosts);
  const { openSettings } = useShellActions();

  return <Devices hosts={hosts} onOpenHosts={() => openSettings("hosts")} />;
};
