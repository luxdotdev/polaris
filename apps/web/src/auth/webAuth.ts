import { WebAppHostListing } from "@polaris/protocol";
import { toBase64Url } from "@polaris/protocol/relay";
import { Option, Schema } from "effect";
import { AppearancePatch } from "../../../desktop/src/shared/contract.ts";
import {
  createHostSource,
  type WebHostDescriptor,
  type WebRelayCredentials,
} from "../bridge/credentials.ts";
import type { WebAuth, OnExpired } from "../ui/auth.ts";
import {
  checkResource,
  checkSignIn,
  confirmedLogout,
  observeSession,
  requireKnown,
  type ConfirmedLoss,
  type RequestAuth,
  type SignIn,
} from "./signIn.ts";
import { reserveRelayTab, type RequestTabLock } from "./relayTab.ts";
import { BrowserUnsupported, deviceKeys, deviceStore } from "./device.ts";

const decodeHosts = Schema.decodeUnknownSync(
  Schema.Struct({
    account: Schema.NonEmptyString,
    handle: Schema.NonEmptyString,
    hosts: Schema.Array(WebAppHostListing),
  })
);

const decodeProof = Schema.decodeUnknownSync(
  Schema.Struct({ jwt: Schema.NonEmptyString, expiresAt: Schema.String })
);

const seenAt = (at: string | null) => {
  const ms = at === null ? NaN : Date.parse(at);

  return Number.isNaN(ms) ? null : ms;
};

const descriptor = (host: WebAppHostListing): WebHostDescriptor => ({
  key: host.hostId,
  hostId: host.hostId,
  label: host.name,
  hostAddress: host.relayAddress,
  relayUrl: host.relayUrl,
  hostNoiseKey: host.noiseKey,
  protocolVersion: host.protocolVersion,
  daemonVersion: host.daemonVersion,
  lastSeenAt: seenAt(host.lastSeenAt),
});

const issuer = import.meta.env?.VITE_ACCOUNT_SERVER_ORIGIN ?? "https://auth.polaris.lux.dev";

const channelName = "polaris-web-session";

const signIn = () => window.location.assign("/api/auth/login");

interface Browser {
  readonly storage: Record<
    "localStorage" | "sessionStorage",
    Pick<Storage, "length" | "key" | "removeItem" | "getItem" | "setItem">
  >;
  readonly devices: ReturnType<typeof deviceStore>;
  readonly request: RequestAuth;
  readonly requestTabLock: RequestTabLock;
  readonly exclusive: <A>(run: () => Promise<A>) => Promise<A>;
  /** A callback's promise settles once its check has been applied. */
  readonly listen: (
    change: (generation?: string) => void | Promise<void>,
    refresh: () => void | Promise<void>
  ) => () => void;
  readonly broadcast: (generation?: string) => void;
}

const browser = (): Browser => {
  if (!globalThis.indexedDB || !navigator.locks || !crypto.subtle || !globalThis.BroadcastChannel)
    throw new BrowserUnsupported();

  return {
    storage: window,
    devices: deviceStore(indexedDB),
    request: (path, body = {}, generation) =>
      fetch(`/api/auth/${path}`, {
        method: "POST",
        credentials: "same-origin",
        mode: "same-origin",
        cache: "no-store",
        redirect: "error",
        headers: {
          "content-type": "application/json",
          ...(generation && { "x-polaris-session": generation }),
        },
        body: JSON.stringify(body),
      }),
    requestTabLock: (name, options, hold) => navigator.locks.request(name, options, hold),
    // Every refresh consumes the old cookie. Serialize across Hosts AND tabs, through Set-Cookie.
    exclusive: (run) => navigator.locks.request(channelName, run),
    listen: (change, refresh) => {
      const channel = new BroadcastChannel(channelName);
      channel.onmessage = (event: MessageEvent<unknown>) =>
        change(Schema.is(Schema.String)(event.data) ? event.data : undefined);
      window.addEventListener("pageshow", refresh);

      window.addEventListener("focus", refresh);
      window.addEventListener("online", refresh);
      window.addEventListener("storage", changed);

      function changed(event: StorageEvent) {
        if (event.key === logoutKey) void refresh();
      }

      return () => {
        channel.close();
        window.removeEventListener("pageshow", refresh);
        window.removeEventListener("focus", refresh);
        window.removeEventListener("online", refresh);
        window.removeEventListener("storage", changed);
      };
    },
    broadcast: (generation) => {
      const channel = new BroadcastChannel(channelName);
      channel.postMessage(generation ?? null);
      channel.close();
    },
  };
};

const logoutKey = "polaris.web.pendingLogout.v1";

const pending = (env: Browser) => env.storage.localStorage.getItem(logoutKey) !== null;

