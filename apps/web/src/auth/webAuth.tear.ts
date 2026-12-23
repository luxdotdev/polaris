import { assert, choice, host, test, type Choice } from "@anomaly/tear/mbt";
import { toBase64Url } from "@polaris/protocol/relay";
import { IDBFactory } from "fake-indexeddb";
import { deviceStore } from "./device.ts";
import { tabLocks } from "./relayTab.testing.ts";
import { RendererStorage } from "./storage.testing.ts";
import { createWebAuth } from "./webAuth.ts";

// A cached statement must not outlive logout, even in a second tab or after signing back in.
type ColdChange = "offline-logout" | "lapse" | "revoke" | "switch-account";

type Transient = "offline-focus" | "unavailable-broadcast";

type Act = "open" | "sign-out" | "request" | ColdChange | Transient;

// A restored tab can retain both stores but has no listener to receive the change.
const reopen = async (change: ColdChange) => {
  const localStorage = new RendererStorage();
  const sessionStorage = new RendererStorage();
  const devices = deviceStore(new IDBFactory());
  const requestTabLock = tabLocks();
  let generation = 0;
  let watchers = 0;
  let revoked = false;

  const auth = createWebAuth(() => ({
    storage: { localStorage, sessionStorage },
    devices,
    requestTabLock,
    exclusive: (run) => run(),
    broadcast: () => {},
    listen: () => {
      watchers++;

      return () => {
        watchers--;
      };
    },
    request: async (path) => {
      if (path === "logout") {
        if (!generation) throw new Error("Offline");
        revoked = true;

        return new Response(null, { status: 204 });
      }

      if (revoked) return new Response(null, { status: 401 });
      const headers = { "x-polaris-session": String(generation) };

      if (
        generation &&
        ((change === "lapse" && path === "session") ||
          (change === "revoke" && path === "statement"))
      )
        return new Response(null, { status: 401 });

      if (path === "session") return new Response(null, { status: 204, headers });

      if (path === "hosts") {
        const account = generation && change === "switch-account" ? "two" : "one";

        return Response.json({ account, handle: account, hosts: [] }, { headers });
      }

      return new Response(null, { status: 409, headers });
    },
  }));

  const first = await auth.open(() => {});

  if (!("needs" in first) || first.needs !== "browser-limit")
    throw new Error("Expected browser limit");
  localStorage.set("feedback", String(generation));
  sessionStorage.set("navigation", String(generation));
  first.close();
  assert(watchers === 0, "no-closed-watcher", "A closed tab still watches sign-out");

  if (change === "offline-logout") await auth.signOut().catch(() => {});
  generation++;
  const next = await auth.open(() => {});

  if (change === "offline-logout") {
    assert(
      revoked && "needs" in next && next.needs === "sign-in",
      "logout-before-reopen",
      "Reopened before confirming logout"
    );
  }

  if ("close" in next) next.close();

  // Inspect before the new renderer can overwrite the old data.
  return [localStorage.get("feedback"), sessionStorage.get("navigation")].some(
    (value) => value !== undefined && Number(value) < generation
  );
};

