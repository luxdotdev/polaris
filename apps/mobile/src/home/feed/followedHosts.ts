/**
 * Every Host's Connection State and followed feed in one store: one followHost per connection,
 * however many screens read it. Screens read it through `useFollowedHosts`.
 */
import type { HostConnection, HostStatus } from "../../runtime/hostConnection.ts";
import type { CachedHost } from "../cache/record.ts";
import type { HomeCache } from "../cache/homeCache.ts";
import { type FollowedHost, followHost, unseenHost } from "./follow.ts";
import type { ShownConnection } from "./quiet.ts";
import { quietTrackOf } from "./shownConnection.ts";

export interface FollowedHostState {
  readonly connection: HostConnection;
  readonly status: HostStatus;
  /** The live feed only: what the badge, widgets, Live Activity and answers read. */
  readonly followed: FollowedHost;
  /** The last launch's rows, for screens to draw until the feed answers; null once it has. */
  readonly cached: CachedHost | null;
  /** What the screens say of its Connection State. */
  readonly shown: ShownConnection;
}

export interface FollowedHostsStore {
  /** Follows the connections not yet followed and stops the ones no longer listed. */
  readonly follow: (connections: ReadonlyArray<HostConnection>) => void;
  readonly subscribe: (listener: () => void) => () => void;
  /** The same array until a status or feed changes, as useSyncExternalStore requires. */
  readonly snapshot: () => ReadonlyArray<FollowedHostState>;
}

interface Following {
  stop: () => void;
  followed: FollowedHost;
  cached: CachedHost | null;
}

/** A Host's own hostname once it has said it. */
export const nameOf = (connection: HostConnection): string =>
  connection.status().host?.hostname ?? connection.name;

/** Without a cache nothing is kept between launches. */
export const followedHostsStore = (cache: HomeCache | null = null): FollowedHostsStore => {
  const listeners = new Set<() => void>();
  const following = new Map<HostConnection, Following>();
  let connections: ReadonlyArray<HostConnection> = [];
  let current: ReadonlyArray<FollowedHostState> = [];

  const publish = () => {
    current = connections.map((connection) => {
      const entry = following.get(connection);

      return {
        connection,
        status: connection.status(),
        followed: entry?.followed ?? unseenHost,
        cached: entry?.cached ?? null,
        shown: quietTrackOf(connection).get(),
      };
    });

    for (const listener of listeners) listener();
  };

  const start = (connection: HostConnection): Following => {
    const entry: Following = { stop: () => {}, followed: unseenHost, cached: null };
    // Someone else's Host (ADR 0112) is never kept on this phone.
    const kept = connection.teammate === null ? (cache?.open(connection.hostId) ?? null) : null;
    const stopStatus = connection.subscribe(publish);
    const stopShown = quietTrackOf(connection).subscribe(publish);

    const stopFeed = followHost(connection, (followed) => {
      entry.followed = followed;
      entry.cached = null;

      if (followed.state.synchronized && followed.error === null)
        kept?.save({ name: nameOf(connection), state: followed.state });
      publish();
    });

    void kept?.load().then((cached) => {
      // The feed answered, or refused, first: it is what's true.
      if (cached === null || entry.followed !== unseenHost || !following.has(connection)) return;
      entry.cached = cached;
      publish();
    });

    entry.stop = () => {
      stopStatus();
      stopShown();
      stopFeed();
      kept?.close();
    };

    return entry;
  };

  return {
    follow: (next) => {
      for (const [connection, entry] of following) {
        if (next.includes(connection)) continue;
        entry.stop();
        following.delete(connection);
      }

      for (const connection of next) {
        if (!following.has(connection)) following.set(connection, start(connection));
      }

      connections = next;
      publish();
    },
    subscribe: (listener) => {
      listeners.add(listener);

      return () => listeners.delete(listener);
    },
    snapshot: () => current,
  };
};
