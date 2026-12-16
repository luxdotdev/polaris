/**
 * Injected credentials and Host directory contracts for the Web App's Relay bridge (ENG-1705).
 * W2 supplies the real OIDC/BFF statement provider and WebCrypto device key; tests inject a fake.
 */
import type { ByteTransport, TransportError } from "@polaris/protocol";
import type { RelayAddress } from "@polaris/protocol/relay";
import type { RelayIdentity, StaticDh } from "@polaris/protocol/relay/party";
import type { DeviceKeys } from "@polaris/client/relay";
import type { SessionSocket } from "../../../../packages/client/src/relay/session.ts";
import type { Effect, Scope } from "effect";

/** One bound Host the Web App reaches through a Polaris Relay. */
export interface WebHostDescriptor {
  readonly hostId: string;
  /** Stable key in the renderer store (typically `hostId`). */
  readonly key: string;
  readonly label: string;
  readonly colour?: string | null;
  readonly relayUrl: string;
  readonly hostAddress: RelayAddress;
  /** The Host's Noise static public key, base64url. */
  readonly hostNoiseKey: string;
  /** Last registered hint, used only when the Host does not answer. */
  readonly protocolVersion?: number;
  /** The Account Server's last registered Daemon version; `hello` supersedes it. */
  readonly daemonVersion?: string | null;
  /** When the Host last reached the Account Server (ms); a hint while it hasn't answered here. */
  readonly lastSeenAt?: number | null;
}

/**
 * Injected identity and per-Host Account statement source (ADR 0148, ADR 0149).
 * Supplied by W2's auth layer in production, or by a test fake.
 */
export type WebDeviceKeys = Omit<DeviceKeys, "noise"> & {
  readonly noise: DeviceKeys["noise"] | StaticDh;
};

export interface WebRelayCredentials {
  /** This browser's Relay identity and Noise static keypair. */
  readonly deviceKeys: () => Promise<WebDeviceKeys>;
  /**
   * Fresh passkey-backed Account statement for the Noise init and periodic `webAppAccess.refreshStatement`.
   * Return null when connecting to a Host that already linked this device directly.
   */
  readonly statement?: (hostId: string) => Promise<string | null>;
  /** Human label shown in the Host's Linked Devices list (e.g. "Chrome on macOS"). */
  readonly deviceLabel?: string;
  /** Override the WebSocket transport factory per relay URL (tests inject a fake relay socket). */
  readonly createSocket?: (url: string, identity: RelayIdentity) => SessionSocket;
  /** Optional custom ByteTransport factory for a Host (overrides default Noise session transport). */
  readonly openTransport?: (
    host: WebHostDescriptor
  ) => Effect.Effect<ByteTransport, TransportError, Scope.Scope>;
}

/** Live list of Hosts bound to the signed-in Account. */
export interface WebHostSource {
  readonly hosts: () => ReadonlyArray<WebHostDescriptor>;
  readonly subscribe: (listener: (hosts: ReadonlyArray<WebHostDescriptor>) => void) => () => void;
}

export interface MutableHostSource extends WebHostSource {
  readonly setHosts: (next: ReadonlyArray<WebHostDescriptor>) => void;
}

/** Simple in-memory Host source for tests and initial bootstrap before W2 binds Account Hosts. */
export const createHostSource = (
  initial: ReadonlyArray<WebHostDescriptor> = []
): MutableHostSource => {
  let current = initial;
  const listeners = new Set<(hosts: ReadonlyArray<WebHostDescriptor>) => void>();

  return {
    hosts: () => current,
    subscribe: (listener) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    setHosts: (next) => {
      current = next;

      for (const listener of listeners) listener(current);
    },
  };
};