const ownerKey = "polaris.web.owner.v1";

const settingsKey = "polaris.web.settings.v1";

const readAppearance = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ appearance: AppearancePatch }))
);

// Snapshot the keys first: deleting an item can reorder Storage. Never drop another tab's logout.
const clearStore = (store: Browser["storage"]["localStorage"]) => {
  const keys = Array.from({ length: store.length }, (_, index) => store.key(index));

  for (const key of keys) {
    if (key !== null && key !== logoutKey) store.removeItem(key);
  }
};

// This origin is dedicated to the Web App (ADR 0149). A tab's session storage can outlive a change
// of owner in shared local storage, so each store needs its own marker.
const clearRendererState = (
  env: Browser,
  confirmed: ConfirmedLoss | { kind: "signed-in"; account: string }
) => {
  const account = confirmed.kind === "signed-in" ? confirmed.account : undefined;

  for (const name of ["localStorage", "sessionStorage"] as const) {
    try {
      const store = env.storage[name];

      if (account && store.getItem(ownerKey) === account) continue;

      const appearance =
        name === "localStorage" ? readAppearance(store.getItem(settingsKey)) : Option.none();

      clearStore(store);

      if (account) store.setItem(ownerKey, account);

      if (Option.isSome(appearance)) store.setItem(settingsKey, JSON.stringify(appearance.value));
    } catch {
      // Either storage getter may be blocked. Still clear the other store.
    }
  }
};

const signedOut = (env: Browser, loss: ConfirmedLoss) => {
  clearRendererState(env, loss);

  return { needs: "sign-in" } as const;
};

const signInCheck = (env: Browser) => ({ ...env, pending: () => pending(env) });

interface SignedIn extends Browser, SignIn {
  readonly generation: string;
}

const watch = (
  env: SignedIn,
  expire: (loss: ConfirmedLoss) => void,
  refresh?: () => Promise<void>
) => {
  const check = async () => observeSession(await checkSignIn(env), expire);

  return env.listen((generation) => {
    if (generation) return check();
    expire(confirmedLogout("broadcast"));
  }, refresh ?? check);
};

// An inactive tab or one waiting for a passkey has no live Host session but still owns its session storage.
const waitForSignOut = (env: SignedIn, onExpired: OnExpired) => {
  let active = true;

  const close = () => {
    if (!active) return;
    active = false;
    stop();
  };

  const stop = watch(env, (loss) => {
    // A focus check may finish after Check again has replaced this watcher.
    if (!active) return;
    close();
    clearRendererState(env, loss);
    onExpired("signed-out");
  });

  return close;
};

const loadHosts = (env: SignedIn) =>
  checkResource(env, "hosts", undefined, async (response) => {
    if (!response.ok) throw new Error("Could not load hosts.");
    const value = decodeHosts(await response.json());

    return { value, account: value.account };
  });

type Statement = ReturnType<typeof decodeProof> | "passkey" | "browser-limit";

const readStatement = async (response: Response): Promise<{ value: Statement }> => {
  if (response.status === 403) return { value: "passkey" };

  if (response.status === 409) return { value: "browser-limit" };

  if (!response.ok) throw new Error("Could not renew access to hosts.");

  return { value: decodeProof(await response.json()) };
};

