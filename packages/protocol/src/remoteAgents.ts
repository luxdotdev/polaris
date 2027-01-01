/**
 * Remote Agents (CONTEXT.md: Remote Agent, Polaris Gateway, Remote Access; ADR 0124): the
 * route a Desktop App turns on per Host, the access token a Remote Agent's request carries,
 * the Remote catalog's tool inputs, and the RPC group a Polaris Gateway calls on a Host over
 * the relay. `apps/gateway/README.md` is the contract these schemas implement.
 * Capability `remote-agents`.
 */
import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import type { Capability } from "./capabilities.ts";
import type { DeviceAccess } from "./deviceGrants.ts";
import { PermissionMode } from "./domain.ts";
import { Unsupported } from "./errors.ts";
import type { RpcAccess } from "./grants.ts";
import { HostId, PersonId, Timestamp } from "./ids.ts";
import { RelayAddress } from "./relay/wire.ts";
import type { UserAccessNeed } from "./userAccess.ts";

// ── Constants ───────────────────────────────────────────────────────────────

/** Polaris Cloud's gateway: the one a Host registers with unless the user gives their own. */
export const POLARIS_CLOUD_GATEWAY_URL = "https://mcp.polaris.lux.dev";

/** The path of a gateway's MCP endpoint; its resource identifier is its origin plus this. */
export const GATEWAY_MCP_PATH = "/mcp";

/** The OAuth scope a Remote Agent's access token must hold. */
export const REMOTE_AGENT_SCOPE = "agent";

/** The scope an access token needs at the site's Telemetry MCP, and only there (ADR 0171). */
export const TELEMETRY_SCOPE = "telemetry";

/** The scope of the short token a Desktop App manages the Host registry with; never admitted by a Host. */
export const GATEWAY_REGISTRATION_SCOPE = "hosts";

/** The JWT `typ` of a Remote Agent's access token (RFC 9068). */
export const REMOTE_AGENT_TOKEN_TYP = "at+jwt";

/** How long an access token lives: revoking one agent cuts it off within this (ADR 0124). */
export const REMOTE_AGENT_TOKEN_LIFETIME_S = 15 * 60;

/** How long a registration token lives. */
export const GATEWAY_REGISTRATION_LIFETIME_S = 5 * 60;

/** Clock difference a Host allows when it checks a token's `exp`, `nbf` and `iat`. */
export const REMOTE_AGENT_CLOCK_SKEW_S = 30;

/** The most text a Remote catalog tool returns. */
export const REMOTE_TOOL_TEXT_MAX = 16_000;

/** The longest `session` holds a call for the session to stop working. */
export const REMOTE_SESSION_WAIT_MAX_S = 45;

/** The longest a prompt or reply may be, in characters. */
export const REMOTE_PROMPT_MAX = 32_000;

/** Hosts one person may register with one gateway. */
export const GATEWAY_MAX_HOSTS = 16;

/** Sessions, Workspaces and Models a Host's summary lists at most. */
export const REMOTE_SUMMARY_MAX_SESSIONS = 20;

export const REMOTE_SUMMARY_MAX_WORKSPACES = 50;

export const REMOTE_SUMMARY_MAX_MODELS = 20;

/** A key as base64url without padding: 32 bytes. */
const Key = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/));

/** The name Remote Agents call a Host by: what `hosts` lists and `host` takes. */
export const RemoteHostName = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$/)
);

// ── Identity ────────────────────────────────────────────────────────────────

/**
 * One Remote Agent: an OAuth client of the Account Server. `clientId` is its Client ID
 * Metadata Document URL (the token's `azp`); `name` its display name (`client_name`), for
 * people to read and never for a decision. These are the fields of the `RemoteAgent` case
 * of `Actor` and `Starter`.
 */
export class RemoteAgentIdentity extends Schema.Class<RemoteAgentIdentity>("RemoteAgentIdentity")({
  clientId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2048)),
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100)),
}) {}

/** The Account a Host pinned when the route was turned on: the only person it admits. */
export class RemoteAgentAccount extends Schema.Class<RemoteAgentAccount>("RemoteAgentAccount")({
  /** The Account Server's origin, exactly as tokens carry it in `iss`. */
  issuer: Schema.String,
  personId: PersonId,
  /** For display in Settings; never compared. */
  login: Schema.String,
  name: Schema.String,
}) {}

