import type { ConnectionState, LinkedDevice } from "@polaris/protocol";
import { type FeedState, resourceOf } from "@polaris/view-state";
import type { HostConnection } from "../runtime/hostConnection.ts";

export type DeviceRow = Pick<LinkedDevice, "id" | "name" | "createdAt" | "kind">;

export type DeviceFeed = FeedState<ReadonlyArray<DeviceRow>, string>;

/** Only linked Hosts, with the one that sent the notification first. */
export const deviceHosts = <H extends Pick<HostConnection, "hostId" | "route" | "teammate">>(
  hosts: ReadonlyArray<H>,
  first: string | undefined
) =>
  hosts
    .filter((host) => host.route === "relay" && host.teammate === null)
    .sort((a, b) => Number(b.hostId === first) - Number(a.hostId === first));

/** Never offer Unlink for a legacy link (no kind) or a permanent device. */
export const isBrowser = (device: DeviceRow) => device.kind === "web-app";

export const linkedRows = (devices: ReadonlyArray<LinkedDevice>): ReadonlyArray<DeviceRow> =>
  devices
    .filter((device) => device.unlinkedAt === null)
    .sort(
      (a, b) =>
        Number(isBrowser(b)) - Number(isBrowser(a)) || b.createdAt.localeCompare(a.createdAt)
    );

export const devicesViewOf = (feed: DeviceFeed, state: ConnectionState) =>
  resourceOf(feed, state, { isEmpty: (devices) => devices.length === 0 });
