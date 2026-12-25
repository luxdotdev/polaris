/**
 * The Polaris Relay's wire format (ADR 0080; apps/relay/README.md is the contract).
 *
 * Control messages travel as WebSocket text messages of JSON, data as binary
 * messages: `version:u8 op:u8 peerLength:u8 peer:ascii payload`. The relay
 * reads only the header; the payload is an end-to-end record it cannot open.
 */
import { Option, Schema } from "effect";
import { Base64Url } from "effect/encoding";

export const RELAY_WIRE_VERSION = 1;

/** The WebSocket path a party dials: `wss://<relay>/v1`. */
export const RELAY_PATH = "/v1";

export const RelayOp = {
  /** Client → relay: deliver to `peer`. Relay → client: from `peer`. */
  Forward: 1,
} as const;

/** The largest end-to-end record a data frame may carry (one Noise message plus its header). */
export const MAX_RECORD_BYTES = 65_535 + 9;

export const MAX_ADDRESS_LENGTH = 64;

/** The largest WebSocket message the relay accepts: a data frame's header plus a full record. */
export const MAX_RELAY_MESSAGE_BYTES = 3 + MAX_ADDRESS_LENGTH + MAX_RECORD_BYTES;

export const NONCE_BYTES = 32;

/** Why the relay closed a connection; sent as the WebSocket close code. */
export const RelayClose = {
  /** A malformed or out-of-order message. */
  BadMessage: 4400,
  /** The key proof failed. */
  AuthFailed: 4401,
  /** No proof arrived within the auth timeout. */
  AuthTimeout: 4408,
  /** A newer connection proved the same key. */
  Replaced: 4409,
  /** The connection exceeded its message or byte rate. */
  RateLimited: 4429,
  /** The relay is at its connection limit. */
  Full: 4503,
} as const;

export const RelayRole = Schema.Literals(["host", "device"]);

export type RelayRole = typeof RelayRole.Type;

/** Characters in a relay address: 16 bytes as base64url without padding. */
export const RELAY_ADDRESS_LENGTH = 22;

/** What a relay address matches; `RelayAddress` is this check and a brand. */
export const RELAY_ADDRESS_PATTERN = /^[A-Za-z0-9_-]{22}$/;

/** A party's relay address: base64url of the first 16 bytes of SHA-256 over its Ed25519 public key. */
export const RelayAddress = Schema.String.check(Schema.isPattern(RELAY_ADDRESS_PATTERN)).pipe(
  Schema.brand("RelayAddress")
);

export type RelayAddress = typeof RelayAddress.Type;

export const RelayLimits = Schema.Struct({
  maxMessageBytes: Schema.Int,
  maxPeers: Schema.Int,
  messagesPerSecond: Schema.Int,
  bytesPerSecond: Schema.Int,
  authTimeoutMs: Schema.Int,
  idleTimeoutSeconds: Schema.Int,
});

export type RelayLimits = typeof RelayLimits.Type;

export const Challenge = Schema.Struct({
  t: Schema.Literal("challenge"),
  v: Schema.Literal(RELAY_WIRE_VERSION),
  nonce: Schema.String,
  limits: RelayLimits,
  /** The relay forwards `wake` to the push service; absent from relays without push. */
  push: Schema.optionalKey(Schema.Boolean),
});

/** A gateway's proof on one of its sockets (apps/relay/README.md: Gateways). */
export const GatewayProof = Schema.Struct({
  /** The gateway's public key with its algorithm: `ed25519:<base64url>` (see `gatewayKeyText`). */
  key: Schema.String,
  /** Ed25519 over `gatewayMessage(nonce, address)`, base64url. */
  sig: Schema.String,
});

export type GatewayProof = typeof GatewayProof.Type;

