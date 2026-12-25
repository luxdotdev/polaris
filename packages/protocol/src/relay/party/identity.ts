// oxlint-disable-next-line typescript/triple-slash-reference -- noise-handshake and sodium-universal ship no types; this carries them into every consumer.
/// <reference path="./vendor.d.ts" />
/**
 * A party's relay identity: the Ed25519 key it proves to the relay. Separate from
 * its Noise static key, so the relay never learns the key the end-to-end channel uses.
 */
import {
  crypto_sign_BYTES,
  crypto_sign_detached,
  crypto_sign_keypair,
  crypto_sign_PUBLICKEYBYTES,
  crypto_sign_SECRETKEYBYTES,
  crypto_sign_seed_keypair,
} from "sodium-universal";
import { Option } from "effect";
import {
  asksForBoundProof,
  authMessage,
  boundAuthMessage,
  gatewayKeyText,
  gatewayMessage,
  type GatewayProof,
  liveTicketMessage,
  type PushEnvironment,
  type PushTicket,
  pushTicketMessage,
  relayAddress,
  type RelayAddress,
  relayOrigin,
  type RelayRole,
  toBase64Url,
  UNBOUND_PROOFS,
  type UnboundProofs,
} from "../wire.ts";

export interface RelayIdentity {
  readonly publicKey: Uint8Array;
  /** libsodium's 64-byte Ed25519 secret key (seed then public key). */
  readonly secretKey: Uint8Array;
}

export const generateRelayIdentity = (): RelayIdentity => {
  const publicKey = new Uint8Array(crypto_sign_PUBLICKEYBYTES);
  const secretKey = new Uint8Array(crypto_sign_SECRETKEYBYTES);
  crypto_sign_keypair(publicKey, secretKey);

  return { publicKey, secretKey };
};

/** The relay identity a 32-byte seed always gives: both sides of a link derive the same one. */
export const relayIdentityFromSeed = (seed: Uint8Array): RelayIdentity => {
  const publicKey = new Uint8Array(crypto_sign_PUBLICKEYBYTES);
  const secretKey = new Uint8Array(crypto_sign_SECRETKEYBYTES);
  crypto_sign_seed_keypair(publicKey, secretKey, seed);

  return { publicKey, secretKey };
};

export const signEd25519 = (identity: RelayIdentity, message: Uint8Array): Uint8Array => {
  const signature = new Uint8Array(crypto_sign_BYTES);
  crypto_sign_detached(signature, message, identity.secretKey);

  return signature;
};

/** The unbound proof older relays take, over `authMessage(nonce, role)`. Parties use `proveToRelay`. */
export const proveRelayKey = (
  identity: RelayIdentity,
  nonce: Uint8Array,
  role: RelayRole
): Uint8Array => signEd25519(identity, authMessage(nonce, role));

/** `auth`'s proof fields: `relay` is there when the signature is bound to that origin. */
export interface RelayKeyProof {
  readonly key: string;
  readonly sig: string;
  readonly relay?: string;
}

/**
 * Proves `identity` to the relay dialled at `url`, for its challenge `nonce` (`decodeNonce`).
 * A nonce made by a relay that takes bound proofs is only ever signed bound to `url`'s origin,
 * whoever passed it on, so no other relay can use the answer (ADR 0154). Any other nonce is
 * signed unbound, or under `unbound: "refuse"` not at all: the party then closes the socket.
 */
export const proveToRelay = (
  identity: RelayIdentity,
  nonce: Uint8Array,
  role: RelayRole,
  url: string,
  unbound: UnboundProofs = UNBOUND_PROOFS
): Option.Option<RelayKeyProof> => {
  const key = toBase64Url(identity.publicKey);

  if (!asksForBoundProof(nonce))
    return unbound === "refuse"
      ? Option.none()
      : Option.some({ key, sig: toBase64Url(proveRelayKey(identity, nonce, role)) });
  const relay = relayOrigin(url);

  return Option.some({
    key,
    sig: toBase64Url(signEd25519(identity, boundAuthMessage(nonce, role, relay))),
    relay,
  });
};

/**
 * A gateway's proof for one socket (apps/relay/README.md: Gateways): its gateway key signs the
 * socket's challenge `nonce` and the relay `address` that socket's `auth` proves.
 */
export const proveGatewayKey = (
  gateway: RelayIdentity,
  nonce: Uint8Array,
  address: RelayAddress
): GatewayProof => ({
  key: gatewayKeyText(gateway.publicKey),
  sig: toBase64Url(signEd25519(gateway, gatewayMessage(nonce, address))),
});

export const addressOf = (identity: RelayIdentity): Promise<RelayAddress> =>
  relayAddress(identity.publicKey);

/** A device's consent for the Host at `hostAddress` to wake it at `token` (wire.ts: PushTicket). */
export const signPushTicket = (
  identity: RelayIdentity,
  hostAddress: RelayAddress,
  environment: PushEnvironment,
  token: string
): PushTicket => ({
  key: toBase64Url(identity.publicKey),
  sig: toBase64Url(signEd25519(identity, pushTicketMessage(hostAddress, environment, token))),
});

/** A device's consent for the Host at `hostAddress` to update its Live Activity at `token`. */
export const signLiveTicket = (
  identity: RelayIdentity,
  hostAddress: RelayAddress,
  environment: PushEnvironment,
  token: string
): PushTicket => ({
  key: toBase64Url(identity.publicKey),
  sig: toBase64Url(signEd25519(identity, liveTicketMessage(hostAddress, environment, token))),
});
