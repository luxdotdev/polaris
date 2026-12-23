/** A new session's calls and Hosts over the app's HostConnections (src/runtime/hostConnection.ts). */
import type { Workspace } from "@polaris/protocol";
import { createSessionFeed } from "../review/followSession.ts";
import { forkOffer } from "../runtime/deviceMay.ts";
import type { HostConnection } from "../runtime/hostConnection.ts";
import { tracedDispatch } from "../selfTraces/index.ts";
import type { NewSessionApi } from "./api.ts";
import { type ForkableSession, forkTurnsOf } from "./forkSource.ts";
import type { SessionUse, SheetHost } from "./model.ts";

/** One Host's workspaces and sessions, as the home feed has them. */
export interface HostFeed {
  readonly workspaces: ReadonlyArray<Workspace>;
  readonly sessions: ReadonlyArray<SessionUse & ForkableSession>;
}

const connectionOf = (hosts: ReadonlyArray<HostConnection>, hostId: string): HostConnection => {
  const connection = hosts.find((h) => h.hostId === hostId);

  if (connection === undefined) throw new Error(`No connection to ${hostId}`);

  return connection;
};

export const newSessionApi = (hosts: ReadonlyArray<HostConnection>): NewSessionApi => ({
  availability: (hostId, refresh = false) =>
    connectionOf(hosts, hostId).run((client) => client["harness.availability"]({ refresh })),
  models: (hostId, harness) =>
    connectionOf(hosts, hostId).run((client) =>
      client["harness.models"]({ harness, refresh: false })
    ),
  dispatch: async (hostId, commandId, command) => {
    await connectionOf(hosts, hostId).run((client) =>
      tracedDispatch(command, commandId, client.dispatch({ commandId, command }))
    );
  },
  followTurns: (hostId, sessionId, set) => {
    const connection = hosts.find((h) => h.hostId === hostId);

    if (connection === undefined) return () => undefined;
    const feed = createSessionFeed();

    const heard = feed.subscribe(() => {
      const view = feed.get(hostId, sessionId);

      if (view.kind === "loading") return;
      set(view.kind === "ready" ? { kind: "ready", value: forkTurnsOf(view.value.turns) } : view);
    });

    const sync = () => feed.sync(connection.live()?.client ?? null, hostId, sessionId);
    const watched = connection.subscribe(sync);

    sync();

    return () => {
      watched();
      heard();
      feed.dispose();
    };
  },
  saveDraft: async (hostId, sessionId, text) => {
    await connectionOf(hosts, hostId).run((client) =>
      client["continuity.saveDraft"]({ sessionId, text })
    );
  },
});

/** A Host as a new session sees it: the name the user gave it, its route and its feed. */
export const sheetHost = (connection: HostConnection, feed: HostFeed | null): SheetHost => {
  const status = connection.status();
  // A Teammate's fork isn't offered, as in the Turn menu (ENG-546).
  const forks = connection.teammate === null && forkOffer(status.capabilities) === "here";

  return {
    hostId: connection.hostId,
    hostName: connection.name,
    connected: status.state === "connected",
    state: status.state,
    latencyMs: status.latencyMs,
    route: connection.route === "relay" ? "relay" : "network",
    homeDir: status.host?.homeDir ?? null,
    workspaces: feed?.workspaces ?? [],
    sessions: feed?.sessions ?? [],
    forkable: forks ? (feed?.sessions ?? []) : null,
    capabilities: status.capabilities,
  };
};