const open = async (signed: SignedIn, onExpired: OnExpired) => {
  const directory = requireKnown(await loadHosts(signed));

  if (directory.kind !== "signed-in") return signedOut(signed, directory);
  const listing = directory.value;
  const env = { ...signed, account: listing.account };
  clearRendererState(env, { kind: "signed-in", account: listing.account });
  const account = { handle: listing.handle, hostCount: listing.hosts.length };
  const device = await env.devices.load(listing.account);
  const keys = await deviceKeys(device);
  const deviceName = "Web browser";

  const input = {
    account: listing.account,
    noiseKey: toBase64Url(keys.noise.publicKey),
    relayAddress: keys.address,
    deviceName,
  };

  const hosts = createHostSource(listing.hosts.map(descriptor));
  let proof: ReturnType<typeof decodeProof> | undefined;
  let active = true;

  const requireActive = () => {
    if (!active) throw new Error("Sign in to reach this host.");
  };

  const issue = async () => {
    requireActive();

    if (proof && Date.parse(proof.expiresAt) > Date.now() + 11 * 60_000) {
      const current = requireKnown(await checkSignIn(env));
      requireActive();

      return current.kind === "signed-in" ? proof : current;
    }

    const result = requireKnown(await checkResource(env, "statement", input, readStatement));
    requireActive();

    if (result.kind !== "signed-in") return result;

    if (result.value === "passkey" || result.value === "browser-limit") return result.value;
    proof = result.value;
    await env.devices.save(device);
    requireActive();

    return pending(env) ? confirmedLogout("explicit") : proof;
  };

  const initial = await issue();

  if (initial === "passkey" || initial === "browser-limit") {
    return { needs: initial, account, close: waitForSignOut(env, onExpired) } as const;
  }

  if ("kind" in initial) return signedOut(env, initial);

  // A second Relay socket for this browser identity would continually replace the first (4409).
  const release = await reserveRelayTab(env.requestTabLock);

  if (!release) return { needs: "other-tab", close: waitForSignOut(env, onExpired) } as const;

  const close = () => {
    if (!active) return;
    active = false;
    stop();
    hosts.setHosts([]);
    release();
  };

  const expire = (loss: ConfirmedLoss | "passkey") => {
    if (!active) return;
    close();

    if (loss === "passkey") return onExpired(loss, waitForSignOut(env, onExpired));

    try {
      onExpired("signed-out");
    } finally {
      // Renderer teardown can flush a pending navigation write.
      clearRendererState(env, loss);
    }
  };

  const refreshHosts = () =>
    env.exclusive(async () => {
      if (!active) return;
      const latest = await loadHosts(env);

      if (!active) return;
      observeSession(latest, expire, (value) => hosts.setHosts(value.hosts.map(descriptor)));
    });

  const stop = watch(env, expire, () => refreshHosts().catch(() => {}));

  const credentials: WebRelayCredentials = {
    deviceKeys: async () => keys,
    deviceLabel: deviceName,
    statement: () =>
      env.exclusive(async () => {
        const result = await issue();

        if (result === "browser-limit") throw new Error("Revoke a browser to reach this host.");

        if (result === "passkey" || "kind" in result) {
          expire(result);
          throw new Error("Sign in to reach this host.");
        }

        return result.jwt;
      }),
  };

  return {
    account,
    credentials,
    hosts,
    close,
  };
};

export const createWebAuth = (getBrowser: () => Browser) => {
  const listeners = new Set<() => void>();

  const notify = () => {
    for (const listener of listeners) listener();
  };

  const finish = (env: Browser) =>
    env.exclusive(async () => {
      if (!pending(env)) return;
      env.broadcast();

      try {
        if ((await env.request("logout")).status !== 204)
          throw new Error("Could not end the sign-in on the account server.");
        env.storage.localStorage.removeItem(logoutKey);
        notify();
      } finally {
        await env.devices.delete();
      }
    });

  const retry = () => {
    const env = getBrowser();
    notify();

    if (pending(env)) void finish(env).catch(() => {});
  };

  const login = () => {
    if (pending(getBrowser())) return retry();
    signIn();
  };

  return {
    logout: {
      pending: () => {
        try {
          return pending(getBrowser());
        } catch {
          return false;
        }
      },
      retry,
      subscribe: (listener: () => void) => {
        let stop: () => void;

        try {
          stop = getBrowser().listen(notify, retry);
        } catch {
          // Opening reports unsupported browsers.
          return () => {};
        }

        listeners.add(listener);

        return () => {
          listeners.delete(listener);
          stop();
        };
      },
    },
    server: {
      label: issuer === "https://auth.polaris.lux.dev" ? "Polaris Cloud" : new URL(issuer).host,
      settingsUrl: `${issuer}/account`,
    },
    signIn: (_method: "passkey" | "github") => login(),
    stepUp: login,
    checkRefusedSignIn: async () => {
      const env = getBrowser();

      if (pending(env)) return finish(env);

      const check = requireKnown(await checkSignIn(signInCheck(env)));

      if (check.kind !== "signed-in") clearRendererState(env, check);
    },
    open: async (onExpired: OnExpired) => {
      const env = signInCheck(getBrowser());

      if (pending(env)) {
        await finish(env);

        return signedOut(env, confirmedLogout("explicit"));
      }

      const check = requireKnown(await checkSignIn(env));

      if (check.kind !== "signed-in") return signedOut(env, check);
      env.broadcast(check.generation);
      const signed = { ...env, generation: check.generation };

      return env.exclusive(async () => {
        const result = await open(signed, onExpired);

        if ("needs" in result) return result;
        const latest = await checkSignIn(signed);

        if (latest.kind === "signed-in") return result;
        result.close();

        if (latest.kind === "unknown") throw latest.error;

        return signedOut(env, latest);
      });
    },
    signOut: async () => {
      const env = getBrowser();
      clearRendererState(env, confirmedLogout("explicit"));
      env.storage.localStorage.setItem(logoutKey, "1");
      await finish(env);
    },
  };
};

export const webAuth = createWebAuth(browser) satisfies WebAuth;
