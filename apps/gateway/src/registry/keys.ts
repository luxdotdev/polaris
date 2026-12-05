/** A Host link's own keys (README: The link): made here, sealed at rest, opened to dial. */
import { type RelayAddress, toBase64Url } from "@polaris/protocol/relay";
import {
  addressOf,
  type RelayIdentity,
  relayIdentityFromSeed,
  type StaticKeyPair,
  staticKeyPairFromSecret,
} from "@polaris/protocol/relay/party";
import type { KeyVault } from "../keys/vault.ts";

export interface LinkKeys {
  readonly identity: RelayIdentity;
  readonly noise: StaticKeyPair;
}

export interface SealedLink {
  readonly relayAddress: RelayAddress;
  /** The link's Noise static public key, base64url. */
  readonly noiseKey: string;
  readonly secret: string;
}

export interface LinkOwner {
  readonly issuer: string;
  readonly personId: string;
  readonly hostId: string;
}

const SEED_BYTES = 32;

/** What the sealed keys are bound to: one link of one person at one issuer. */
const contextOf = (owner: LinkOwner) =>
  `polaris-gateway-link/1\0${owner.issuer}\0${owner.personId}\0${owner.hostId}`;

const keysOf = (secret: Uint8Array): LinkKeys => ({
  identity: relayIdentityFromSeed(secret.subarray(0, SEED_BYTES)),
  noise: staticKeyPairFromSecret(secret.slice(SEED_BYTES)),
});

/** New keys for a link, sealed for `owner`, with the public halves a Host lists and pins. */
export const newLink = async (vault: KeyVault, owner: LinkOwner): Promise<SealedLink> => {
  const secret = crypto.getRandomValues(new Uint8Array(SEED_BYTES * 2));
  const keys = keysOf(secret);
  const sealed = await vault.seal(secret, contextOf(owner));
  secret.fill(0);

  return {
    relayAddress: await addressOf(keys.identity),
    noiseKey: toBase64Url(keys.noise.publicKey),
    secret: sealed,
  };
};

export const openLink = async (
  vault: KeyVault,
  owner: LinkOwner,
  sealed: string
): Promise<LinkKeys> => keysOf(await vault.open(sealed, contextOf(owner)));
