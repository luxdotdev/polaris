/**
 * Remote Agents' Remote Access route (ADR 0124; apps/gateway/README.md is the contract): off by
 * default; turned on from a Desktop App with user access, it pins the user's Account, stores the
 * Grant and the gateway's Host link, and lists that link as a relay peer. Every request is
 * admitted again here: the gateway and the relay are trusted for nothing.
 */
import {
  GATEWAY_MCP_PATH,
  type HostInfo,
  type PermissionMode,
  type RemoteAgentGrant,
  type RemoteAgentIdentity,
  RemoteAgentRecord,
  RemoteAgentRefused,
  type RemoteAgentRouteConfig,
  RemoteAgentRouteError,
  RemoteAgentRouteStatus,
  sameRemoteAgentGrant,
} from "@polaris/protocol";
import { Context, Effect, Layer, Predicate, Redacted } from "effect";
import { GatewayPeer, RelayRoute } from "../linkedDevices/route.ts";
import { type Fetch, isIssuerUrl } from "../shares/jwks.ts";
import { tokenAdmission } from "./admission.ts";
import {
  type AgentUse,
  OFF,
  readRemoteAgents,
  type RemoteAgentsSetting,
  writeRemoteAgents,
} from "./settings.ts";

/** A use is saved again only this long after the last saved one, so a busy agent writes rarely. */
const USE_WRITE_INTERVAL_MS = 60_000;

/** The agent's verified identity and the route's config it was admitted under. */
export interface Admitted {
  readonly agent: RemoteAgentIdentity;
  readonly config: RemoteAgentRouteConfig;
}

type GrantChoice = Pick<RemoteAgentRouteConfig, "grant" | "permissionMode">;

export class RemoteAgentRoute extends Context.Service<
  RemoteAgentRoute,
  {
    readonly status: Effect.Effect<RemoteAgentRouteStatus, RemoteAgentRouteError>;
    readonly enable: (
      config: RemoteAgentRouteConfig
    ) => Effect.Effect<RemoteAgentRouteStatus, RemoteAgentRouteError>;
    readonly disable: Effect.Effect<RemoteAgentRouteStatus, RemoteAgentRouteError>;
    readonly setGrant: (
      grant: RemoteAgentGrant,
      permissionMode: PermissionMode | null,
      /** Writes only while the route holds this; otherwise answers what it holds. */
      expected?: GrantChoice
    ) => Effect.Effect<RemoteAgentRouteStatus, RemoteAgentRouteError>;
    /** The config now; null while off. */
    readonly config: () => RemoteAgentRouteConfig | null;
    /** Admits one request of the gateway's (steps 2–5 of admission) and records the use. */
    readonly admit: (
      token: Redacted.Redacted<string>
    ) => Effect.Effect<Admitted, RemoteAgentRefused>;
    /** The gateway opened a session: `gatewayLastSeenAt`. */
    readonly seen: () => void;
    /** How many unarchived sessions each agent started, by client id; none until bound. */
    readonly bindSessions: (count: (clientId: string) => number) => void;
  }
>()("polaris/daemon/remoteAgents/RemoteAgentRoute") {
  static layer(options: {
    readonly root: string;
    readonly hostInfo: HostInfo;
    /** For tests: the issuer's HTTP and the clock. */
    readonly fetch?: Fetch | undefined;
    readonly now?: (() => number) | undefined;
  }) {
    return Layer.effect(RemoteAgentRoute, makeRoute(options));
  }
}

const invalid = (message: string) =>
  new RemoteAgentRouteError({ reason: "invalid-config", message });

/** A gateway origin: https, or http for one on this machine (as issuers are). */
const isGatewayUrl = isIssuerUrl;

const configRefusal = (config: RemoteAgentRouteConfig): RemoteAgentRouteError | null => {
  if (!isGatewayUrl(config.gatewayUrl))
    return invalid("The gateway URL must be an https:// origin, without a path");

  if (config.resource !== `${config.gatewayUrl}${GATEWAY_MCP_PATH}`)
    return invalid(`The resource must be the gateway's ${GATEWAY_MCP_PATH} endpoint`);

  if (!isIssuerUrl(config.account.issuer))
    return invalid("The Account's issuer must be an https:// origin, without a path");

  return grantRefusal(config.grant);
};

const saveFailed = () =>
  new RemoteAgentRouteError({
    reason: "failed",
    message: "The Remote Agents setting could not be saved",
  });

const grantRefusal = (grant: RemoteAgentGrant) =>
  grant.includes("read") ? null : invalid("The Grant must include read");