/**
 * The claims of a Remote Agent's access token, exactly as the Account Server signs them
 * (apps/accounts/README.md, MCP OAuth): an EdDSA JWT with header `typ: "at+jwt"`.
 */
export class RemoteAgentTokenClaims extends Schema.Class<RemoteAgentTokenClaims>(
  "RemoteAgentTokenClaims"
)({
  iss: Schema.String,
  /** The gateway's resource identifier, alone or in a list. */
  aud: Schema.Union([Schema.String, Schema.Array(Schema.String)]),
  sub: PersonId,
  /** The OAuth client id: the agent's Client ID Metadata Document URL. */
  azp: Schema.String,
  /** The client's display name when the token was issued. */
  client_name: Schema.optionalKey(Schema.String),
  /** Space-separated; must hold `REMOTE_AGENT_SCOPE`. */
  scope: Schema.String,
  /** Seconds since the epoch, as JWTs carry them. */
  iat: Schema.optionalKey(Schema.Int),
  nbf: Schema.optionalKey(Schema.Int),
  exp: Schema.Int,
  jti: Schema.optionalKey(Schema.String),
}) {}

/**
 * The claims of a registration token (apps/accounts/README.md): an EdDSA JWT with header
 * `typ: "polaris-registration+jwt"`, for the gateway's Host registry only.
 */
export class GatewayRegistrationClaims extends Schema.Class<GatewayRegistrationClaims>(
  "GatewayRegistrationClaims"
)({
  iss: Schema.String,
  aud: Schema.String,
  sub: PersonId,
  /** Exactly `GATEWAY_REGISTRATION_SCOPE`. */
  scope: Schema.String,
  iat: Schema.optionalKey(Schema.Int),
  exp: Schema.Int,
}) {}

// ── The route's Grant ───────────────────────────────────────────────────────

/**
 * What the route may hold. `read`: Workspaces, Harnesses and every Agent Session's state and
 * transcript. `start`: start Agent Sessions. `turn`: send Turns to sessions the same Remote
 * Agent started; a Turn to any other session raises an Approval each time. Approvals, secrets,
 * settings, comments and voice are never grantable to a Remote Agent.
 */
export const RemoteAgentGrantKind = Schema.Literals(["read", "start", "turn"]);

export type RemoteAgentGrantKind = typeof RemoteAgentGrantKind.Type;

/** A set, sent as an array. `read` is always in it: the route is off without it. */
export const RemoteAgentGrant = Schema.Array(RemoteAgentGrantKind);

export type RemoteAgentGrant = typeof RemoteAgentGrant.Type;

/** Whether two Grants and Permission Modes are the same; a Grant is a set, so in any order. */
export const sameRemoteAgentGrant = (
  a: { readonly grant: RemoteAgentGrant; readonly permissionMode: PermissionMode | null },
  b: { readonly grant: RemoteAgentGrant; readonly permissionMode: PermissionMode | null }
): boolean => {
  const held = new Set(a.grant);
  const other = new Set(b.grant);

  return (
    a.permissionMode === b.permissionMode &&
    held.size === other.size &&
    [...held].every((kind) => other.has(kind))
  );
};

/** The Grant a newly turned-on route holds. */
export const DEFAULT_REMOTE_AGENT_GRANT: RemoteAgentGrant = ["read", "start", "turn"];

// ── The route on a Host (Desktop App ↔ Daemon) ──────────────────────────────

/** A relay party: where it is reached and the Noise static key it proves. */
export const RelayParty = Schema.Struct({
  relayAddress: RelayAddress,
  /** X25519 Noise static public key, base64url. */
  noiseKey: Key,
});

export type RelayParty = typeof RelayParty.Type;

/** A Remote Agent this Host has admitted at least once, for Settings. */
export class RemoteAgentRecord extends Schema.Class<RemoteAgentRecord>("RemoteAgentRecord")({
  agent: RemoteAgentIdentity,
  firstUsedAt: Timestamp,
  lastUsedAt: Timestamp,
  /** Agent Sessions it started on this Host that are not archived. */
  sessions: Schema.Int,
}) {}

