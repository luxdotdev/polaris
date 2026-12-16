/**
 * A stand-in Account Server for development until W2 lands: sign-in state lives in this tab's
 * sessionStorage and "leaving" reloads the page, as the real redirect does.
 */
import { createHostSource } from "../bridge/index.ts";
import { createFakeCredentials } from "../fakeCredentials.ts";
import type { WebAuth } from "./auth.ts";

const KEY = "polaris-web-fake-auth";

const ACCOUNT = { handle: "rvale", hostCount: 0 };

export const createFakeAuth = (storage: Storage = sessionStorage): WebAuth => {
  const leave = (value: string) => {
    storage.setItem(KEY, value);
    setTimeout(() => location.reload(), 400);
  };

  return {
    open: async () => {
      const held = storage.getItem(KEY);

      if (held === "passkey")
        return {
          account: ACCOUNT,
          credentials: createFakeCredentials(),
          hosts: createHostSource(),
        };

      return held === "github" ? { needs: "passkey", account: ACCOUNT } : { needs: "sign-in" };
    },
    signIn: (method) => leave(method),
    stepUp: () => leave("passkey"),
    signOut: async () => {
      storage.removeItem(KEY);
    },
    server: { label: "Polaris Cloud", settingsUrl: "https://auth.polaris.lux.dev/account" },
  };
};