export const Auth = Schema.Struct({
  t: Schema.Literal("auth"),
  role: RelayRole,
  /** The party's Ed25519 public key, base64url. */
  key: Schema.String,
  /** Ed25519 over `boundAuthMessage(nonce, role, relay)`, or `authMessage` without `relay`; base64url. */
  sig: Schema.String,
  /** The origin of the relay this proof is for, as the party dialled it (`relayOrigin`). */
  relay: Schema.optionalKey(Schema.String),
  /** A host's linked devices; a device sends none. */
  peers: Schema.optionalKey(Schema.Array(RelayAddress)),
  /** A gateway's proof, which lifts the per-address socket cap for this socket. */
  gateway: Schema.optionalKey(GatewayProof),
});

export const Ready = Schema.Struct({ t: Schema.Literal("ready"), address: RelayAddress });

/** A host replaces its linked devices. */
export const Peers = Schema.Struct({
  t: Schema.Literal("peers"),
  peers: Schema.Array(RelayAddress),
});

export const Presence = Schema.Struct({
  t: Schema.Literal("presence"),
  peer: RelayAddress,
  online: Schema.Boolean,
});

/** A forward was dropped: the peer is offline or not linked to the sender. */
export const Unreachable = Schema.Struct({ t: Schema.Literal("unreachable"), peer: RelayAddress });

/** Which APNs endpoint a device token belongs to: development builds use the sandbox. */
export const PushEnvironment = Schema.Literals(["sandbox", "production"]);

export type PushEnvironment = typeof PushEnvironment.Type;

/** An APNs device token as lowercase hex. */
export const ApnsToken = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64,200}$/));

/** The largest sealed push payload, base64url: APNs allows 4 KiB for the whole notification. */
export const MAX_WAKE_PAYLOAD_CHARS = 3000;

/**
 * The device's consent to be woken by one host: its Ed25519 relay key and a signature over
 * `pushTicketMessage(hostAddress, environment, token)`. The relay checks both against `peer`.
 */
export const PushTicket = Schema.Struct({ key: Schema.String, sig: Schema.String });

export type PushTicket = typeof PushTicket.Type;

const TICKET_CONTEXT = "polaris-push-ticket/1\0";

/** The bytes a device signs to let `hostAddress` wake it at `token` in `environment`. */
export const pushTicketMessage = (
  hostAddress: string,
  environment: PushEnvironment,
  token: string
): Uint8Array =>
  new TextEncoder().encode(`${TICKET_CONTEXT}${hostAddress}\0${environment}\0${token}`);

/** Whether `ticket` is `peer`'s consent for `hostAddress` to wake it at this token. */
export const verifyPushTicket = async (
  ticket: PushTicket,
  peer: RelayAddress,
  hostAddress: RelayAddress,
  environment: PushEnvironment,
  token: string
): Promise<boolean> => {
  const key = fromBase64Url(ticket.key);
  const sig = fromBase64Url(ticket.sig);

  if (Option.isNone(key) || Option.isNone(sig) || key.value.byteLength !== 32) return false;

  if ((await relayAddress(key.value)) !== peer) return false;

  return verifyEd25519(key.value, pushTicketMessage(hostAddress, environment, token), sig.value);
};

export const WakeId = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,32}$/));

/**
 * A host asks the relay to wake one of its linked devices, online or not. `payload` is
 * sealed to the device (`relay/push.ts`); the relay and the push service see only the token.
 */
export const Wake = Schema.Struct({
  t: Schema.Literal("wake"),
  id: WakeId,
  peer: RelayAddress,
  token: ApnsToken,
  environment: PushEnvironment,
  ticket: PushTicket,
  payload: Schema.String.check(
    Schema.isPattern(/^[A-Za-z0-9_-]+$/),
    Schema.isMaxLength(MAX_WAKE_PAYLOAD_CHARS)
  ),
});

export type Wake = typeof Wake.Type;

/**
 * What became of a wake. `unlinked`: no valid ticket from `peer` for this host. `unregistered`: APNs no longer knows the token, so drop it.
 * `refused`: the push service refused it
 * (a production token on a preview deployment, a bad request). `unavailable`: try later.
 */
