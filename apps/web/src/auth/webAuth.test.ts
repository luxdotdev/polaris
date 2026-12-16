import { expect, spyOn, test } from "bun:test";
import { decodeWebAppInit, PROTOCOL_VERSION } from "@polaris/protocol";
import { toBase64Url } from "@polaris/protocol/relay";
import { Option } from "effect";
import { IDBFactory } from "fake-indexeddb";
import { FakeRelayHost } from "../bridge/fakeHost.testing.ts";
import { createRelayBridge } from "../bridge/index.ts";
import { BrowserUnsupported, deviceStore } from "./device.ts";
import { createWebAuth } from "./webAuth.ts";

const setup = async () => {
  const host = new FakeRelayHost();
  const descriptor = await host.descriptor();

  const listing = {
    account: "one",
    handle: "rvale",
    hosts: [
      {
        hostId: descriptor.hostId,
        name: descriptor.label,
        relayUrl: descriptor.relayUrl,
        relayAddress: descriptor.hostAddress,
        noiseKey: descriptor.hostNoiseKey,
        protocolVersion: PROTOCOL_VERSION,
        daemonVersion: "1.0.0",
        registeredAt: new Date().toISOString(),
        lastSeenAt: null,
      },
    ],
  };

  const devices = deviceStore(new IDBFactory());
  let status = 200;
  let logout = 204;
  let lastInput: object | undefined;
  const listeners = new Set<() => void>();

  const localStorage = new Map<string, string>();

  const tab = () => {
    const sessionStorage = new Map<string, string>();

    const auth = createWebAuth(() => ({
      storage: { localStorage, sessionStorage },
      devices,
      exclusive: (run) => run(),
      request: async (path, body) => {
        if (path === "hosts") return Response.json(listing);

        if (path === "logout") return new Response(null, { status: logout });
        lastInput = body;

        return Response.json(
          { jwt: "proof", expiresAt: new Date(Date.now() + 900_000).toISOString() },
          { status }
        );
      },
      listen: (listener) => {
        listeners.add(listener);

        return () => listeners.delete(listener);
      },
      broadcast: () => {
        for (const listener of listeners) listener();
      },
    }));

    return { auth, sessionStorage };
  };

  return {
    ...tab(),
    tab,
    localStorage,
    host,
    devices,
    lastInput: () => lastInput,
    stepUp: () => {
      status = 403;
    },
    failLogout: () => {
      logout = 502;
    },
  };
};

test("sign-out clears renderer storage in this tab and after another tab flushes navigation", async () => {
  const { auth, localStorage, sessionStorage, tab, failLogout, host } = await setup();
  const other = tab();

  try {
    await other.auth.open(() => {
      // Closing the renderer flushes pending navigation in the tab receiving the broadcast.
      localStorage.set("navigation", "workspace");
    });
    localStorage.set("feedback", "unsent review");
    sessionStorage.set("recents", "session");
    other.sessionStorage.set("banner", "message");
    failLogout();
    expect(
      await auth.signOut().catch((error) => (error instanceof Error ? error : null))
    ).toBeInstanceOf(Error);
    expect([localStorage.size, sessionStorage.size, other.sessionStorage.size]).toEqual([0, 0, 0]);
  } finally {
    await host.close();
  }
});

test("a tab waiting for a passkey clears its own session storage on sign-out elsewhere", async () => {
  const { auth, tab, stepUp, host } = await setup();
  const other = tab();

  try {
    stepUp();
    other.sessionStorage.set("recents", "session");
    await other.auth.open(() => {});
    expect(other.sessionStorage.size).toBe(1);
    await auth.signOut();
    expect(other.sessionStorage.size).toBe(0);
  } finally {
    await host.close();
  }
});

test("IndexedDB retains an unexportable X25519 key; it proves the registered identity in the encrypted init", async () => {
  const { auth, host, devices, lastInput } = await setup();
  const session = await auth.open(() => {});

  if ("needs" in session) throw new Error("Expected a signed-in browser");
  const stored = await devices.load("one");
  expect(stored.privateKey.extractable).toBe(false);
  expect(
    await crypto.subtle
      .exportKey("pkcs8", stored.privateKey)
      .catch((error) => (error instanceof Error ? error : null))
  ).toBeInstanceOf(Error);
  expect(lastInput()).toMatchObject({
    noiseKey: toBase64Url(stored.publicKey),
    relayAddress: (await session.credentials.deviceKeys()).address,
  });

  const bridge = createRelayBridge({
    hosts: session.hosts,
    credentials: { ...session.credentials, createSocket: () => host },
    storage: null,
  });

  try {
    const deadline = Date.now() + 1500;

    while (bridge.hostViews()[0]?.status.state !== "connected" && Date.now() < deadline)
      await Bun.sleep(5);
    expect(bridge.hostViews()[0]?.status.state).toBe("connected");
    const init = host.inits[0];

    if (!init) throw new Error("Missing handshake");
    expect(init.key).toEqual(stored.publicKey);
    expect(Option.getOrThrow(decodeWebAppInit(init.payload)).statement).toBe("proof");
    await auth.signOut();
    expect(bridge.hostViews()).toEqual([]);
    expect((await devices.load("one")).publicKey).not.toEqual(stored.publicKey);
  } finally {
    await bridge.close();
    await host.close();
  }
});

test("step-up keeps the browser key and failed remote logout still removes it", async () => {
  const { auth, devices, stepUp, failLogout } = await setup();
  const device = await devices.load("one");
  stepUp();
  expect(await auth.open(() => {})).toEqual({
    needs: "passkey",
    account: { handle: "rvale", hostCount: 1 },
  });
  expect((await devices.load("one")).publicKey).toEqual(device.publicKey);
  failLogout();
  expect(
    await auth.signOut().catch((error) => (error instanceof Error ? error : null))
  ).toBeInstanceOf(Error);
  expect((await devices.load("one")).publicKey).not.toEqual(device.publicKey);
});

test("missing X25519 never falls back to a raw Noise key", async () => {
  const devices = deviceStore(new IDBFactory());
  const generate = spyOn(crypto.subtle, "generateKey").mockRejectedValue(new Error("unavailable"));

  try {
    expect(
      await devices.load("one").catch((error) => (error instanceof Error ? error : null))
    ).toBeInstanceOf(BrowserUnsupported);
  } finally {
    generate.mockRestore();
  }
});
