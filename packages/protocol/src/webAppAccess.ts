/**
 * Web App access (CONTEXT.md: Web App, Linked Device, Remote Access, Account; ADR 0148, 0149):
 * the route a Desktop App turns on per Host, the statement a browser presents in its Noise
 * init, the Host's registration with the Account Server, the announcements of a new browser or
 * a passkey change and the check the Web App makes of each Host. `apps/accounts/README.md` (Web App) is the Account
 * Server's half of this contract. Capability `web-app-access`.
 */
import { Option, Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import { type Capability, PROTOCOL_VERSION } from "./capabilities.ts";
import type { DeviceAccess } from "./deviceGrants.ts";
import { NotFound, Unsupported } from "./errors.ts";
import type { RpcAccess } from "./grants.ts";
import { HostId, PersonId, Timestamp } from "./ids.ts";
import { LinkedDevice } from "./linkedDevices.ts";
import type { PushMessage } from "./relay/push.ts";
import { RelayAddress } from "./relay/wire.ts";
import { STATEMENT_LIFETIME_S } from "./shares.ts";
import type { UserAccessNeed } from "./userAccess.ts";

// ── Constants ───────────────────────────────────────────────────────────────

export const WEB_APP_ACCESS_CAPABILITY = "web-app-access" satisfies Capability;

/** Polaris Cloud's Web App: the only origin it is served from (ADR 0149). */
export const POLARIS_CLOUD_WEB_APP_URL = "https://app.polaris.lux.dev";

/** The JWT `typ` of a Web App statement: a Teammate's statement or an access token never is one. */
export const WEB_APP_STATEMENT_TYP = "polaris-web-app+jwt";

/** How long a Web App statement lives: revoking a browser in Account Settings ends within it. */
export const WEB_APP_STATEMENT_LIFETIME_S = STATEMENT_LIFETIME_S;

/** Clock difference a Host allows when it checks a statement's `exp`, `nbf` and `iat`. */
export const WEB_APP_STATEMENT_CLOCK_SKEW_S = 30;

/** The `amr` value a statement must carry: the Account's passkey vouched for this browser. */
export const WEB_APP_PASSKEY_AMR = "passkey";

/**
 * How old a statement's `auth_time` may be: past it the Host refuses the statement
 * (`passkey-stale`) until a new passkey ceremony registers the browser's key again.
 */
export const WEB_APP_PASSKEY_MAX_AGE_S = 30 * 24 * 60 * 60;

/** The `PushMessage.kind` of a push for a new Web App browser or a passkey change. */
export const WEB_APP_PUSH_KIND = "web-app-access" satisfies PushMessage["kind"];

/** A browser's key stops opening a Host after this long unused there (ADR 0148). */
export const WEB_APP_BROWSER_IDLE_EXPIRY_MS = 14 * 24 * 60 * 60 * 1000;

/** The most a browser's Noise init payload may weigh. */
export const WEB_APP_INIT_MAX_BYTES = 4096;

/** Web App browsers one Host keeps linked; the relay caps a Host's peers at 64 in all. */
export const WEB_APP_MAX_BROWSERS = 16;

/** Hosts one person may register with one Account Server. */
export const WEB_APP_MAX_HOSTS = 16;

/** What a Host's registration signature starts with, before the registration's own bytes. */
export const WEB_APP_HOST_REGISTRATION_CONTEXT = "polaris-web-app/1 host\0";

/** How long a signed registration may be presented after `issuedAt`. */
export const WEB_APP_HOST_REGISTRATION_LIFETIME_S = 5 * 60;

/** A 32-byte key as base64url without padding. */
const Key = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/));

/** A 64-byte Ed25519 signature as base64url without padding. */
const Signature = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{86}$/));

const DeviceName = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100));

// ── The bound Account ───────────────────────────────────────────────────────

/** The one person on one Account Server a Host is bound to: the only one whose browsers it admits. */
export class WebAppAccount extends Schema.Class<WebAppAccount>("WebAppAccount")({
  /** The Account Server's origin, exactly as statements carry it in `iss`: the pinned issuer. */
  issuer: Schema.String,
  personId: PersonId,
  /** For display in Settings; never compared. */
  login: Schema.String,
  name: Schema.String,
}) {}

