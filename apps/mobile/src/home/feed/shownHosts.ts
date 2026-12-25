/**
 * The followed Hosts as the screens draw them: their quiet Connection State, and the last launch's
 * rows until each feed answers (ENG-1821). Counts outside a screen read `homeHostsOf` instead.
 */
import type { HomeHost } from "../model/home.ts";
import type { FollowedHostState } from "./followedHosts.ts";
import { ShownConnection } from "./quiet.ts";

export const shownHostOf = ({
  connection,
  status,
  followed,
  cached,
  shown,
}: FollowedHostState): HomeHost => {
  const waiting = !followed.seen && followed.error === null;
  const fromCache = waiting && cached !== null;

  const host = {
    hostId: connection.hostId,
    name: status.host?.hostname ?? cached?.name ?? connection.name,
    followed: fromCache ? { ...followed, state: cached.state } : followed,
    failure: status.failure?.detail ?? null,
    cached: fromCache,
  };

  return ShownConnection.$match(shown, {
    Connected: () => ({ ...host, connection: "connected" as const, updating: waiting }),
    Settling: () => ({ ...host, connection: "connected" as const, updating: waiting }),
    Updating: () => ({ ...host, connection: "connected" as const, updating: true }),
    Away: ({ connection: away }) => ({ ...host, connection: away, updating: false }),
  });
};

export const shownHostsOf = (hosts: ReadonlyArray<FollowedHostState>): ReadonlyArray<HomeHost> =>
  hosts.map(shownHostOf);
