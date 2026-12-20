/**
 * Ephemeral in-memory credentials fake for W1 development and tests.
 * W2 replaces this with the OIDC/BFF statement provider and IndexedDB WebCrypto device key.
 */
import { deviceKeys, generateDeviceSecrets } from "@polaris/client/relay";
import type { WebRelayCredentials } from "./bridge/credentials.ts";

export interface FakeCredentialsOptions {
  readonly statement?: (hostId: string) => Promise<string | null>;
  readonly deviceLabel?: string;
}

export const createFakeCredentials = (
  options: FakeCredentialsOptions = {}
): WebRelayCredentials => {
  const keys = deviceKeys(generateDeviceSecrets());

  return {
    deviceKeys: () => keys,
    statement: options.statement ?? (async () => null),
    deviceLabel: options.deviceLabel ?? "Polaris Web (dev)",
  };
};
