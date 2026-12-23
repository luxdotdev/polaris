/**
 * The device's relay identity and Noise secret, and the Hosts it linked, in the Keychain:
 * this device only, readable once unlocked, never in a backup. Ed25519 and X25519 keys
 * can't live in the Secure Enclave (it holds P-256 only), so the Keychain is as far as they go.
 */
import * as SecureStore from "expo-secure-store";
import { secureStoreKeychain } from "../accounts/keychain.ts";
import type { Keychain } from "../accounts/store.ts";
import { createLinkStore } from "./linkStore.ts";

/** Host ids only, nothing secret: a phone locked mid-unlink can still write its mark. */
const markOptions: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};

const markKeychain: Keychain = {
  get: (key) => SecureStore.getItemAsync(key, markOptions),
  set: (key, value) => SecureStore.setItemAsync(key, value, markOptions),
  delete: (key) => SecureStore.deleteItemAsync(key, markOptions),
};

export const {
  loadLink,
  secretsForLinking,
  loadHosts,
  ensureSecrets,
  saveLink,
  keepHosts,
  markRevoked,
  forgetLink,
} = createLinkStore(secureStoreKeychain, markKeychain);