/** What a Desktop App stores on a Host to turn the route on. */
export const RemoteAgentRouteConfig = Schema.Struct({
  /** The gateway's origin, e.g. `POLARIS_CLOUD_GATEWAY_URL`. */
  gatewayUrl: Schema.String,
  /** The gateway's resource identifier: the `aud` this Host requires of every token. */
  resource: Schema.String,
  account: RemoteAgentAccount,
  grant: RemoteAgentGrant,
  /** The gateway's end of this Host's link, as its register endpoint answered. */
  link: RelayParty,
  /** The name the gateway registered this Host under. */
  hostName: RemoteHostName,
  /**
   * The Permission Mode of sessions a Remote Agent starts; null takes the Host's default for
   * new sessions. An agent never chooses it.
   */
  permissionMode: Schema.NullOr(PermissionMode),
});

export type RemoteAgentRouteConfig = typeof RemoteAgentRouteConfig.Type;

export class RemoteAgentRouteStatus extends Schema.Class<RemoteAgentRouteStatus>(
  "RemoteAgentRouteStatus"
)({
  /** Whether the user turned Remote Agents on for this Host. Off by default. */
  state: Schema.Literals(["on", "off"]),
  /** What the Desktop App registers with a gateway; present whether the route is on or off. */
  host: Schema.Struct({
    hostId: HostId,
    /** The Host's own name, a starting point for `hostName`. */
    name: Schema.String,
    ...RelayParty.fields,
    /** The relay this Host dials, `wss://<relay>/v1`: the gateway must dial the same one. */
    relayUrl: Schema.String,
  }),
  /** Null while off. */
  config: Schema.NullOr(RemoteAgentRouteConfig),
  /** On, and the relay accepted the Daemon's key proof on the current socket. */
  connected: Schema.Boolean,
  /** When the gateway last opened a session with this Host; null until it did. */
  gatewayLastSeenAt: Schema.NullOr(Timestamp),
  /** Newest use first; empty while off. */
  agents: Schema.Array(RemoteAgentRecord),
}) {}

export class RemoteAgentRouteError extends Schema.TaggedError<RemoteAgentRouteError>()(
  "RemoteAgentRouteError",
  {
    /**
     * `invalid-config`: a URL, key or Grant the Host can't use (`message` names it).
     * `issuer-unreachable`: the pinned issuer's keys could not be fetched over TLS.
     * `route-off`: `setGrant` needs the route on. `failed`: the Host's relay keys can't be
     * read or made.
     */
    reason: Schema.Literals(["invalid-config", "issuer-unreachable", "route-off", "failed"]),
    message: Schema.String,
  }
) {}

const routeError = Schema.Union([RemoteAgentRouteError, Unsupported]);

/** The route as it stands, with what a gateway needs to register this Host. */
export const GetRemoteAgentRoute = Rpc.make("remoteAgents.status", {
  success: RemoteAgentRouteStatus,
  error: routeError,
});

/**
 * Turns the route on: pins `account`, stores the config, fetches the issuer's keys, dials the
 * relay if no other route has, and lists `link.relayAddress` as a peer. On again replaces the
 * config and closes the gateway's open session.
 */
export const EnableRemoteAgentRoute = Rpc.make("remoteAgents.enable", {
  payload: RemoteAgentRouteConfig,
  success: RemoteAgentRouteStatus,
  error: routeError,
});

/**
 * Turns the route off: closes the gateway's session, stops listing its address and forgets the
 * link and the pinned Account. Every Remote Agent is cut at once; off again is fine.
 */
export const DisableRemoteAgentRoute = Rpc.make("remoteAgents.disable", {
  success: RemoteAgentRouteStatus,
  error: routeError,
});

/**
 * Replaces the route's Grant and Permission Mode; they apply from the next request. With
 * `expected`, only while the route still holds that: otherwise nothing is written, and the
 * status answered holds what another Client set (ENG-1629, V-341). A Client that sends none
 * overwrites, and a Daemon from before `expected` ignores it.
 */
export const SetRemoteAgentGrant = Rpc.make("remoteAgents.setGrant", {
  payload: {
    grant: RemoteAgentGrant,
    permissionMode: Schema.NullOr(PermissionMode),
    expected: Schema.optionalKey(
      Schema.Struct({ grant: RemoteAgentGrant, permissionMode: Schema.NullOr(PermissionMode) })
    ),
  },
  success: RemoteAgentRouteStatus,
  error: routeError,
});