// ── The statement ───────────────────────────────────────────────────────────

/**
 * The claims of a Web App statement, exactly as the Account Server signs them
 * (apps/accounts/README.md, Web App): an EdDSA JWT with header `typ: "polaris-web-app+jwt"`.
 * It binds the person `sub` at `iss` to one browser: its Noise key and its relay address.
 */
export class WebAppStatementClaims extends Schema.Class<WebAppStatementClaims>(
  "WebAppStatementClaims"
)({
  iss: Schema.String,
  /** The issuer again. */
  aud: Schema.String,
  sub: PersonId,
  /** Seconds since the epoch, as JWTs carry them. */
  iat: Schema.Int,
  nbf: Schema.optionalKey(Schema.Int),
  /** At most `WEB_APP_STATEMENT_LIFETIME_S` after `iat`. */
  exp: Schema.Int,
  /** When the person last proved the passkey for this browser's key (`WEB_APP_PASSKEY_MAX_AGE_S`). */
  auth_time: Schema.Int,
  /** Must hold `WEB_APP_PASSKEY_AMR`; a GitHub sign-in alone never yields it. */
  amr: Schema.Array(Schema.String),
  cnf: Schema.Struct({
    /** The browser's X25519 Noise static public key: the key its handshake proves. */
    noiseKey: Key,
    /** The browser's relay address: the only one the Host answers that key from. */
    relayAddress: RelayAddress,
  }),
  /** What the browser called itself, e.g. "Chrome on macOS": shown in the Host's device list. */
  deviceName: DeviceName,
}) {}

/**
 * Whether a statement's passkey ceremony is too old, or dated ahead of the Host's clock, for a
 * Host to admit it at `nowS` (seconds since the epoch).
 */
export const webAppPasskeyStale = (
  claims: Pick<WebAppStatementClaims, "auth_time">,
  nowS: number
): boolean =>
  claims.auth_time > nowS + WEB_APP_STATEMENT_CLOCK_SKEW_S ||
  nowS - claims.auth_time > WEB_APP_PASSKEY_MAX_AGE_S;

/**
 * What a Web App browser sends as the payload of its Noise init (encrypted to the Host; the
 * relay never reads it): its current statement. The Host answers only when it verifies.
 */
export const WebAppInit = Schema.Struct({
  v: Schema.Literal(1),
  /** The statement, a compact JWT (`WebAppStatementClaims`). */
  statement: Schema.String,
});

export type WebAppInit = typeof WebAppInit.Type;

const webAppInitJson = Schema.fromJsonString(WebAppInit);

const encodeWebAppInitJson = Schema.encodeSync(webAppInitJson);

const decodeWebAppInitJson = Schema.decodeUnknownOption(webAppInitJson);

export const encodeWebAppInit = (statement: string): Uint8Array =>
  new TextEncoder().encode(encodeWebAppInitJson({ v: 1, statement }));

/** None for an empty, oversized or unreadable payload: the init is not a Web App browser's. */
export const decodeWebAppInit = (payload: Uint8Array): Option.Option<WebAppInit> =>
  payload.byteLength === 0 || payload.byteLength > WEB_APP_INIT_MAX_BYTES
    ? Option.none()
    : decodeWebAppInitJson(new TextDecoder().decode(payload));

/**
 * Why a Host does not accept a Web App statement. In the handshake a refusal is silence (the
 * browser sees a Host that did not answer); `webAppAccess.refreshStatement` names the reason.
 *
 * Admission is synchronous: the Host decides inside the Noise handshake and never fetches
 * there. It keeps the pinned issuer's JWKS warm (fetched when the route is turned on, then in
 * the background, and again when a statement names a `kid` it does not hold) and refuses on a
 * miss as `issuer-unreachable`; the browser retries.
 */
