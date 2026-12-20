import { expect, spyOn, test } from "bun:test";
import { decodeWebAppInit, PROTOCOL_VERSION } from "@polaris/protocol";
import { toBase64Url } from "@polaris/protocol/relay";
import { Option } from "effect";
import { IDBFactory } from "fake-indexeddb";
import { FakeRelayHost } from "../bridge/fakeHost.testing.ts";
import { createRelayBridge } from "../bridge/index.ts";
import { RelaySocketPool } from "../bridge/hostConnection.ts";
import { createBrowserLocalState } from "../bridge/localState.ts";
import { FirstRunEvent, initialFirstRun, stepFirstRun } from "../ui/firstRun.ts";
import { BrowserUnsupported, deviceStore } from "./device.ts";
import { tabLocks } from "./relayTab.testing.ts";
import { checkedRequest } from "./signIn.ts";
import { RendererStorage } from "./storage.testing.ts";
import { createWebAuth } from "./webAuth.ts";

const setup = async (proofLifetime = 900_000) => {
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
        lastSeenAt: "2026-12-16T10:00:00.000Z",
      },
    ],
  };

  let generation = "original";
  const devices = deviceStore(new IDBFactory());
  let unauthorized: string | undefined;
  let status = 200;
  let logout = 204;
  let lastInput: object | undefined;
  const listeners = new Set<(generation?: string) => void>();

  const refreshes = new Set<() => void>();
  let offline = false;
  let pending: Promise<Response> | undefined;
  const localStorage = new RendererStorage();

  const requestTabLock = tabLocks();

  const tab = () => {
    const sessionStorage = new RendererStorage();
    const events = new Set<() => void>();

    const auth = createWebAuth(() => ({
      storage: { localStorage, sessionStorage },
      devices,
      requestTabLock,
      exclusive: (run) => run(),
      request: async (path, body) => {
        if (offline) throw new Error("Offline");

        if (path === "session" && pending) {
          const response = pending;
          pending = undefined;

          return response;
        }

        if (path === unauthorized) return new Response(null, { status: 401 });
        const headers = { "x-polaris-session": generation };

        if (path === "session") return new Response(null, { status: 204, headers });

        if (path === "hosts") return Response.json(listing, { headers });

        if (path === "logout") {
          if (logout === 204) unauthorized = "session";

          return new Response(null, { status: logout });
        }

        lastInput = body;

        return Response.json(
          { jwt: "proof", expiresAt: new Date(Date.now() + proofLifetime).toISOString() },
          { status, headers }
        );
      },
      listen: (listener, refresh) => {
        listeners.add(listener);
        events.add(refresh);
        refreshes.add(refresh);

        return () => {
          listeners.delete(listener);
          events.delete(refresh);
          refreshes.delete(refresh);
        };
      },
      broadcast: (scope) => {
        for (const listener of listeners) listener(scope);
      },
    }));

    return {
      auth,
      sessionStorage,
      refresh: () => {
        for (const event of events) event();
      },
    };
  };

  return {
    ...tab(),
    tab,
    localStorage,
    host,
    devices,
    lastInput: () => lastInput,
    lose: (path: string) => {
      unauthorized = path;
    },
    replace: () => {
      generation = "next";
      listing.account = "two";
      listing.handle = "briar";
      listing.hosts = [];
    },
    stepUp: () => {
      status = 403;
    },
    fillBrowsers: () => {
      status = 409;
    },
    retry: () => {
      status = 200;
    },
    setOffline: (value: boolean) => {
      offline = value;
    },
    announceSignIn: () => {
      for (const listener of listeners) listener(generation);
    },
    focus: () => {
      for (const refresh of refreshes) refresh();
    },
    watchers: () => [listeners.size, refreshes.size],
    deferCheck: () => {
      const check = Promise.withResolvers<Response>();
      pending = check.promise;

      return check;
    },
    failLogout: () => {
      logout = 502;
    },
  };
};

const draft = "polaris.review.feedback.v1";

const settings = "polaris.web.settings.v1";

test.each(["session", "hosts", "statement"])(
  "fresh load clears renderer storage when %s reports no sign-in",
  async (path) => {
    const { auth, localStorage, sessionStorage, lose, host } = await setup();

    try {
      localStorage.set(draft, "quoted code");
      localStorage.set(
        settings,
        JSON.stringify({ appearance: { theme: "dark" }, sessions: { private: true } })
      );
      sessionStorage.set("polaris.recents", "workspace");
      lose(path);
      expect(await auth.open(() => {})).toEqual({ needs: "sign-in" });
      expect(localStorage.has(draft)).toBe(false);
      expect(sessionStorage.size).toBe(0);
      expect(localStorage.get(settings)).toBe(JSON.stringify({ appearance: { theme: "dark" } }));
    } finally {
      await host.close();
    }
  }
);

