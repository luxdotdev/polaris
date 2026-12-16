import { WebAppHostListing } from "@polaris/protocol";
import { toBase64Url } from "@polaris/protocol/relay";
import { Schema } from "effect";
import {
  createHostSource,
  type WebHostDescriptor,
  type WebRelayCredentials,
} from "../bridge/credentials.ts";
import type { WebAuth, ExpiredReason } from "../ui/auth.ts";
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

const descriptor = (host: WebAppHostListing): WebHostDescriptor => ({
  key: host.hostId,
  hostId: host.hostId,
  label: host.name,
  hostAddress: host.relayAddress,
  relayUrl: host.relayUrl,
  hostNoiseKey: host.noiseKey,
  protocolVersion: host.protocolVersion,
});

type Expired = (reason: ExpiredReason) => void;

const issuer = import.meta.env?.VITE_ACCOUNT_SERVER_ORIGIN ?? "https://auth.polaris.lux.dev";

const channelName = "polaris-web-session";

const signIn = () => window.location.assign("/api/auth/login");

interface Browser {
  readonly storage: Record<"localStorage" | "sessionStorage", Pick<Storage, "clear">>;
  readonly devices: ReturnType<typeof deviceStore>;
  readonly request: (path: string, body?: Readonly<Record<string, string>>) => Promise<Response>;
  readonly requestTabLock: RequestTabLock;
  readonly exclusive: <A>(run: () => Promise<A>) => Promise<A>;
  readonly listen: (expire: () => void, refresh: () => void) => () => void;
  readonly broadcast: () => void;
}

const browser = (): Browser => {
  if (!globalThis.indexedDB || !navigator.locks || !crypto.subtle || !globalThis.BroadcastChannel)
    throw new BrowserUnsupported();

  return {
    storage: window,
    devices: deviceStore(indexedDB),
    request: (path, body = {}) =>
      fetch(`/api/auth/${path}`, {
        method: "POST",
        credentials: "same-origin",
        mode: "same-origin",
        cache: "no-store",
        redirect: "error",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    requestTabLock: (name, options, hold) => navigator.locks.request(name, options, hold),
    // Every refresh consumes the old cookie. Serialize across Hosts AND tabs, through Set-Cookie.
    exclusive: (run) => navigator.locks.request(channelName, run),
    listen: (expire, refresh) => {
      const channel = new BroadcastChannel(channelName);
      channel.onmessage = expire;

      window.addEventListener("focus", refresh);

      return () => {
        channel.close();
        window.removeEventListener("focus", refresh);
      };
    },
    broadcast: () => {
      const channel = new BroadcastChannel(channelName);
      channel.postMessage("signed-out");
      channel.close();
    },
  };
};

// This origin is dedicated to the Web App (ADR 0149). Either storage getter may be blocked.
const clearRendererState = (env: Browser) => {
  for (const name of ["localStorage", "sessionStorage"] as const) {
    try {
      env.storage[name].clear();
    } catch {
      // Still clear the other store and end the sign-in.
    }
  }
};

// An inactive tab or one waiting for a passkey has no live Host session but still owns its session storage.
const waitForSignOut = (env: Browser, onExpired: Expired) => {
  const stop = env.listen(
    () => {
      stop();
      clearRendererState(env);
      onExpired("signed-out");
    },
    () => {}
  );

  return stop;
};

const loadHosts = async (env: Browser) => {
  const response = await env.request("hosts");

  if (response.status === 401) return null;

  if (!response.ok) throw new Error("Could not load hosts.");

  return decodeHosts(await response.json());
};

const open = async (env: Browser, onExpired: Expired) => {
  const listing = await loadHosts(env);

  if (listing === null) return { needs: "sign-in" } as const;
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
  let proof: { jwt: string; expiresAt: string } | undefined;
  let active = true;

  const issue = async () => {
    if (!active) return "signed-out";

    if (proof && Date.parse(proof.expiresAt) > Date.now() + 11 * 60_000) return proof;
    const response = await env.request("statement", input);

    if (response.status === 401) return "signed-out";

    if (response.status === 403) return "passkey";

    if (!response.ok) throw new Error("Could not renew access to hosts.");
    proof = decodeProof(await response.json());
    await env.devices.save(device);

    return proof;
  };

  const initial = await issue();

  if (initial === "signed-out") return { needs: "sign-in" } as const;

  if (initial === "passkey") {
    waitForSignOut(env, onExpired);

    return { needs: initial, account } as const;
  }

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

  const expire = (reason: ExpiredReason) => {
    if (!active) return;
    close();

    try {
      onExpired(reason);
    } finally {
      // Renderer teardown can flush a pending navigation write.
      if (reason === "signed-out") clearRendererState(env);
      else waitForSignOut(env, onExpired);
    }
  };

  const refreshHosts = () =>
    env.exclusive(async () => {
      if (!active) return;
      const latest = await loadHosts(env);

      if (!active) return;

      if (latest?.account !== listing.account) return expire("signed-out");
      hosts.setHosts(latest.hosts.map(descriptor));
    });

  const stop = env.listen(
    () => expire("signed-out"),
    () => {
      // Keep the last listing when the Account Server is offline; retry on the next focus.
      void refreshHosts().catch(() => {});
    }
  );

  const credentials: WebRelayCredentials = {
    deviceKeys: async () => keys,
    deviceLabel: deviceName,
    statement: () =>
      env.exclusive(async () => {
        const result = await issue();

        if (result === "signed-out" || result === "passkey") {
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

export const createWebAuth = (getBrowser: () => Browser) => ({
  server: {
    label: issuer === "https://auth.polaris.lux.dev" ? "Polaris Cloud" : new URL(issuer).host,
    settingsUrl: `${issuer}/account`,
  },
  signIn: (_method: "passkey" | "github") => signIn(),
  stepUp: signIn,
  open: async (onExpired: Expired) => {
    const env = getBrowser();

    return env.exclusive(() => open(env, onExpired));
  },
  signOut: () => {
    const env = getBrowser();
    clearRendererState(env);

    return env.exclusive(async () => {
      env.broadcast();

      try {
        if (!(await env.request("logout")).ok)
          throw new Error("Could not end the sign-in on the account server.");
      } finally {
        await env.devices.delete();
      }
    });
  },
});

export const webAuth = createWebAuth(browser) satisfies WebAuth;