const make = () => {
  const devices = deviceStore(new IDBFactory());
  const listeners = new Map<(generation?: string) => void, (failure: Transient) => void>();
  let generation = 0;
  let logouts = 0;
  let lostDraft = false;
  let staleOnReopen = false;
  let issuedAfterLogout = false;
  let wrongKey = false;
  const used = new Map<string, number>();
  const tabs: Array<{ generation: number; request: () => Promise<string | null> }> = [];

  let queue = Promise.resolve();

  const localStorage = new RendererStorage();
  const sessionStores = new Set<RendererStorage>();

  const requestTabLock = tabLocks();

  const auth = createWebAuth(() => {
    const sessionStorage = new RendererStorage();
    sessionStores.add(sessionStorage);
    let transient: Transient | undefined;

    return {
      storage: { localStorage, sessionStorage },
      devices,
      requestTabLock,
      exclusive: (run) => {
        const result = queue.then(run);
        queue = result.then(
          () => {},
          () => {}
        );

        return result;
      },
      request: async (path, body) => {
        if (path === "session" && transient) {
          const failure = transient;
          transient = undefined;

          if (failure === "offline-focus") throw new Error("Offline");

          return new Response(null, { status: 503 });
        }

        const headers = { "x-polaris-session": String(generation) };

        if (path === "session") return new Response(null, { status: 204, headers });

        if (path === "hosts")
          return Response.json({ account: "one", handle: "rvale", hosts: [] }, { headers });

        if (path === "logout") {
          generation++;

          return new Response(null, { status: 204 });
        }

        const key = body?.noiseKey;

        if (!key) throw new Error("No key in registration");

        if (used.has(key) && used.get(key) !== generation) wrongKey = true;
        used.set(key, generation);

        return Response.json(
          {
            jwt: `proof-${generation}`,
            expiresAt: new Date(Date.now() + 900_000).toISOString(),
          },
          { headers }
        );
      },
      listen: (listener, refresh) => {
        if (!listeners.size) localStorage.set("feedback", String(generation));
        sessionStorage.set("navigation", String(generation));
        listeners.set(listener, (failure) => {
          transient = failure;

          if (failure === "offline-focus") void refresh();
          else void listener(String(generation));
        });

        return () => listeners.delete(listener);
      },
      broadcast: (scope) => {
        for (const listener of listeners.keys()) listener(scope);
      },
    };
  });

  const observe = () => ({
    owners: tabs.filter((tab) => tab.generation === generation).length,
    issuedAfterLogout,
    lostDraft,
    wrongKey,
    staleStorage:
      staleOnReopen ||
      [localStorage, ...sessionStores].some((store) =>
        [...store.values()].some((value) => Number(value) < generation)
      ),
  });

  const openTab = async () => {
    const before = generation;
    const session = await auth.open(() => {});

    if ("needs" in session) {
      if (session.needs === "sign-in" && before !== generation) return;

      if (session.needs !== "other-tab") throw new Error(`Unexpected gap: ${session.needs}`);

      return;
    }

    const key = toBase64Url((await session.credentials.deviceKeys()).noise.publicKey);
    const registered = used.get(key);

    if (registered === undefined) throw new Error("Browser did not register its key");
    tabs.push({
      generation: registered,
      request: async () => session.credentials.statement?.("host") ?? null,
    });
  };

  const checkWaitingTab = async (failure: Transient) => {
    // The first listener holds the Relay lock. Only the second tab gets this event.
    const [, check] = listeners.values();
    const draft = localStorage.get("feedback");

    if (!check || draft === undefined || auth.logout.pending()) return;
    const before = logouts;
    check(failure);
    await new Promise<void>((resolve) => setImmediate(resolve));

    if (before === logouts && localStorage.get("feedback") !== draft) lostDraft = true;
  };

  const act = async (action: Act) => {
    if (action === "offline-focus" || action === "unavailable-broadcast") {
      await checkWaitingTab(action);

      return observe();
    }

    if (
      action === "offline-logout" ||
      action === "lapse" ||
      action === "revoke" ||
      action === "switch-account"
    ) {
      if (await reopen(action)) staleOnReopen = true;

      return observe();
    }

    if (action === "open") await openTab();

    if (action === "sign-out") {
      logouts++;
      await auth.signOut();
    }

    for (const tab of tabs) {
      const before = generation;
      const proof = await tab.request().catch(() => null);

      if (tab.generation !== before && proof !== null) issuedAfterLogout = true;

      if (before === generation && tab.generation === generation && proof !== `proof-${generation}`)
        throw new Error("Active tab lost its proof");
    }

    return observe();
  };

  return { act, observe };
};

type Harness = ReturnType<typeof make>;

type Snap = ReturnType<Harness["observe"]>;

const browser = host<Harness, Act, Snap, Snap>({
  open: make,
  act: (h, a) => h.act(a),
  observe: (h) => h.observe(),
});

export default test<Act, undefined, { browser: typeof browser }>({
  id: "web-app-sign-out",
  maxSteps: 8,
  concurrency: 2,
  hosts: { browser },
  choices: (): Choice<Act>[] => [
    choice<Act>("open", 3),
    choice<Act>("sign-out", 2),
    choice<Act>("request", 1),
    choice<Act>("offline-focus", 2),
    choice<Act>("unavailable-broadcast", 2),
    choice<Act>("offline-logout", 1),
    choice<Act>("lapse", 1),
    choice<Act>("revoke", 1),
    choice<Act>("switch-account", 1),
  ],
  act(w, a) {
    w.hosts.browser.send(a);
  },
  check(w) {
    assert(w.snapshots.browser.owners <= 1, "one-relay-tab", "Two tabs hold live credentials");
    assert(
      !w.snapshots.browser.issuedAfterLogout,
      "no-stale-statement",
      "Closed tab returned a statement"
    );
    assert(
      !w.snapshots.browser.lostDraft,
      "unknown-keeps-storage",
      "A transient check cleared another tab's draft"
    );
    assert(!w.snapshots.browser.wrongKey, "no-key-reuse", "Sign-out retained the Noise key");
    assert(!w.snapshots.browser.staleStorage, "no-stale-storage", "A tab retained renderer data");
  },
});