/** The Desktop App's RPCs for the route; merged into `DaemonRpcDefinitions` with their handlers. */
export class RemoteAgentRouteRpcs extends RpcGroup.make(
  GetRemoteAgentRoute,
  EnableRemoteAgentRoute,
  DisableRemoteAgentRoute,
  SetRemoteAgentGrant
) {}

type RemoteAgentRouteTag = RpcGroup.Rpcs<typeof RemoteAgentRouteRpcs>["_tag"];

/**
 * Each route RPC's row in the exhaustive tables, to copy when the group is merged:
 * `RPC_GRANTS`, `USER_RPCS`, `DEVICE_RPCS` and `RPC_CAPABILITIES`.
 */
export const REMOTE_AGENT_ROUTE_ACCESS = {
  "remoteAgents.status": { grant: "client", user: "any", device: "local" },
  "remoteAgents.enable": { grant: "client", user: "user", device: "local" },
  "remoteAgents.disable": { grant: "client", user: "user", device: "local" },
  "remoteAgents.setGrant": { grant: "client", user: "user", device: "local" },
} as const satisfies Record<
  RemoteAgentRouteTag,
  { grant: RpcAccess; user: UserAccessNeed; device: DeviceAccess }
>;

export const REMOTE_AGENT_ROUTE_CAPABILITY = "remote-agents" satisfies Capability;

// ── The Remote catalog's tools ──────────────────────────────────────────────

/** The tools a Host serves a Remote Agent; `hosts` is the gateway's own. */
export const RemoteHostTool = Schema.Literals(["delegate", "session"]);

export type RemoteHostTool = typeof RemoteHostTool.Type;

/** So a retried call never acts twice. */
export const RemoteRequestId = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,64}$/));

const Prompt = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(REMOTE_PROMPT_MAX));

/** `hosts` takes nothing. */
export const HostsInput = Schema.Struct({});

const SessionName = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200));

/** The fields only a new session takes; with `session`, each is refused. */
const NEW_SESSION_ONLY = ["harness", "model", "worktree"] as const;

/**
 * `delegate`: work for one Host. With `workspace`, a new Agent Session; with `session`, a new
 * Turn for a session this Remote Agent started. The gateway resolves `host`; the Host the rest.
 */
export const DelegateInput = Schema.Struct({
  /** A Host's name as `hosts` lists it. Left out, the only registered Host. */
  host: Schema.optionalKey(RemoteHostName),
  /** A Workspace's name on that Host as `hosts` lists it; case is ignored. A new session. */
  workspace: Schema.optionalKey(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200))
  ),
  /** A session this Remote Agent started, as `session` takes it: `prompt` is its next Turn. */
  session: Schema.optionalKey(SessionName),
  /** What the session's agent should do: a new session's first Turn, or the next one. */
  prompt: Prompt,
  /** A Harness as `hosts` lists it; default the Host's default Harness. New sessions only. */
  harness: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(40))),
  /** A Model as `hosts` lists it under that Harness; default the Harness's own. New sessions only. */
  model: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(100))),
  /** Default true: work in a new Worktree on a branch the Host names. False: the Workspace's own checkout. */
  worktree: Schema.optionalKey(Schema.Boolean),
  requestId: Schema.optionalKey(RemoteRequestId),
}).check(
  Schema.makeFilter((input) => (input.workspace === undefined) !== (input.session === undefined), {
    expected:
      "workspace for a new session, or session for more work in one you started; exactly one",
  }),
  Schema.makeFilter(
    (input) => input.session === undefined || NEW_SESSION_ONLY.every((field) => !(field in input)),
    { expected: "no harness, model or worktree with session: they are for a new session only" }
  )
);

export type DelegateInput = typeof DelegateInput.Type;

