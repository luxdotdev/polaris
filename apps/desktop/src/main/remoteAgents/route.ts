/**
 * A Host's Remote Agents route from the Desktop App (ENG-1187; apps/gateway/README.md, Turning
 * the route on): the Account's registration token, the gateway's Host registry, then the Host's
 * user-only `remoteAgents.*`. Off is the reverse, Host first.
 */
import { type AccountRecord, Accounts, isPolarisCloud } from "@polaris/client/accounts";
import {
  GATEWAY_MCP_PATH,
  type PermissionMode,
  PersonId,
  POLARIS_CLOUD_GATEWAY_URL,
  type RemoteAgentGrant,
  type RemoteAgentRouteConfig,
  type RemoteAgentRouteStatus,
} from "@polaris/protocol";
import { Effect } from "effect";
import type { IpcError } from "../../shared/api.ts";
import type { RemoteAgentsView } from "../../shared/remoteAgentsContract.ts";
import { toIpcError } from "../hosts.ts";
import type { InternetFetch } from "../net.ts";
import { registerHost, unregisterHost } from "./gateway.ts";

type GrantChoice = Pick<RemoteAgentRouteConfig, "grant" | "permissionMode">;

/** The Host's route RPCs, each failing with what the user reads. */
export interface RouteHost {
  readonly status: Effect.Effect<RemoteAgentRouteStatus, IpcError>;
  readonly enable: (
    config: RemoteAgentRouteConfig
  ) => Effect.Effect<RemoteAgentRouteStatus, IpcError>;
  readonly disable: Effect.Effect<RemoteAgentRouteStatus, IpcError>;
  readonly setGrant: (
    choice: GrantChoice & { readonly expected: GrantChoice }
  ) => Effect.Effect<RemoteAgentRouteStatus, IpcError>;
}

export interface Gateway {
  readonly fetch: InternetFetch;
  /** Polaris Cloud's unless a test or a self-hosted setup gives another. */
  readonly url?: string;
}

const gatewayUrlOf = (gateway: Gateway) => gateway.url ?? POLARIS_CLOUD_GATEWAY_URL;

const label = (gatewayUrl: string) =>
  gatewayUrl === POLARIS_CLOUD_GATEWAY_URL ? "Polaris Cloud" : new URL(gatewayUrl).host;

const serverLabel = (server: string) =>
  isPolarisCloud(server) ? "Polaris Cloud" : new URL(server).host;

/** A gateway takes 1–40 of letters, digits, space, `.`, `_` and `-`, starting with a letter or digit. */
export const hostNameFor = (name: string): string => {
  const cleaned = name
    .replaceAll(/[^A-Za-z0-9 ._-]/g, "-")
    .replace(/^[^A-Za-z0-9]+/, "")
    .slice(0, 40)
    .trimEnd();

  return cleaned === "" ? "host" : cleaned;
};

/** `read` is always held: the route is off without it. */
const withRead = (grant: RemoteAgentGrant): RemoteAgentGrant =>
  grant.includes("read") ? grant : ["read", ...grant];

const ipc = Effect.mapError(toIpcError);

/** The route's pinned Account, when it is signed in on this Desktop App. */
const accountFor = (status: RemoteAgentRouteStatus) =>
  Effect.gen(function* () {
    const pinned = status.config?.account;

    if (pinned === undefined) return null;
    const list = yield* (yield* Accounts).list;

    return (
      list.find(
        (a) =>
          a.server === pinned.issuer && a.personId === pinned.personId && a.signedOutAt === null
      ) ?? null
    );
  });

/** Each admitted agent's id on the Account Server, by client id; null when it can't be read. */
const agentIds = (account: AccountRecord | null, resource: string) =>
  Effect.gen(function* () {
    if (account === null) return null;

    const listed = yield* (yield* Accounts)
      .remoteAgents(account.id)
      .pipe(Effect.orElseSucceed(() => null));

    if (listed === null) return null;

    return new Map(
      listed.filter((a) => a.resource === resource).map((a) => [a.clientId, a.agentId])
    );
  });