export const WakeOutcome = Schema.Literals([
  "sent",
  "unlinked",
  "rate-limited",
  "unregistered",
  "refused",
  "unavailable",
]);

export type WakeOutcome = typeof WakeOutcome.Type;

export const Woken = Schema.Struct({
  t: Schema.Literal("woken"),
  id: WakeId,
  outcome: WakeOutcome,
});

/** A sealed Live Activity slice's longest base64url form, so six Hosts and `aps` fit APNs' 4 KB. */
export const MAX_LIVE_SLICE_CHARS = 560;

const LIVE_TICKET_CONTEXT = "polaris-live-ticket/1\0";

/** The bytes a device signs to let `hostAddress` update its Live Activity at `token`. */
export const liveTicketMessage = (
  hostAddress: string,
  environment: PushEnvironment,
  token: string
): Uint8Array =>
  new TextEncoder().encode(`${LIVE_TICKET_CONTEXT}${hostAddress}\0${environment}\0${token}`);

/** Whether `ticket` is `peer`'s consent for `hostAddress` to update the activity at `token`. */
export const verifyLiveTicket = async (
  ticket: PushTicket,
  peer: RelayAddress,
  hostAddress: RelayAddress,
  environment: PushEnvironment,
  token: string
): Promise<boolean> => {
  const key = fromBase64Url(ticket.key);
  const sig = fromBase64Url(ticket.sig);

  if (Option.isNone(key) || Option.isNone(sig) || key.value.byteLength !== 32) return false;

  if ((await relayAddress(key.value)) !== peer) return false;

  return verifyEd25519(key.value, liveTicketMessage(hostAddress, environment, token), sig.value);
};

/**
 * A host's latest slice of a device's Live Activity (ADR 0088), or `slice: null` to leave it.
 * `active` (work or Needs You) and `alert` (a new Needs You) are all the relay reads of it.
 */
export const Live = Schema.Struct({
  t: Schema.Literal("live"),
  peer: RelayAddress,
  /** The activity's APNs update token. */
  token: ApnsToken,
  environment: PushEnvironment,
  ticket: PushTicket,
  slice: Schema.NullOr(
    Schema.String.check(
      Schema.isPattern(/^[A-Za-z0-9_-]+$/),
      Schema.isMaxLength(MAX_LIVE_SLICE_CHARS)
    )
  ),
  active: Schema.Boolean,
  alert: Schema.Boolean,
});

export type Live = typeof Live.Type;

/**
 * Sent to each host with a slice on `token` when its activity is gone: `unregistered` (APNs
 * no longer knows it) or `unlinked` (the ticket no longer verifies). The host drops it.
 */
export const LiveGone = Schema.Struct({
  t: Schema.Literal("live-gone"),
  token: ApnsToken,
  outcome: Schema.Literals(["unregistered", "unlinked"]),
});

export const ClientControl = Schema.Union([Auth, Peers, Wake, Live]);

export type ClientControl = typeof ClientControl.Type;

export const RelayControl = Schema.Union([
  Challenge,
  Ready,
  Presence,
  Unreachable,
  Woken,
  LiveGone,
]);

export type RelayControl = typeof RelayControl.Type;

export const decodeClientControl = Schema.decodeUnknownOption(Schema.fromJsonString(ClientControl));

export const decodeRelayControl = Schema.decodeUnknownOption(Schema.fromJsonString(RelayControl));

export const encodeControl = (message: ClientControl | RelayControl): string =>
  JSON.stringify(message);

const encoder = new TextEncoder();

const decoder = new TextDecoder();

const AUTH_CONTEXT = encoder.encode("polaris-relay/1 auth\0");

const roleByte = (role: RelayRole): number => (role === "host" ? 1 : 2);

