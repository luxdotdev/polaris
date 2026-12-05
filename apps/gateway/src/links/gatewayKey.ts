/**
 * The gateway key (apps/relay/README.md: Gateways): one Ed25519 key pair, apart from every
 * link's relay identity, whose proof on each link socket lifts the relay's per-address cap.
 * Written with its algorithm, `ed25519:<base64url>`, so ML-DSA can join later (ADR 0126).
 *
 * `bun apps/gateway/src/links/gatewayKey.ts` prints a new pair: the secret for
 * `POLARIS_GATEWAY_RELAY_KEY` and the public key for the relay's `POLARIS_RELAY_GATEWAY_KEYS`.
 */
import {
  fromBase64Url,
  GATEWAY_KEY_ED25519,
  gatewayKeyText,
  toBase64Url,
} from "@polaris/protocol/relay";
import { type RelayIdentity, relayIdentityFromSeed } from "@polaris/protocol/relay/party";
import { Option } from "effect";

/** The key pair a `ed25519:<base64url 32-byte seed>` secret gives; none for anything else. */
export const parseGatewayKey = (text: string): Option.Option<RelayIdentity> => {
  const trimmed = text.trim();

  if (!trimmed.startsWith(GATEWAY_KEY_ED25519)) return Option.none();

  return fromBase64Url(trimmed.slice(GATEWAY_KEY_ED25519.length)).pipe(
    Option.filter((seed) => seed.byteLength === 32),
    Option.map(relayIdentityFromSeed)
  );
};

/** A new gateway key: the secret the gateway holds and the public key the relay lists. */
export const newGatewayKey = () => {
  const seed = crypto.getRandomValues(new Uint8Array(32));

  return {
    secret: `${GATEWAY_KEY_ED25519}${toBase64Url(seed)}`,
    publicKey: gatewayKeyText(relayIdentityFromSeed(seed).publicKey),
  };
};

if (import.meta.main) {
  const { secret, publicKey } = newGatewayKey();
  console.log(`POLARIS_GATEWAY_RELAY_KEY=${secret}`);
  console.log(`POLARIS_RELAY_GATEWAY_KEYS=${publicKey}`);
}