export class WebAppStatementRejected extends Schema.TaggedError<WebAppStatementRejected>()(
  "WebAppStatementRejected",
  {
    /**
     * `malformed`: not a JWT of these claims. `type`: another `typ` or `aud`. `signature`: no
     * key of the pinned issuer signed it. `expired`: past `exp`, not valid yet, or longer-lived
     * than a statement may be. `issuer-unreachable`: no cached key of the pinned issuer matches
     * its `kid` yet. `issuer`:
     * not the pinned issuer. `person`: not the bound person. `device`: bound to another Noise
     * key than the connection proved. `address`: bound to another relay address than the
     * connection's. `passkey`: `amr` lacks `WEB_APP_PASSKEY_AMR`. `passkey-stale`: `auth_time` is
     * older than `WEB_APP_PASSKEY_MAX_AGE_S`. `route-off`: Web App access is
     * off on this Host. `unlinked`: this browser was unlinked here, or expired unused.
     * `browser-limit`: the Host is at its browser or pending arrival limit.
     */
    reason: Schema.Literals([
      "malformed",
      "type",
      "signature",
      "expired",
      "issuer-unreachable",
      "issuer",
      "person",
      "device",
      "address",
      "passkey",
      "passkey-stale",
      "route-off",
      "unlinked",
      "browser-limit",
    ]),
  }
) {
  override get message(): string {
    return "This host could not confirm this browser";
  }
}

// ── The Host's registration with the Account Server ─────────────────────────

/** What a Host tells the Account Server about itself when Web App access is turned on. */
export const WebAppHostRegistration = Schema.Struct({
  v: Schema.Literal(1),
  hostId: HostId,
  /** The Host's name, as the Web App lists it. */
  name: DeviceName,
  /** The relay this Host dials, `wss://<relay>/v1`: a browser must dial the same one. */
  relayUrl: Schema.String,
  relayAddress: RelayAddress,
  /** The Host's X25519 Noise static public key, base64url. */
  noiseKey: Key,
  /** The Account the Host is being bound to; the Account Server refuses any other person's. */
  issuer: Schema.String,
  personId: PersonId,
  /** `PROTOCOL_VERSION` of the Daemon, so the Web App can say a Host is too old without reaching it. */
  protocolVersion: Schema.Int,
  daemonVersion: Schema.String,
  /** Refused once `WEB_APP_HOST_REGISTRATION_LIFETIME_S` old. */
  issuedAt: Timestamp,
});

export type WebAppHostRegistration = typeof WebAppHostRegistration.Type;

/**
 * A registration signed by the Host: `registration` is the JSON text of a
 * `WebAppHostRegistration`, `key` the Host's Ed25519 relay key (whose relay address must be
 * the registration's) and `sig` its signature over `webAppHostRegistrationMessage(registration)`.
 */
export const SignedWebAppHostRegistration = Schema.Struct({
  registration: Schema.String,
  key: Key,
  sig: Signature,
});

export type SignedWebAppHostRegistration = typeof SignedWebAppHostRegistration.Type;

/** The bytes a Host signs: the context, then the registration's text exactly as it is sent. */
export const webAppHostRegistrationMessage = (registration: string): Uint8Array =>
  new TextEncoder().encode(`${WEB_APP_HOST_REGISTRATION_CONTEXT}${registration}`);

/** Account Settings shows this code; only the bound Host exchanges it for a challenge. */
export const WebAppRecoveryCode = Schema.String.check(Schema.isPattern(/^[0-9A-F]{10}$/));

export const WEB_APP_RECOVERY_LIFETIME_S = 10 * 60;

/** The challenge is the WebAuthn registration challenge; exp is in Unix seconds. */
export const WebAppRecoveryChallenge = Schema.Struct({ challenge: Key, exp: Schema.Int });

export const WebAppRecoveryApproval = Schema.Struct({
  ...WebAppRecoveryChallenge.fields,
  issuer: Schema.String,
  personId: PersonId,
  hostId: HostId,
});

export const SignedWebAppRecoveryApproval = Schema.Struct({
  approval: Schema.String.check(Schema.isMaxLength(4096)),
  key: Key,
  sig: Signature,
});

/** Domain-separated from both Host registration and relay authentication. */
export const webAppRecoveryMessage = (approval: string): Uint8Array =>
  new TextEncoder().encode(`polaris-web-app/1 recover\0${approval}`);