test("a refused sign-in clears drafts only if the browser lost its session", async () => {
  const { auth, localStorage, lose, host } = await setup();

  try {
    localStorage.set(draft, "my notes");
    await auth.checkRefusedSignIn();
    expect(localStorage.get(draft)).toBe("my notes");
    lose("session");
    await auth.checkRefusedSignIn();
    expect(localStorage.has(draft)).toBe(false);
  } finally {
    await host.close();
  }
});

test("opening another Account after the old tab closed clears its review drafts", async () => {
  const { auth, localStorage, replace, host } = await setup();

  try {
    const first = await auth.open(() => {});

    if ("needs" in first) throw new Error(first.needs);
    localStorage.set(draft, "quoted code");
    first.close();
    replace();
    const next = await auth.open(() => {});

    if ("needs" in next) throw new Error(next.needs);
    expect(localStorage.has(draft)).toBe(false);
    next.close();
  } finally {
    await host.close();
  }
});

test("a live Account keeps its own drafts on reload but never adopts unowned drafts", async () => {
  const { auth, localStorage, host } = await setup();

  try {
    localStorage.set(draft, "unowned");
    const first = await auth.open(() => {});

    if ("needs" in first) throw new Error(first.needs);
    expect(localStorage.has(draft)).toBe(false);
    localStorage.set(draft, "my notes");
    first.close();
    const next = await auth.open(() => {});

    if ("needs" in next) throw new Error(next.needs);
    expect(localStorage.get(draft)).toBe("my notes");
    next.close();
  } finally {
    await host.close();
  }
});

test.each(["reload", "focus", "normal"])(
  "logout revokes the cookie before sign-in: %s",
  async (mode) => {
    const browser = await setup();

    try {
      const completed = Promise.withResolvers<void>();

      const stop = browser.auth.logout.subscribe(() => {
        if (!browser.auth.logout.pending()) completed.resolve();
      });

      const session = await browser.auth.open(() => {});

      if ("needs" in session) throw new Error(session.needs);
      session.close();

      if (mode === "normal") await browser.auth.signOut();
      else {
        browser.setOffline(true);
        expect(await browser.auth.signOut().catch(String)).toContain("Offline");
        expect(browser.auth.logout.pending()).toBe(true);
        browser.setOffline(false);

        if (mode === "focus") {
          browser.focus();
          await completed.promise;
        } else expect(await browser.tab().auth.open(() => {})).toEqual({ needs: "sign-in" });
      }

      stop();
      expect(browser.localStorage.size).toBe(0);
      expect(await browser.tab().auth.open(() => {})).toEqual({ needs: "sign-in" });
    } finally {
      await browser.host.close();
    }
  }
);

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
    expect([...localStorage.keys()]).toEqual(["polaris.web.pendingLogout.v1"]);
    expect([sessionStorage.size, other.sessionStorage.size]).toEqual([0, 0]);
  } finally {
    await host.close();
  }
});

