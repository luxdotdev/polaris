/**
 * The Mobile App's connection code as the app wires it, without React: one relay device, a
 * HostConnection per linked Host (`RelayProvider`) and Home's feed on each (`followHost`).
 */
import type { ConnectionState } from "@polaris/protocol";
import { type DeviceKeys, type LinkedHost, makeRelayDevice } from "@polaris/client/relay";
import { followHost } from "../../src/home/feed/follow.ts";
import { relayTransport } from "../../src/relay/transport.ts";
import { type HostConnection, openHostConnection } from "../../src/runtime/hostConnection.ts";

/**
 * Coming to the front, as `CheckAlive` does it. The one place to change when the app gets another
 * way in: every resume scenario goes through here.
 */
export const comeToFront = (connections: ReadonlyArray<HostConnection>) => {
  for (const connection of connections) connection.checkAlive();
};

export interface Phone {
  readonly connections: ReadonlyArray<HostConnection>;
  readonly close: () => Promise<void>;
}

export const openPhone = (keys: DeviceKeys, hosts: ReadonlyArray<LinkedHost>): Phone => {
  const device = makeRelayDevice(keys);

  const connections = hosts.map((host) =>
    openHostConnection({
      hostId: host.hostId,
      name: host.hostName,
      transport: relayTransport(device, host),
    })
  );

  return {
    connections,
    close: async () => {
      await Promise.all(connections.map((connection) => connection.close()));
      device.close();
    },
  };
};

/** What one Host showed since the watch began. */
export interface HostWatch {
  /** When its status last became Connected; the start while it never left. */
  readonly connectedAt: () => number;
  /** When a feed opened with the watch got its Snapshot; null until then. */
  readonly snapshotAt: () => number | null;
  /** Every Connection State shown, the first included. */
  readonly shown: () => ReadonlySet<ConnectionState>;
  /** Why a connection or an attempt ended, in the connection's own words. */
  readonly losses: () => ReadonlySet<string>;
  readonly stop: () => void;
}

/**
 * Watches from now until the Host is live. The Snapshot is a new feed's: a feed that resumes gets
 * only what it missed, and none of it says when a healthy link is known to work.
 */
export const watchHost = (connection: HostConnection, now: () => number): HostWatch => {
  const started = now();
  const shown = new Set<ConnectionState>([connection.status().state]);
  const losses = new Set<string>();
  let connectedAt = started;
  let snapshotAt: number | null = null;
  let last = connection.status().state;

  const unsubscribe = connection.subscribe(() => {
    const { state, failure } = connection.status();

    if (failure !== null && state !== "connected") losses.add(failure.detail);

    if (state === "connected" && last !== "connected") connectedAt = now();
    last = state;
    shown.add(state);
  });

  const unfollow = followHost(connection, ({ seen, error }) => {
    if (error !== null) throw new Error(`the Host refused its feed: ${error}`);

    if (seen) snapshotAt ??= now();
  });

  return {
    connectedAt: () => connectedAt,
    snapshotAt: () => snapshotAt,
    shown: () => shown,
    losses: () => losses,
    stop: () => {
      unsubscribe();
      unfollow();
    },
  };
};