/** A Host as the Account Server lists it to the Web App (`GET /v1/hosts`). */
export class WebAppHostListing extends Schema.Class<WebAppHostListing>("WebAppHostListing")({
  hostId: HostId,
  name: Schema.String,
  relayUrl: Schema.String,
  relayAddress: RelayAddress,
  noiseKey: Key,
  /** As last registered; a hint only, `hello` is what `webAppHostSupport` decides on. */
  protocolVersion: Schema.Int,
  daemonVersion: Schema.String,
  registeredAt: Timestamp,
  /** When the Host last asked for its browsers; null until it did. */
  lastSeenAt: Schema.NullOr(Timestamp),
}) {}

/** A browser the Account Server tells a bound Host to expect (`GET /v1/hosts/{hostId}/browsers`). */
export class WebAppBrowser extends Schema.Class<WebAppBrowser>("WebAppBrowser")({
  /** What the Host lists with the relay so the browser's frames reach it; proves nothing. */
  relayAddress: RelayAddress,
  noiseKey: Key,
  deviceName: DeviceName,
}) {}

/** A passkey on the bound Account, as the Account Server names it to a bound Host. */
export class WebAppPasskey extends Schema.Class<WebAppPasskey>("WebAppPasskey")({
  /** Present only for the replacement credential enrolled through a bound Host. */
  recovery: Schema.optionalKey(Schema.Literal(true)),
  passkeyId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  /** What the person or their authenticator called it, e.g. "iCloud Keychain". */
  name: DeviceName,
  createdAt: Timestamp,
}) {}

/**
 * What the Account Server answers a bound Host's long-poll with
 * (`GET /v1/hosts/{hostId}/browsers`): the person's live browsers and the Account's passkeys.
 */
export class WebAppHostFeed extends Schema.Class<WebAppHostFeed>("WebAppHostFeed")({
  browsers: Schema.Array(WebAppBrowser),
  passkeys: Schema.Array(WebAppPasskey),
}) {}

// ── The route on a Host (Desktop App ↔ Daemon) ──────────────────────────────

export class WebAppAccessStatus extends Schema.Class<WebAppAccessStatus>("WebAppAccessStatus")({
  /** Whether the user turned Web App access on for this Host. Off by default. */
  state: Schema.Literals(["on", "off"]),
  /** The bound Account; null while off. */
  account: Schema.NullOr(WebAppAccount),
  /** On, and the relay accepted the Daemon's key proof on the current socket. */
  connected: Schema.Boolean,
  /** When the pinned issuer last answered this Host; null while off or before it did. */
  issuerSeenAt: Schema.NullOr(Timestamp),
  /** The Account Server no longer recognises this binding. A Desktop App must enable access again. */
  needsAttention: Schema.optionalKey(Schema.Literal("binding-gone")),
}) {}

export class WebAppAccessError extends Schema.TaggedError<WebAppAccessError>()(
  "WebAppAccessError",
  {
    /**
     * `invalid-account`: an issuer the Host can't use (`message` names it).
     * `issuer-unreachable`: the pinned issuer's keys could not be fetched over TLS.
     * `relay-off`: Web App access needs the Relay route on. `route-off`: the call needs Web App
     * access on. `web-app-browser`: a Web App browser's connection may not make this call.
     * `recovery-refused`: the Account Server refused the recovery code or approval.
     * `failed`: the Host's relay keys can't be read or made.
     */
    reason: Schema.Literals([
      "invalid-account",
      "recovery-refused",
      "issuer-unreachable",
      "relay-off",
      "route-off",
      "web-app-browser",
      "failed",
    ]),
    message: Schema.String,
  }
) {}

/** A Daemon that advertises the contract before it serves a call answers with this (ENG-1703). */
export class WebAppAccessNotImplemented extends Schema.TaggedError<WebAppAccessNotImplemented>()(
  "WebAppAccessNotImplemented",
  { rpc: Schema.String }
) {
  override get message(): string {
    return `${this.rpc} is not implemented on this host yet`;
  }
}