/**
 * The bytes a party signs for a relay that doesn't take bound proofs: a fixed context, the
 * relay's nonce and the role. Good at any such relay, so `proveToRelay` decides when to use it.
 */
export const authMessage = (nonce: Uint8Array, role: RelayRole): Uint8Array =>
  Uint8Array.from([...AUTH_CONTEXT, ...nonce, roleByte(role)]);

const BOUND_AUTH_CONTEXT = encoder.encode("polaris-relay/1 bound-auth\0");

/** The bytes a party signs for one relay only: `authMessage`'s, then the relay's origin. */
export const boundAuthMessage = (nonce: Uint8Array, role: RelayRole, origin: string): Uint8Array =>
  Uint8Array.from([...BOUND_AUTH_CONTEXT, ...nonce, roleByte(role), ...encoder.encode(origin)]);

/**
 * How the nonce of a relay that takes bound proofs starts. The offer is in the nonce so that a
 * relay passing it on can't remove it without spoiling the nonce (ADR 0154).
 */
export const BOUND_NONCE_PREFIX: Uint8Array = encoder.encode("PLRBIND1");

/** Whether the relay that made `nonce` takes bound proofs. */
export const asksForBoundProof = (nonce: Uint8Array): boolean =>
  BOUND_NONCE_PREFIX.every((byte, i) => nonce[i] === byte);

/** What a party does with a nonce that doesn't ask for a bound proof. */
export type UnboundProofs = "sign" | "refuse";

/**
 * What every party does unless told otherwise. `sign` while relays older than bound proofs are
 * in use: they take nothing else. ADR 0154 says what must hold before this is `refuse`.
 */
export const UNBOUND_PROOFS: UnboundProofs = "sign";

/** A challenge's nonce, or none when it isn't exactly `NONCE_BYTES`: a party signs nothing else. */
export const decodeNonce = (text: string): Option.Option<Uint8Array> =>
  Option.filter(fromBase64Url(text), (nonce) => nonce.byteLength === NONCE_BYTES);

/** The origin a party dialled, e.g. `wss://relay.example.com`: lowercase, no default port, no path. */
export const relayOrigin = (url: string): string => {
  const { protocol, host } = new URL(url);

  return `${protocol}//${host}`;
};

/** The algorithm prefix on a gateway key; another algorithm (ML-DSA, say) gets its own. */
export const GATEWAY_KEY_ED25519 = "ed25519:";

/** How a gateway's Ed25519 public key is written, in the relay's list and in a proof. */
export const gatewayKeyText = (publicKey: Uint8Array): string =>
  `${GATEWAY_KEY_ED25519}${Base64Url.encode(publicKey)}`;

const GATEWAY_CONTEXT = encoder.encode("polaris-relay/1 gateway\0");

/** The bytes a gateway signs on one socket: a fixed context, its nonce and the party's address. */
export const gatewayMessage = (nonce: Uint8Array, address: RelayAddress): Uint8Array => {
  const addressBytes = encoder.encode(address);

  const out = new Uint8Array(
    GATEWAY_CONTEXT.byteLength + nonce.byteLength + addressBytes.byteLength
  );

  out.set(GATEWAY_CONTEXT);
  out.set(nonce, GATEWAY_CONTEXT.byteLength);
  out.set(addressBytes, GATEWAY_CONTEXT.byteLength + nonce.byteLength);

  return out;
};

const decodeAddress = Schema.decodeSync(RelayAddress);

/** WebCrypto takes only ArrayBuffer-backed views; this copies into one. */
const owned = (bytes: Uint8Array): Uint8Array<ArrayBuffer> => new Uint8Array(bytes);

export const relayAddress = async (publicKey: Uint8Array): Promise<RelayAddress> => {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", owned(publicKey)));

  return decodeAddress(Base64Url.encode(digest.subarray(0, 16)));
};

export const fromBase64Url = (text: string): Option.Option<Uint8Array> =>
  Option.getSuccess(Base64Url.decode(text));