export const viewOf = (status: RemoteAgentRouteStatus) =>
  Effect.gen(function* () {
    const config = status.config;
    const account = yield* accountFor(status);

    const ids = config === null ? null : yield* agentIds(account, config.resource);

    return {
      state: status.state,
      connected: status.connected,
      gatewayLabel: label(config?.gatewayUrl ?? POLARIS_CLOUD_GATEWAY_URL),
      account:
        config === null
          ? null
          : { login: config.account.login, serverLabel: serverLabel(config.account.issuer) },
      accountHere: account !== null,
      accessKnown: ids !== null,
      grant: config?.grant ?? [],
      permissionMode: config?.permissionMode ?? null,
      hostName: config?.hostName ?? null,
      agents: status.agents.map((record) => ({
        clientId: record.agent.clientId,
        name: record.agent.name,
        sessions: record.sessions,
        lastUsedAt: record.lastUsedAt,
        agentId: ids?.get(record.agent.clientId) ?? null,
      })),
    } satisfies RemoteAgentsView;
  });

const signedIn = (accountId: string) =>
  Effect.gen(function* () {
    const list = yield* (yield* Accounts).list;
    const account = list.find((a) => a.id === accountId && a.signedOutAt === null);

    if (account !== undefined) return account;

    return yield* Effect.fail<IpcError>({
      code: "SignedOut",
      message: "Sign in to your Polaris account to turn on remote agents.",
    });
  });

export interface EnableInput {
  readonly accountId: string;
  readonly grant: RemoteAgentGrant;
  readonly permissionMode: PermissionMode | null;
}

export const enable = Effect.fn("RemoteAgents.enable")(function* (
  host: RouteHost,
  gateway: Gateway,
  input: EnableInput
) {
  const account = yield* signedIn(input.accountId);
  const accounts = yield* Accounts;
  const status = yield* host.status;
  const gatewayUrl = gatewayUrlOf(gateway);
  const resource = `${gatewayUrl}${GATEWAY_MCP_PATH}`;
  const jwt = yield* accounts.registrationFor(account.id, resource).pipe(ipc);
  const hostId = status.host.hostId;

  const registered = yield* registerHost(gateway.fetch, gatewayUrl, jwt, hostId, {
    name: hostNameFor(status.host.name),
    relayAddress: status.host.relayAddress,
    noiseKey: status.host.noiseKey,
    relayUrl: status.host.relayUrl,
  });

  const forget = Effect.ignore(unregisterHost(gateway.fetch, gatewayUrl, jwt, hostId));

  if (registered.issuer !== account.server || registered.resource !== resource) {
    yield* forget;

    return yield* Effect.fail<IpcError>({
      code: "GatewayMismatch",
      message: `${label(gatewayUrl)} doesn't take ${serverLabel(account.server)} accounts.`,
    });
  }

  const next = yield* host
    .enable({
      gatewayUrl,
      resource,
      account: {
        issuer: account.server,
        personId: PersonId.make(account.personId),
        login: account.login,
        name: account.name ?? account.login,
      },
      grant: withRead(input.grant),
      link: registered.link,
      hostName: registered.name,
      permissionMode: input.permissionMode,
    })
    .pipe(Effect.tapError(() => forget));

  return yield* viewOf(next);
});

/**
 * Unregistering is best effort: the Host already admits no one. The token goes only to this
 * app's own gateway, never to a URL the Host stored, which a compromised Host could choose.
 */
export const disable = Effect.fn("RemoteAgents.disable")(function* (
  host: RouteHost,
  gateway: Gateway
) {
  const before = yield* host.status;
  const next = yield* host.disable;
  const gatewayUrl = gatewayUrlOf(gateway);
  const resource = `${gatewayUrl}${GATEWAY_MCP_PATH}`;
  const config = before.config;
  const account = yield* accountFor(before);

  if (config?.gatewayUrl === gatewayUrl && config.resource === resource && account !== null)
    yield* (yield* Accounts).registrationFor(account.id, resource).pipe(
      ipc,
      Effect.flatMap((jwt) => unregisterHost(gateway.fetch, gatewayUrl, jwt, before.host.hostId)),
      Effect.ignore
    );

  return yield* viewOf(next);
});

export const setGrant = Effect.fn("RemoteAgents.setGrant")(function* (
  host: RouteHost,
  { grant, permissionMode }: GrantChoice,
  expected: GrantChoice
) {
  return yield* viewOf(yield* host.setGrant({ grant: withRead(grant), permissionMode, expected }));
});

export const revoke = Effect.fn("RemoteAgents.revoke")(function* (
  host: RouteHost,
  agentId: string
) {
  const status = yield* host.status;
  const account = yield* accountFor(status);

  if (account === null)
    return yield* Effect.fail<IpcError>({
      code: "SignedOut",
      message: `Sign in as ${status.config?.account.login ?? "the route's account"} to remove its agents.`,
    });

  yield* (yield* Accounts).removeRemoteAgent(account.id, agentId).pipe(ipc);

  return yield* viewOf(status);
});
