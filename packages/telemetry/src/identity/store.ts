import { generateInstallationIdentity } from "./installation.ts";
import type { InstallationKeyPair } from "./wire.ts";

/** One store per Client install or Daemon. The caller must protect secrets and replace atomically. */
export interface InstallationIdentityStore {
  readonly load: () => Promise<InstallationKeyPair | undefined>;
  readonly save: (identity: InstallationKeyPair) => Promise<void>;
}

const pending = new WeakMap<InstallationIdentityStore, Promise<void>>();

const withStore = <A>(
  store: InstallationIdentityStore,
  operation: () => Promise<A>
): Promise<A> => {
  const result = (pending.get(store) ?? Promise.resolve()).then(operation);

  const settled = result.then(
    () => undefined,
    () => undefined
  );

  pending.set(store, settled);

  void settled.then(() => {
    if (pending.get(store) === settled) pending.delete(store);
  });

  return result;
};

const mintAndSave = async (store: InstallationIdentityStore): Promise<InstallationKeyPair> => {
  const identity = await generateInstallationIdentity();

  await store.save(identity);

  return identity;
};

/** Create and persist an identity if this store does not already have one. */
export const createInstallationIdentity = (
  store: InstallationIdentityStore
): Promise<InstallationKeyPair> =>
  withStore(store, async () => (await store.load()) ?? mintAndSave(store));

/** Read the persisted identity without creating one or doing proof-of-work. */
export const loadInstallationIdentity = (
  store: InstallationIdentityStore
): Promise<InstallationKeyPair | undefined> => withStore(store, () => store.load());

/** Mint new keys and replace the saved identity after proof-of-work succeeds. */
export const resetInstallationIdentity = (
  store: InstallationIdentityStore
): Promise<InstallationKeyPair> => withStore(store, () => mintAndSave(store));