export const toBase64Url = (bytes: Uint8Array): string => Base64Url.encode(bytes);

const hex = (text: string): Uint8Array =>
  Uint8Array.from(text.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));

/**
 * Every encoding of a small-order Edwards point, sign bit masked (libsodium's blocklist):
 * 0, 1, the two order-8 y values, p-1, and the non-canonical p and p+1.
 */
const SMALL_ORDER_ENCODINGS: ReadonlyArray<Uint8Array> = [
  "0000000000000000000000000000000000000000000000000000000000000000",
  "0100000000000000000000000000000000000000000000000000000000000000",
  "26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05",
  "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a",
  "ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
  "edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
  "eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
].map(hex);

/** Whether a 32-byte point encoding decodes to a point of order at most 8. */
const isSmallOrderPoint = (encoded: Uint8Array): boolean =>
  encoded.byteLength === 32 &&
  SMALL_ORDER_ENCODINGS.some((blocked) =>
    blocked.every((byte, i) => byte === ((encoded[i] ?? 0) & (i === 31 ? 0x7f : 0xff)))
  );

/**
 * Whether `signature` is `publicKey`'s Ed25519 signature over `message` (WebCrypto), as strictly
 * as the relay's `verify_strict`: a small-order key or R is refused (ENG-1465).
 */
export const verifyEd25519 = async (
  publicKey: Uint8Array,
  message: Uint8Array,
  signature: Uint8Array
): Promise<boolean> => {
  if (publicKey.byteLength !== 32 || signature.byteLength !== 64) return false;

  if (isSmallOrderPoint(publicKey) || isSmallOrderPoint(signature.subarray(0, 32))) return false;

  try {
    const key = await crypto.subtle.importKey("raw", owned(publicKey), { name: "Ed25519" }, false, [
      "verify",
    ]);

    return await crypto.subtle.verify("Ed25519", key, owned(signature), owned(message));
  } catch {
    return false;
  }
};

export interface DataFrame {
  readonly op: number;
  readonly peer: string;
  readonly payload: Uint8Array;
}

export const encodeDataFrame = (op: number, peer: string, payload: Uint8Array): Uint8Array => {
  const address = encoder.encode(peer);
  const out = new Uint8Array(3 + address.byteLength + payload.byteLength);
  out[0] = RELAY_WIRE_VERSION;
  out[1] = op;
  out[2] = address.byteLength;
  out.set(address, 3);
  out.set(payload, 3 + address.byteLength);

  return out;
};

/** The frame, or none when the header is malformed or names another version. The payload is a view. */
export const decodeDataFrame = (bytes: Uint8Array): Option.Option<DataFrame> => {
  if (bytes.byteLength < 3 || bytes[0] !== RELAY_WIRE_VERSION) return Option.none();
  const length = bytes[2] ?? 0;

  if (length === 0 || length > MAX_ADDRESS_LENGTH || bytes.byteLength < 3 + length)
    return Option.none();

  return Option.some({
    op: bytes[1] ?? 0,
    peer: decoder.decode(bytes.subarray(3, 3 + length)),
    payload: bytes.subarray(3 + length),
  });
};

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** Parse the relay address once, before passing its canonical href to another URL parser. */
export const parseRelayUrl = (url: string): URL | null => {
  if (/[\s\p{Cc}\\]/u.test(url) || !/^wss?:\/\/[^/?#@]+(?:[/?#]|$)/i.test(url)) return null;

  if (!URL.canParse(url)) return null;
  const parsed = new URL(url);

  if (parsed.username !== "" || parsed.password !== "") return null;

  return parsed.protocol === "wss:" || (parsed.protocol === "ws:" && LOOPBACK.has(parsed.hostname))
    ? parsed
    : null;
};

/** A relay must use TLS (RX1-10), except for ws:// on loopback for development and tests. */
export const secureRelayUrl = (url: string): boolean => parseRelayUrl(url) !== null;