/** `session`: read one Agent Session, optionally waiting for it to stop working. Reads only. */
export const SessionToolInput = Schema.Struct({
  /** Left out: the only registered Host, else whichever online Host has the session. */
  host: Schema.optionalKey(RemoteHostName),
  /** The name `delegate` or `hosts` gave: a session id, a unique prefix of 6+ characters, or its exact title. */
  session: SessionName,
  /** Seconds to hold the call until the session is no longer Starting or Working; default 0. */
  wait: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: REMOTE_SESSION_WAIT_MAX_S }))
  ),
  /** A path the session changed, as its result lists it: that file's whole diff instead of the transcript. */
  file: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(1_000))),
});

export type SessionToolInput = typeof SessionToolInput.Type;

/**
 * @deprecated The `session` input before `delegate` took `{session, prompt}`: `reply` sends a
 * Turn first. A Host still takes it from gateways that predate `REMOTE_MORE_WORK` (ENG-1241).
 */
export const LegacySessionReplyInput = Schema.Struct({
  ...SessionToolInput.fields,
  reply: Prompt,
  requestId: Schema.optionalKey(RemoteRequestId),
});

export type LegacySessionReplyInput = typeof LegacySessionReplyInput.Type;

/** What `tools/list` says of each tool; a gateway serves these without asking a Host. */
export const REMOTE_CATALOG = {
  hosts: {
    description:
      "List the user's machines (hosts) that allow remote agents: whether each is online, its workspaces, harnesses and models, and its agent sessions, yours first. Call it first to get the names delegate and session take. Reads only.",
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  delegate: {
    description:
      "Hand coding work to one of the user's hosts and return at once without waiting for it. With workspace, start a new agent session there; with session, send more work (a new turn) to a session you started. Sessions you did not start are refused: delegate a new one instead. Then call session with wait to follow it. The session runs with the permissions the user chose for remote agents; it may stop to ask the user for approval, which only they can give.",
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  },
  session: {
    description:
      "Read an agent session on one of the user's hosts: its state, what it changed (each file's +/- lines and a unified diff since it started, cut to fit) and the end of its transcript. With file, one changed file's whole diff. With wait (up to 45 seconds) the call holds until the session stops working. Reads only: delegate sends a session more work. You can never answer an approval yourself.",
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
} as const;

/** One problem and what to do about it, as every Polaris MCP error carries. */
export const RemoteFinding = Schema.Struct({
  /** `E-…`; apps/gateway/README.md lists them. */
  code: Schema.String,
  message: Schema.String,
  fix: Schema.String,
});

export type RemoteFinding = typeof RemoteFinding.Type;

/** Who can apply an error's fix: the calling agent, or only the user. */
export type RemoteFixer = "agent" | "user";

/** An error result's last line, for the gateway's findings and a Host's alike. */
export const remoteErrorNext = (by: RemoteFixer) =>
  by === "user"
    ? "Next: tell the user; call again after they have."
    : "Next: apply the fix, then call again.";

/** A session's state as a Remote Agent reads it. */
export const RemoteSessionState = Schema.Literals([
  "starting",
  "working",
  "needs-you",
  "idle",
  "in-terminal",
  "dormant",
  "failed",
  "limited",
  "archived",
]);

export type RemoteSessionState = typeof RemoteSessionState.Type;

/** One Agent Session in a summary or a tool's `structuredContent`. */
export const RemoteSessionRef = Schema.Struct({
  /** The first 8 characters of its id: what `session` takes. */
  name: Schema.String,
  title: Schema.String,
  workspace: Schema.String,
  harness: Schema.String,
  state: RemoteSessionState,
  /** Whether the calling Remote Agent started it, so `delegate` may send it more work. */
  yours: Schema.Boolean,
  /** When its state last changed. */
  since: Timestamp,
});

export type RemoteSessionRef = typeof RemoteSessionRef.Type;

/** A tool's answer as the Host wrote it; the gateway passes it on unchanged. */
export class RemoteToolResult extends Schema.Class<RemoteToolResult>("RemoteToolResult")({
  /** At most `REMOTE_TOOL_TEXT_MAX` characters; an error's text holds every finding and its fix. */
  text: Schema.String,
  isError: Schema.Boolean,
  /** Empty unless `isError`. */
  findings: Schema.Array(RemoteFinding),
  /** The session the call was about; null for an error before one was found. */
  session: Schema.NullOr(RemoteSessionRef),
  /** More work sent with `delegate` is held for the user's Approval: call again after they answer. */
  pending: Schema.Boolean,
}) {}

/**
 * A Host's `capabilities` entry: `delegate` takes `{session, prompt}`. A gateway sends a Host
 * without it the legacy `session {session, reply}` instead (apps/gateway/README.md).
 */
export const REMOTE_MORE_WORK = "delegate-session";

/** What `hosts` shows of one Host that answered. */
export class RemoteHostSummary extends Schema.Class<RemoteHostSummary>("RemoteHostSummary")({
  /** The Daemon's release, e.g. `0.9.2`. */
  version: Schema.String,
  /** The tools this Host serves, so a gateway can name an outdated Host before calling. */
  tools: Schema.Array(Schema.String),
  /** Contract changes within a tool this Host takes, e.g. `REMOTE_MORE_WORK`; absent before them. */
  capabilities: Schema.optionalKey(Schema.Array(Schema.String)),
  grant: RemoteAgentGrant,
  /** Visible Workspaces by name, most recently used first. */
  workspaces: Schema.Array(Schema.Struct({ name: Schema.String })).check(
    Schema.isMaxLength(REMOTE_SUMMARY_MAX_WORKSPACES)
  ),
  workspacesOmitted: Schema.Int,
  /** Harnesses ready to run here (installed and signed in). */
  harnesses: Schema.Array(
    Schema.Struct({
      kind: Schema.String,
      isDefault: Schema.Boolean,
      models: Schema.Array(Schema.String).check(Schema.isMaxLength(REMOTE_SUMMARY_MAX_MODELS)),
    })
  ),
  /** Unarchived sessions: the caller's first, then by latest change. */
  sessions: Schema.Array(RemoteSessionRef).check(Schema.isMaxLength(REMOTE_SUMMARY_MAX_SESSIONS)),
  sessionsOmitted: Schema.Int,
}) {}

// ── Gateway → Host ──────────────────────────────────────────────────────────

/** A request the Host does not admit, decided before any tool runs. */
export class RemoteAgentRefused extends Schema.TaggedError<RemoteAgentRefused>()(
  "RemoteAgentRefused",
  {
    /**
     * `route-off`: the route was turned off while the session was open. `malformed`: not an
     * access token (wrong `typ`, no `azp`). `signature`: no key of the pinned issuer signed
     * it. `expired`: past `exp`, or not valid yet. `issuer-unreachable`: its keys could not be
     * fetched and none is cached. `issuer`, `audience`, `person`, `scope`: `iss` is not the
     * pinned issuer, `aud` lacks the pinned resource, `sub` is not the pinned person, or
     * `scope` lacks `agent`.
     */
    reason: Schema.Literals([
      "route-off",
      "malformed",
      "signature",
      "expired",
      "issuer-unreachable",
      "issuer",
      "audience",
      "person",
      "scope",
    ]),
  }
) {
  override get message(): string {
    return this.reason === "route-off"
      ? "Remote agents are turned off on this host"
      : "This host could not confirm the remote agent's token";
  }
}

/** The Remote Agent's access token, as its request to the gateway carried it. Never logged. */
const AccessToken = Schema.RedactedFromValue(Schema.String);

/** What `hosts` shows of this Host. Needs `read`. */
export const RemoteAgentSummary = Rpc.make("remoteAgent.summary", {
  payload: { token: AccessToken },
  success: RemoteHostSummary,
  error: RemoteAgentRefused,
});

/**
 * Runs one Remote catalog tool as the token's Remote Agent. `tool` and `input` are parsed by
 * the Host's Remote binding, so an unknown tool or a bad input is a result with findings
 * (`E-HOST-OUTDATED`, `E-INPUT`), never a decode failure. Holds up to `wait` seconds.
 */
export const RemoteAgentCall = Rpc.make("remoteAgent.call", {
  payload: { token: AccessToken, tool: Schema.String, input: Schema.Json },
  success: RemoteToolResult,
  error: RemoteAgentRefused,
});

/**
 * Everything a Polaris Gateway may call on a Host, over the gateway's Noise session on the
 * relay. It is a group of its own: no `hello`, no feeds, no `dispatch`, and none of
 * `DaemonRpcs` is served on that session.
 */
export class RemoteAgentRpcs extends RpcGroup.make(RemoteAgentSummary, RemoteAgentCall) {}
