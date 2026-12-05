/** The `remoteAgents.*` requests behind the typed bridge (ENG-1187); tokens never cross it. */
import type { LiveSession } from "@polaris/client";
import { Effect } from "effect";
import type { RemoteAgentsRequestInputs } from "../../shared/remoteAgentsContract.ts";
import { DesktopAccounts } from "../accounts/index.ts";
import { HostDirectory, toIpcError } from "../hosts.ts";
import type { Handler } from "../ipc/requests.ts";
import { disable, enable, revoke, type RouteHost, setGrant, viewOf } from "./route.ts";

const routeHost = (session: LiveSession): RouteHost => ({
  status: session.client["remoteAgents.status"]().pipe(Effect.mapError(toIpcError)),
  enable: (config) =>
    session.client["remoteAgents.enable"](config).pipe(Effect.mapError(toIpcError)),
  disable: session.client["remoteAgents.disable"]().pipe(Effect.mapError(toIpcError)),
  setGrant: (grant, permissionMode) =>
    session.client["remoteAgents.setGrant"]({ grant, permissionMode }).pipe(
      Effect.mapError(toIpcError)
    ),
});

const hostAt = (hostKey: string) =>
  HostDirectory.use((dir) => dir.connection(hostKey)).pipe(
    Effect.flatMap((c) => c.session),
    Effect.map(routeHost),
    Effect.mapError(toIpcError)
  );

const gateway = DesktopAccounts.useSync((a) => ({ fetch: a.fetch }));

type RemoteAgentsHandlers = { readonly [M in keyof typeof RemoteAgentsRequestInputs]: Handler<M> };

export const remoteAgentsHandlers: RemoteAgentsHandlers = {
  "remoteAgents.status": ({ hostKey }) =>
    Effect.flatMap(hostAt(hostKey), (host) => Effect.flatMap(host.status, viewOf)),
  "remoteAgents.enable": ({ hostKey, accountId, grant, permissionMode }) =>
    Effect.flatMap(Effect.all([hostAt(hostKey), gateway]), ([host, through]) =>
      enable(host, through, { accountId, grant, permissionMode })
    ),
  "remoteAgents.disable": ({ hostKey }) =>
    Effect.flatMap(Effect.all([hostAt(hostKey), gateway]), ([host, through]) =>
      disable(host, through)
    ),
  "remoteAgents.setGrant": ({ hostKey, grant, permissionMode }) =>
    Effect.flatMap(hostAt(hostKey), (host) => setGrant(host, grant, permissionMode)),
  "remoteAgents.revoke": ({ hostKey, agentId }) =>
    Effect.flatMap(hostAt(hostKey), (host) => revoke(host, agentId)),
};