test("a tab waiting for a passkey clears its own session storage on sign-out elsewhere", async () => {
  const { auth, tab, stepUp, host } = await setup();
  const other = tab();

  try {
    stepUp();
    await other.auth.open(() => {});
    other.sessionStorage.set("recents", "session");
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
  expect(await auth.open(() => {})).toMatchObject({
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

test("a 17th browser is sent to revoke one in Account Settings, not told the network failed", async () => {
  const { auth, fillBrowsers } = await setup();
  fillBrowsers();
  expect(await auth.open(() => {})).toMatchObject({
    needs: "browser-limit",
    account: { handle: "rvale", hostCount: 1 },
  });
});

test("two browser-limit retries leave only the recovered session watching offline focus", async () => {
  const browser = await setup();
  const expired: string[] = [];
  const open = () => browser.auth.open((reason) => expired.push(reason));

  try {
    browser.fillBrowsers();

    for (let attempt = 0; attempt < 2; attempt++) {
      const gap = await open();
      expect(gap).toMatchObject({ needs: "browser-limit" });

      if ("close" in gap) gap.close();
    }

    browser.retry();
    const session = await open();

    if ("needs" in session) throw new Error(session.needs);
    browser.localStorage.set(draft, "keep");
    const watchers = browser.watchers();
    browser.setOffline(true);
    browser.focus();
    await Bun.sleep(0);
    expect({ watchers, expired, draft: browser.localStorage.get(draft) }).toEqual({
      watchers: [1, 1],
      expired: [],
      draft: "keep",
    });
    expect(session.hosts.hosts()).toHaveLength(1);
    await browser
      .tab()
      .auth.signOut()
      .catch(() => {});
    expect(expired).toEqual(["signed-out"]);
    expect(browser.localStorage.has(draft)).toBe(false);
    expect(browser.watchers()).toEqual([0, 0]);
  } finally {
    await browser.host.close();
  }
});

test.each(["other-tab", "browser-limit", "passkey"])(
  "%s keeps the active tab's drafts through transient checks and still observes sign-out",
  async (needs) => {
    const browser = await setup();
    const waiting = browser.tab();

    const reload = () =>
      createBrowserLocalState({ storage: browser.localStorage, version: "test" });

    const expired: string[] = [];
    let state = initialFirstRun;

    try {
      const first = await browser.auth.open((reason) => expired.push(reason));

      if ("needs" in first) throw new Error(first.needs);

      if (needs === "browser-limit") browser.fillBrowsers();

      if (needs === "passkey") browser.stepUp();

      const result = await waiting.auth.open((reason) => {
        state = stepFirstRun(state, FirstRunEvent.Expired({ reason }));
      });

      expect(result).toMatchObject({ needs });
      state = stepFirstRun(state, FirstRunEvent.Opened({ result }));
      const before = state;
      browser.localStorage.set(draft, "unsent review");
      reload().patchSessions({ branchPrefix: "review/" });
      waiting.sessionStorage.set("navigation", "keep");

      browser.setOffline(true);
      waiting.refresh();
      await Bun.sleep(0);
      expect(browser.localStorage.get(draft)).toBe("unsent review");
      browser.announceSignIn();
      await Bun.sleep(0);
      browser.setOffline(false);
      const check = browser.deferCheck();
      waiting.refresh();
      check.resolve(new Response(null, { status: 503 }));
      await Bun.sleep(0);
      expect(state).toBe(before);
      expect(expired).toEqual([]);
      expect(browser.localStorage.get(draft)).toBe("unsent review");
      expect(reload().settingsView().sessions.branchPrefix).toBe("review/");
      expect(waiting.sessionStorage.get("navigation")).toBe("keep");
      expect(first.hosts.hosts()).toHaveLength(1);

      if (needs === "passkey") await browser.auth.signOut();
      else {
        if (needs === "browser-limit") browser.replace();
        else browser.lose("session");
        waiting.refresh();
        await Bun.sleep(0);
      }

      expect(state._tag).toBe("SignIn");
      expect(browser.localStorage.has(draft)).toBe(false);
      expect(waiting.sessionStorage.size).toBe(0);
      first.close();
      expect(browser.watchers()).toEqual([0, 0]);
    } finally {
      await browser.host.close();
    }
  }
);

test("a missing session header during directory refresh is not a confirmed sign-out", async () => {
  const browser = await setup();

  try {
    const session = await browser.auth.open(() => {});

    if ("needs" in session) throw new Error(session.needs);
    browser.localStorage.set(draft, "keep");
    const check = browser.deferCheck();
    browser.refresh();
    check.resolve(new Response(null, { status: 204 }));
    await Bun.sleep(0);
    expect(browser.localStorage.get(draft)).toBe("keep");
    expect(session.hosts.hosts()).toHaveLength(1);
    browser.setOffline(true);
    expect(await session.credentials.statement?.("host").catch(() => null)).toBeNull();
    browser.setOffline(false);
    expect(await session.credentials.statement?.("host")).toBe("proof");
    expect(browser.localStorage.get(draft)).toBe("keep");
    session.close();
  } finally {
    await browser.host.close();
  }
});

test.each(["401", "offline"])(
  "a disposed passkey check cannot expire its replacement (%s)",
  async (result) => {
    const browser = await setup();
    const expired: string[] = [];

    try {
      browser.stepUp();
      const gap = await browser.auth.open((reason) => expired.push(reason));

      if (!("needs" in gap) || gap.needs !== "passkey") throw new Error("Expected passkey");
      const check = browser.deferCheck();
      browser.focus();
      gap.close();
      browser.retry();
      const session = await browser.auth.open((reason) => expired.push(reason));

      if ("needs" in session) throw new Error(session.needs);
      browser.sessionStorage.set("navigation", "keep");

      if (result === "401") check.resolve(new Response(null, { status: 401 }));
      else check.reject(new Error("Offline"));
      await Bun.sleep(0);
      expect(expired).toEqual([]);
      expect(browser.sessionStorage.get("navigation")).toBe("keep");
      session.close();
      expect(browser.watchers()).toEqual([0, 0]);
    } finally {
      await browser.host.close();
    }
  }
);

test("renewal hands the passkey watcher to the view for disposal", async () => {
  const browser = await setup(60_000);
  let release: (() => void) | undefined;
  const expired: string[] = [];

  try {
    const session = await browser.auth.open((reason, close) => {
      expired.push(reason);
      release = close;
    });

    if ("needs" in session) throw new Error(session.needs);
    browser.stepUp();
    await session.credentials.statement?.("host").catch(() => null);
    expect(expired).toEqual(["passkey"]);
    expect(browser.watchers()).toEqual([1, 1]);
    release?.();
    expect(browser.watchers()).toEqual([0, 0]);
  } finally {
    await browser.host.close();
  }
});

test("the listing's Daemon version and last-seen time reach the Host source", async () => {
  const { auth } = await setup();
  const opened = await auth.open(() => {});

  if (!("hosts" in opened)) throw new Error("expected a session");
  expect(opened.hosts.hosts()[0]).toMatchObject({
    daemonVersion: "1.0.0",
    lastSeenAt: Date.parse("2026-12-16T10:00:00.000Z"),
  });
  opened.close?.();
});

test("two tabs sharing IndexedDB never displace each other's Relay socket, and retry takes over after close", async () => {
  const { auth, tab, host } = await setup();
  const other = tab();
  const original = globalThis.WebSocket;
  const sockets = new Set<Socket>();
  let replacements = 0;
  let dials = 0;

  class Socket {
    onclose?: (event: { code: number; reason: string }) => void;
    constructor() {
      dials++;

      for (const active of sockets) {
        replacements++;
        active.onclose?.({ code: 4409, reason: "replaced" });
      }

      sockets.add(this);
    }
    close() {
      sockets.delete(this);
    }
  }

  const pools: RelaySocketPool[] = [];

  const dial = async (client: typeof auth) => {
    const opened = await client.open(() => {});

    if ("needs" in opened) return opened;
    const pool = new RelaySocketPool();
    pools.push(pool);
    const keys = await opened.credentials.deviceKeys();
    pool.get("wss://relay.test.local/v1", keys.identity).start();

    return {
      address: keys.address,
      close: () => {
        pool.close();
        opened.close();
      },
    };
  };

  try {
    Object.defineProperty(globalThis, "WebSocket", {
      configurable: true,
      writable: true,
      value: Socket,
    });
    const first = await dial(auth);

    if (!("address" in first)) throw new Error(first.needs);
    const second = await dial(other.auth);
    expect(replacements).toBe(0);
    expect(second).toMatchObject({ needs: "other-tab" });

    if ("close" in second) second.close();
    expect(dials).toBe(1);
    first.close();
    const retry = await dial(other.auth);

    if (!("address" in retry)) throw new Error(retry.needs);
    expect(retry.address).toBe(first.address);
    expect(dials).toBe(2);
    expect(replacements).toBe(0);
    retry.close();
  } finally {
    for (const pool of pools) pool.close();
    globalThis.WebSocket = original;
    await host.close();
  }
});

test("a Host response is checked after its body arrives, not just its headers", async () => {
  let generation = "old";
  const headersSent = Promise.withResolvers<void>();
  const finishBody = Promise.withResolvers<void>();

  const request = checkedRequest(async (path) => {
    const headers = { "x-polaris-session": generation };

    if (path === "session") return new Response(null, { status: 204, headers });

    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        headersSent.resolve();
        await finishBody.promise;
        controller.enqueue(new TextEncoder().encode("old directory"));
        controller.close();
      },
    });

    return new Response(body, { headers });
  }, generation);

  const pending = request("hosts");
  await headersSent.promise;
  await Bun.sleep(0);
  generation = "new";
  finishBody.resolve();
  const response = await pending;
  expect(response.status).toBe(401);
  expect(await response.text()).toBe("");
});

test("a replacement sign-in in another tab closes the old Host without a focus event", async () => {
  const { auth, tab, replace, host, sessionStorage } = await setup();
  const expired: string[] = [];

  try {
    const first = await auth.open((reason) => expired.push(reason));

    if ("needs" in first) throw new Error(first.needs);
    expect(first.hosts.hosts()).toHaveLength(1);
    sessionStorage.set("navigation", "old");
    replace();
    const second = await tab().auth.open(() => {});
    expect(expired).toEqual(["signed-out"]);
    expect(first.hosts.hosts()).toEqual([]);
    expect(sessionStorage.size).toBe(0);
    expect(await first.credentials.statement?.("host").catch(() => null)).toBeNull();

    if ("needs" in second) throw new Error(second.needs);
    expect(second.account).toEqual({ handle: "briar", hostCount: 0 });
    second.close();
  } finally {
    await host.close();
  }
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
