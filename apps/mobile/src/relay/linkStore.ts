/**
 * What this iPhone keeps of its links: its relay identity and Noise secret, the Hosts it linked,
 * and marks for the Hosts that revoked it but may still be stored (ENG-1630). `store.ts` binds it
 * to the Keychain.
 */
import { type DeviceSecrets, generateDeviceSecrets, type LinkedHost } from "@polaris/client/relay";
import { SharedHost } from "@polaris/protocol";
import { fromBase64Url, toBase64Url } from "@polaris/protocol/relay";
import { Option, Schema } from "effect";
import type { Keychain } from "../accounts/store.ts";

const IDENTITY = "polaris.relay.identity-seed";

const NOISE = "polaris.relay.noise-secret";

const HOSTS = "polaris.relay.hosts";

const REVOKED = "polaris.relay.revoked";

const decodeHosts = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(SharedHost)));

const decodeIds = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(Schema.String)));

/** What a launch finds: the secrets, the Hosts linked, and which of them revoked this device. */
export interface StoredLink {
  readonly secrets: DeviceSecrets | null;
  readonly hosts: ReadonlyArray<LinkedHost>;
  readonly revoked: ReadonlySet<string>;
}

/** `secrets` holds what only an unlocked phone may read; `marks` can be written while it's locked. */
export const createLinkStore = (secrets: Keychain, marks: Keychain) => {
  const readKey = async (name: string): Promise<Uint8Array | null> => {
    const text = await secrets.get(name);

    return text === null ? null : Option.getOrNull(fromBase64Url(text));
  };

  const saveSecrets = async (held: DeviceSecrets) => {
    await secrets.set(IDENTITY, toBase64Url(held.identitySeed));
    await secrets.set(NOISE, toBase64Url(held.noiseSecret));
  };

  /** The secrets this device proves itself with, or null before its first link. */
  const loadSecrets = async (): Promise<DeviceSecrets | null> => {
    const [identitySeed, noiseSecret] = await Promise.all([readKey(IDENTITY), readKey(NOISE)]);

    return identitySeed?.byteLength === 32 && noiseSecret?.byteLength === 32
      ? { identitySeed, noiseSecret }
      : null;
  };

  /** The stored secrets, or new ones (not saved until a link succeeds). */
  const secretsForLinking = async (): Promise<DeviceSecrets> =>
    (await loadSecrets()) ?? generateDeviceSecrets();

  const loadHosts = async (): Promise<ReadonlyArray<LinkedHost>> => {
    const text = await secrets.get(HOSTS);

    return text === null ? [] : Option.getOrElse(decodeHosts(text), () => []);
  };

  /** The stored secrets, or new ones saved now: a Teammate's device before any link (ADR 0112). */
  const ensureSecrets = async (): Promise<DeviceSecrets> => {
    const held = await loadSecrets();

    if (held !== null) return held;
    const fresh = generateDeviceSecrets();

    await saveSecrets(fresh);

    return fresh;
  };

  /** Keeps the secrets and adds `hosts` to the linked ones (a Host linked again is replaced). */
  const saveLink = async (
    held: DeviceSecrets,
    hosts: ReadonlyArray<LinkedHost>
  ): Promise<ReadonlyArray<LinkedHost>> => {
    const added = new Set(hosts.map((host) => host.hostId));
    const all = [...(await loadHosts()).filter((host) => !added.has(host.hostId)), ...hosts];

    await saveSecrets(held);
    await secrets.set(HOSTS, JSON.stringify(all));

    return all;
  };

  /** Keeps only `hosts` linked: those that haven't revoked this device yet (RX1-3). */
  const keepHosts = (hosts: ReadonlyArray<LinkedHost>): Promise<void> =>
    secrets.set(HOSTS, JSON.stringify(hosts));

  /** Marks the Hosts that revoked this device while the Keychain may still hold them. */
  const markRevoked = (hostIds: ReadonlyArray<string>): Promise<void> =>
    hostIds.length === 0 ? marks.delete(REVOKED) : marks.set(REVOKED, JSON.stringify(hostIds));

  /**
   * Forgets the keys and every linked Host, so the next link starts as a new device. The Hosts go
   * only after both keys: Hosts without keys say it was cut short, and `loadLink` finishes it.
   */
  const forgetLink = async (): Promise<void> => {
    const deleted = await Promise.allSettled([IDENTITY, NOISE].map((key) => secrets.delete(key)));

    for (const outcome of deleted) if (outcome.status === "rejected") throw outcome.reason;
    await secrets.delete(HOSTS);
  };

  const loadLink = async (): Promise<StoredLink> => {
    const held = await loadSecrets();

    if (held === null) {
      // Refused again: the next launch finds the same and tries once more.
      if ((await secrets.get(HOSTS)) !== null) await forgetLink().catch(() => undefined);

      return { secrets: null, hosts: [], revoked: new Set() };
    }

    const [hosts, marked] = await Promise.all([loadHosts(), marks.get(REVOKED)]);
    const revoked = marked === null ? [] : Option.getOrElse(decodeIds(marked), () => []);

    return { secrets: held, hosts, revoked: new Set(revoked) };
  };

  return {
    loadLink,
    secretsForLinking,
    loadHosts,
    ensureSecrets,
    saveLink,
    keepHosts,
    markRevoked,
    forgetLink,
  };
};
