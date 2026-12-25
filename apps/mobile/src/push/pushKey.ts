/** This iPhone's push key as the app uses it: `pushKeys.ts` over the native module and Keychain. */
import * as SecureStore from "expo-secure-store";
import { useEffect, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { PolarisPush } from "../../modules/polaris-push/index.ts";
import { createPushKeys } from "./pushKeys.ts";

const HOLDERS = "polaris.push.key-holders";

/** Relay addresses and a public key, nothing secret: a locked phone can still record a Host. */
const options: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};

export const pushKeys = createPushKeys({
  key: () => PolarisPush.pushKey(),
  rotate: () => PolarisPush.rotatePushKey(),
  load: () => SecureStore.getItemAsync(HOLDERS, options),
  save: (record) => SecureStore.setItemAsync(HOLDERS, record, options),
});

/** The push key to register and seal with; null until it is known, and while it is replaced. */
export const usePushKey = (): string | null =>
  useSyncExternalStore(pushKeys.subscribe, pushKeys.current);

/** Mount once: replaces the key when a Host that holds it is unlinked, again at the next launch. */
export const useKeyRotation = (
  linked: ReadonlyArray<{ readonly hostAddress: string }>,
  loaded: boolean
) => {
  useEffect(() => {
    if (loaded) pushKeys.linked(linked.map((host) => host.hostAddress));
  }, [linked, loaded]);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") pushKeys.retry();
    });

    return () => subscription.remove();
  }, []);
};