const routeError = Schema.Union([WebAppAccessError, WebAppAccessNotImplemented, Unsupported]);

/** The Daemon sends the signed approval directly to its pinned issuer. User access only. */
export const ApproveWebAppRecovery = Rpc.make("webAppAccess.approveRecovery", {
  payload: { code: Schema.RedactedFromValue(WebAppRecoveryCode) },
  error: routeError,
});

/** The route as it stands. */
export const GetWebAppAccess = Rpc.make("webAppAccess.status", {
  success: WebAppAccessStatus,
  error: routeError,
});

/**
 * Signs this Host's registration for one Account, for the Desktop App to send to that Account
 * Server (`POST /v1/hosts`) with its own session. Changes nothing on the Host.
 */
export const PrepareWebAppAccess = Rpc.make("webAppAccess.prepare", {
  payload: { issuer: Schema.String, personId: PersonId },
  success: SignedWebAppHostRegistration,
  error: routeError,
});

/**
 * Turns the route on: binds the Host to `account`, fetches the pinned issuer's keys and starts
 * long-polling it for the person's browsers and passkeys (`WebAppHostFeed`) with
 * `hostCapability`, which never leaves the Host. It never polls while the route is off. On
 * again with another Account unlinks every Web App browser first.
 */
export const EnableWebAppAccess = Rpc.make("webAppAccess.enable", {
  payload: { account: WebAppAccount, hostCapability: Schema.RedactedFromValue(Schema.String) },
  success: WebAppAccessStatus,
  error: routeError,
});

/**
 * Turns the route off: unlinks every Web App browser and closes its sessions at once, forgets
 * the Account and the capability, and removes the Host from the Account Server's list when it
 * can be reached. Off again is fine.
 */
export const DisableWebAppAccess = Rpc.make("webAppAccess.disable", {
  success: WebAppAccessStatus,
  error: routeError,
});

/**
 * Presents a newer statement on a Web App browser's connection before the last one expires;
 * the Host closes the connection when it lapses. Only that browser's own connection calls it.
 */
export const RefreshWebAppStatement = Rpc.make("webAppAccess.refreshStatement", {
  payload: { statement: Schema.RedactedFromValue(Schema.String) },
  success: Schema.Struct({ expiresAt: Timestamp }),
  error: Schema.Union([WebAppStatementRejected, WebAppAccessNotImplemented, Unsupported]),
});

// ── Announcements: a new browser, a passkey change ──────────────────────────

const AnnouncementId = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(300));

const announced = {
  /** Names the announcement to `webAppAccess.acknowledge`; the same on every Client. */
  id: AnnouncementId,
  /** The bound Account it happened on. */
  account: WebAppAccount,
  /** When the Host admitted the browser or learned of the change. */
  at: Timestamp,
};

/**
 * Something on the bound Account a Desktop App or the Mobile App must show until one of them
 * acknowledges it: what their notification and the device list's "new" mark are made from.
 */
export const WebAppAnnouncement = Schema.TaggedUnion({
  /** A browser this Host admitted for the first time; `device` has `kind: "web-app"`. */
  BrowserAdmitted: { ...announced, device: LinkedDevice },
  /**
   * A passkey the Account gained. When the route is turned on, every passkey the Account
   * already holds is announced once, so one added before binding still shows.
   */
  PasskeyAdded: { ...announced, passkey: WebAppPasskey },
  PasskeyRemoved: { ...announced, passkey: WebAppPasskey },
});

export type WebAppAnnouncement = typeof WebAppAnnouncement.Type;

/**
 * The announcements not yet acknowledged, oldest first: the current list, then again whenever
 * one is added or acknowledged. Browser arrivals survive removal and restarts. Their sealed
 * pushes are paced per Account; the stream still carries every arrival.
 */
export const WatchWebAppAnnouncements = Rpc.make("webAppAccess.watchAnnouncements", {
  success: Schema.Array(WebAppAnnouncement),
  error: Schema.Union([WebAppAccessNotImplemented, Unsupported]),
  stream: true,
});