const makeRoute = Effect.fn("makeRemoteAgentRoute")(function* (options: {
  readonly root: string;
  readonly hostInfo: HostInfo;
  readonly fetch?: Fetch | undefined;
  readonly now?: (() => number) | undefined;
}) {
  const relay = yield* RelayRoute;
  const peer = yield* GatewayPeer;
  const now = options.now ?? Date.now;
  const tokens = tokenAdmission({ fetch: options.fetch, now });
  let setting = readRemoteAgents(options.root);
  let lastSeen: string | null = null;
  let sessionsOf: (clientId: string) => number = () => 0;
  const savedAt = new Map<string, number>();

  /** Decides from the setting held now and writes in one step; null writes nothing. */
  const change = (decide: (held: RemoteAgentsSetting) => RemoteAgentsSetting | null) =>
    Effect.try({
      try: () => {
        const next = decide(setting);

        if (next === null) return;
        writeRemoteAgents(options.root, next);
        setting = next;
      },
      catch: saveFailed,
    });

  const save = (next: RemoteAgentsSetting) => change(() => next);

  const status = Effect.gen(function* () {
    const link = yield* Effect.mapError(
      relay.linkInfo,
      (error) => new RemoteAgentRouteError({ reason: "failed", message: error.message })
    );

    const on = setting.config !== null;

    return new RemoteAgentRouteStatus({
      state: on ? "on" : "off",
      host: {
        hostId: options.hostInfo.hostId,
        name: options.hostInfo.hostname,
        relayAddress: link.address,
        noiseKey: link.noiseKey,
        relayUrl: link.url,
      },
      config: setting.config,
      connected: on && link.connected,
      gatewayLastSeenAt: on ? lastSeen : null,
      agents: on
        ? setting.agents.map(
            (use) => new RemoteAgentRecord({ ...use, sessions: sessionsOf(use.agent.clientId) })
          )
        : [],
    });
  });

  // The route's peer follows the stored config, and the relay socket with it.
  const publish = () => peer.set(setting.config?.link ?? null);

  publish();

  const record = (agent: RemoteAgentIdentity) => {
    const at = new Date(now()).toISOString();
    const previous = setting.agents.find((use) => use.agent.clientId === agent.clientId);

    const use: AgentUse = {
      agent,
      firstUsedAt: previous?.firstUsedAt ?? at,
      lastUsedAt: at,
    };

    const agents = [use, ...setting.agents.filter((other) => other !== previous)];
    const last = savedAt.get(agent.clientId) ?? 0;
    const renamed = previous?.agent.name !== agent.name;

    setting = { ...setting, agents };

    if (previous !== undefined && !renamed && now() - last < USE_WRITE_INTERVAL_MS)
      return Effect.void;
    savedAt.set(agent.clientId, now());

    return Effect.ignore(save(setting));
  };

  const admit = (token: Redacted.Redacted<string>) =>
    Effect.gen(function* () {
      const config = setting.config;

      if (config === null) return yield* new RemoteAgentRefused({ reason: "route-off" });

      const admitted = yield* Effect.promise(() =>
        tokens.admit({ account: config.account, resource: config.resource }, Redacted.value(token))
      );

      if (Predicate.isString(admitted)) return yield* new RemoteAgentRefused({ reason: admitted });

      // Turned off while the token was checked: nothing runs.
      if (setting.config !== config) return yield* new RemoteAgentRefused({ reason: "route-off" });
      yield* record(admitted);

      return { agent: admitted, config };
    });

  return RemoteAgentRoute.of({
    status,
    enable: Effect.fn("RemoteAgentRoute.enable")(function* (config: RemoteAgentRouteConfig) {
      const refusal = configRefusal(config);

      if (refusal !== null) return yield* refusal;

      if (!(yield* Effect.promise(() => tokens.prime(config.account.issuer))))
        return yield* new RemoteAgentRouteError({
          reason: "issuer-unreachable",
          message: `The Account Server's keys could not be fetched from ${config.account.issuer}`,
        });

      const samePerson =
        setting.config?.account.issuer === config.account.issuer &&
        setting.config.account.personId === config.account.personId;

      yield* save({ config, agents: samePerson ? setting.agents : [] });
      // Listing it again cuts the gateway's open session: it handshakes anew under this config.
      publish();

      return yield* status;
    }),
    disable: Effect.gen(function* () {
      yield* save(OFF);
      savedAt.clear();
      publish();

      return yield* status;
    }),
    setGrant: Effect.fn("RemoteAgentRoute.setGrant")(function* (grant, permissionMode, expected) {
      if (setting.config === null)
        return yield* new RemoteAgentRouteError({
          reason: "route-off",
          message: "Turn Remote Agents on before choosing what they may do",
        });
      const refusal = grantRefusal(grant);

      if (refusal !== null) return yield* refusal;
      yield* change((held) =>
        held.config === null ||
        (expected !== undefined && !sameRemoteAgentGrant(held.config, expected))
          ? null
          : { ...held, config: { ...held.config, grant, permissionMode } }
      );

      return yield* status;
    }),
    config: () => setting.config,
    admit,
    seen: () => {
      lastSeen = new Date(now()).toISOString();
    },
    bindSessions: (count) => {
      sessionsOf = count;
    },
  });
});