/**
 * Marks an announcement as seen on every Client; twice is fine. A Web App browser's own
 * connection is refused (`web-app-browser`), so a browser can never hide an arrival.
 */
export const AcknowledgeWebAppAnnouncement = Rpc.make("webAppAccess.acknowledge", {
  payload: { id: AnnouncementId },
  error: Schema.Union([NotFound, ...routeError.members]),
});

/** Merged into `DaemonRpcDefinitions`; the Daemon's handlers are typed stubs until ENG-1703. */
export class WebAppAccessRpcs extends RpcGroup.make(
  GetWebAppAccess,
  PrepareWebAppAccess,
  ApproveWebAppRecovery,
  EnableWebAppAccess,
  DisableWebAppAccess,
  RefreshWebAppStatement,
  WatchWebAppAnnouncements,
  AcknowledgeWebAppAnnouncement
) {}

type WebAppAccessTag = RpcGroup.Rpcs<typeof WebAppAccessRpcs>["_tag"];

/**
 * Each RPC's row in the exhaustive tables (`RPC_GRANTS`, `USER_RPCS`, `DEVICE_RPCS`). `local`
 * keeps the route, like `devices.add`, out of every Linked Device's reach, a browser's included.
 */
export const WEB_APP_ACCESS_RPC_ACCESS = {
  "webAppAccess.status": { grant: "client", user: "any", device: "local" },
  "webAppAccess.approveRecovery": { grant: "client", user: "user", device: "local" },
  "webAppAccess.prepare": { grant: "client", user: "user", device: "local" },
  "webAppAccess.enable": { grant: "client", user: "user", device: "local" },
  "webAppAccess.disable": { grant: "client", user: "user", device: "local" },
  "webAppAccess.refreshStatement": { grant: "client", user: "user", device: "device" },
  "webAppAccess.watchAnnouncements": { grant: "client", user: "any", device: "device" },
  "webAppAccess.acknowledge": { grant: "client", user: "user", device: "device" },
} as const satisfies Record<
  WebAppAccessTag,
  { grant: RpcAccess; user: UserAccessNeed; device: DeviceAccess }
>;

// ── What the Web App checks of each Host ────────────────────────────────────

/** The oldest `protocolVersion` a Host may answer `hello` with for the Web App to use it. */
export const WEB_APP_MIN_PROTOCOL_VERSION = PROTOCOL_VERSION;

/** The newest `protocolVersion` this Web App understands. */
export const WEB_APP_MAX_PROTOCOL_VERSION = PROTOCOL_VERSION;

/**
 * The capabilities a Host must advertise for the Web App to open it at all. A feature beyond
 * these is hidden per Host when its own capability is missing, as in every Client.
 */
export const WEB_APP_REQUIRED_CAPABILITIES: ReadonlyArray<Capability> = [
  "linked-devices",
  "web-app-access",
];

/** Whether the Web App can use a Host, from what its `hello` answered. */
export const WebAppHostSupport = Schema.TaggedUnion({
  Supported: {},
  /** Needs Attention: the Host's Daemon must be upgraded, from a Desktop App. */
  HostTooOld: { protocolVersion: Schema.Int, missing: Schema.Array(Schema.String) },
  /** The Web App is behind this Host: reloading the page gets the current one. */
  WebAppTooOld: { protocolVersion: Schema.Int },
});

export type WebAppHostSupport = typeof WebAppHostSupport.Type;

export const webAppHostSupport = (hello: {
  readonly protocolVersion: number;
  readonly capabilities: ReadonlyArray<string>;
}): WebAppHostSupport => {
  const { protocolVersion } = hello;

  if (protocolVersion > WEB_APP_MAX_PROTOCOL_VERSION)
    return WebAppHostSupport.cases.WebAppTooOld.make({ protocolVersion });

  const missing = WEB_APP_REQUIRED_CAPABILITIES.filter((c) => !hello.capabilities.includes(c));

  return protocolVersion < WEB_APP_MIN_PROTOCOL_VERSION || missing.length > 0
    ? WebAppHostSupport.cases.HostTooOld.make({ protocolVersion, missing })
    : WebAppHostSupport.cases.Supported.make({});
};
