import { assert, choice, host, test, type Choice } from "@anomaly/tear/mbt";
import { connect, createServer } from "node:net";
import { Effect } from "effect";
import type { Session } from "electron";
import { createHostAddresses, type HostAddresses } from "./index.ts";
import type { PartitionRoute } from "./partition.ts";

const REMOTE_HOSTS = ["h1", "h2"] as const;

const HOSTS = ["h1", "h2", "local"] as const;

type RemoteHost = (typeof REMOTE_HOSTS)[number];

type HostKey = (typeof HOSTS)[number];

const SESSIONS = ["p1", "p2"] as const;

type SessionKey = (typeof SESSIONS)[number];

const NAME_SETS = [[], ["alpha.test"], ["beta.test"]] as const;

const NAMES = ["alpha.test", "beta.test"] as const;

type Act =
  | { readonly op: "configure"; readonly host: HostKey; readonly session: SessionKey }
  | { readonly op: "forget"; readonly host: HostKey }
  | { readonly op: "setNames"; readonly host: RemoteHost; readonly namesIndex: number };

interface Reply {
  readonly op: Act["op"];
  readonly ok: boolean;
}

interface PartitionSnap {
  readonly lastOp: string | null;
  readonly hostKey: HostKey | null;
  readonly currentLoginOk: boolean;
  readonly retiredLoginLeaked: boolean;
  readonly staleNameResurrected: boolean;
  /** The partition's certificate rule passes a name its own proxy rules don't send to the Host. */
  readonly certOffRoute: boolean;
}

interface Snap {
  readonly partitions: Readonly<Record<SessionKey, PartitionSnap>>;
  readonly forgottenNamesLeaked: boolean;
  readonly unusedRetiredStillOpen: boolean;
}

interface Gate {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
}

interface KnownProxy {
  readonly hostKey: HostKey;
  readonly port: number;
  readonly realm: string;
}

interface RetiredProxy {
  readonly port: number;
  readonly users: Set<SessionKey>;
  closedChecked: boolean;
}

interface HostAddressState {
  readonly sessions: Readonly<Record<SessionKey, Session>>;
  readonly hostNamesConfig: Record<RemoteHost, ReadonlyArray<string>>;
  readonly configuredNamesOf: Record<RemoteHost, ReadonlyArray<string>>;
  readonly lastApplied: Record<SessionKey, string | null>;
  readonly appliedRoute: Record<SessionKey, PartitionRoute | null>;
  readonly hostChecks: Record<HostKey, ((hostname: string) => boolean) | null>;
  /** Each partition's certificate rule and its Host, as last applied; null once retired. */
  readonly partitionChecks: Record<
    SessionKey,
    { readonly hostKey: HostKey | null; readonly check: (hostname: string) => boolean } | null
  >;
  readonly activeHostOf: Record<SessionKey, HostKey | null>;
  readonly activeCallOf: Record<SessionKey, number>;
  nextCallId: number;
  readonly activeProxyOf: Record<HostKey, KnownProxy | null>;
  readonly knownProxies: Array<KnownProxy>;
  readonly retiredProxies: Array<RetiredProxy>;
  readonly configuredCalls: Set<SessionKey>;
  readonly forgottenHosts: Set<HostKey>;
  holdNextNames: boolean;
  namesEntered: Gate | null;
  namesGate: Gate | null;
}

interface HostAddressApp extends HostAddressState {
  readonly ha: HostAddresses;
}

const realmOf = (port: number) =>
  new Promise<string>((resolve) => {
    const socket = connect(port, "127.0.0.1", () =>
      socket.write("CONNECT localhost:3000 HTTP/1.1\r\n\r\n")
    );

    let received = "";

    socket.on("data", (chunk) => (received += Buffer.from(chunk).toString()));
    socket.on("error", () => {});
    socket.on("close", () => resolve(/realm="([^"]*)"/.exec(received)?.[1] ?? ""));
  });

const canBind = (port: number) =>
  new Promise<boolean>((resolve) => {
    const other = createServer();

    other.once("error", () => resolve(false));
    other.listen(port, "127.0.0.1", () => other.close(() => resolve(true)));
  });

const fakeSession = (): Session => {
  // SAFETY: our injected configure/retire hooks only use Session object identity.
  return {} as Session;
};

const recordRemoteProxy = async (
  state: HostAddressState,
  hk: HostKey,
  route: Extract<PartitionRoute, { readonly kind: "remote" }>
) => {
  if (hk === "h1" || hk === "h2") state.configuredNamesOf[hk] = [...route.names];
  const existing = state.activeProxyOf[hk];

  if (existing !== null && existing.port === route.proxyPort) return;
  const realm = await realmOf(route.proxyPort);

  if (realm === "") return;
  const info: KnownProxy = { hostKey: hk, port: route.proxyPort, realm };

  state.activeProxyOf[hk] = info;
  state.knownProxies.push(info);
};

const createApp = (): HostAddressApp => {
  const sessions: Record<SessionKey, Session> = {
    p1: fakeSession(),
    p2: fakeSession(),
  };

  const sessionKeyOf = (session: Session): SessionKey => (session === sessions.p1 ? "p1" : "p2");

  const state: HostAddressState = {
    sessions,
    hostNamesConfig: { h1: ["alpha.test"], h2: ["beta.test"] },
    configuredNamesOf: { h1: [], h2: [] },
    lastApplied: { p1: null, p2: null },
    appliedRoute: { p1: null, p2: null },
    hostChecks: { h1: null, h2: null, local: null },
    partitionChecks: { p1: null, p2: null },
    activeHostOf: { p1: null, p2: null },
    activeCallOf: { p1: 0, p2: 0 },
    nextCallId: 0,
    activeProxyOf: { h1: null, h2: null, local: null },
    knownProxies: [],
    retiredProxies: [],
    configuredCalls: new Set(),
    forgottenHosts: new Set(),
    holdNextNames: false,
    namesEntered: null,
    namesGate: null,
  };

  const ha = createHostAddresses<never>({
    isLocal: (hostKey) => hostKey === "local",
    open: () => () => Effect.fail(502),
    names: async (hostKey) => {
      const snap = hostKey === "h1" || hostKey === "h2" ? [...state.hostNamesConfig[hostKey]] : [];

      if (state.holdNextNames && state.namesGate === null) {
        state.holdNextNames = false;
        const gate = Promise.withResolvers<void>();

        state.namesGate = gate;
        state.namesEntered?.resolve();
        await gate.promise;
      }

      return snap;
    },
    run: (effect) => Effect.runFork(effect),
    configure: async (session, route, isHost) => {
      const sk = sessionKeyOf(session);

      state.configuredCalls.add(sk);
      state.appliedRoute[sk] = route;
      state.lastApplied[sk] = route.kind === "local" ? "local" : "remote";

      const hk = state.activeHostOf[sk];

      state.partitionChecks[sk] = { hostKey: hk, check: isHost };

      if (hk === null) return;
      state.hostChecks[hk] = isHost;

      if (route.kind === "remote") await recordRemoteProxy(state, hk, route);
    },
    retire: async (session) => {
      const sk = sessionKeyOf(session);

      state.appliedRoute[sk] = null;
      state.lastApplied[sk] = "retired";
      state.partitionChecks[sk] = null;
    },
  });

  return Object.assign(state, { ha });
};

const releaseNames = (app: HostAddressApp) => {
  if (app.namesGate === null) return;
  const gate = app.namesGate;

  app.namesGate = null;
  gate.resolve();
};

const runForget = async (app: HostAddressApp, hostKey: HostKey): Promise<Reply> => {
  const users = new Set<SessionKey>();

  for (const sk of SESSIONS) {
    if (app.activeHostOf[sk] === hostKey) {
      users.add(sk);
      app.activeHostOf[sk] = null;
      app.activeCallOf[sk] = ++app.nextCallId;
    }
  }

  const proxy = app.activeProxyOf[hostKey];

  if (proxy !== null) {
    app.retiredProxies.push({ port: proxy.port, users, closedChecked: false });
    app.activeProxyOf[hostKey] = null;
  }

  app.forgottenHosts.add(hostKey);
  await app.ha.forget(hostKey);

  return { op: "forget", ok: true };
};

const runConfigure = async (
  app: HostAddressApp,
  hostKey: HostKey,
  sessionKey: SessionKey
): Promise<Reply> => {
  app.forgottenHosts.delete(hostKey);
  const myCallId = ++app.nextCallId;

  app.activeHostOf[sessionKey] = hostKey;
  app.activeCallOf[sessionKey] = myCallId;

  const retiredBefore = [...app.retiredProxies];

  app.configuredCalls.delete(sessionKey);

  try {
    await app.ha.configureBrowserSession(hostKey, app.sessions[sessionKey]);

    if (app.configuredCalls.has(sessionKey)) {
      for (const retired of retiredBefore) retired.users.delete(sessionKey);
    }

    return { op: "configure", ok: true };
  } catch {
    if (app.activeCallOf[sessionKey] === myCallId) app.activeHostOf[sessionKey] = null;

    return { op: "configure", ok: false };
  }
};

const runOne = async (app: HostAddressApp, a: Act): Promise<Reply> => {
  if (a.op === "setNames") {
    app.hostNamesConfig[a.host] = NAME_SETS[a.namesIndex] ?? [];

    return { op: a.op, ok: true };
  }

  if (a.op === "forget") return runForget(app, a.host);

  return runConfigure(app, a.host, a.session);
};

const runInterleavedRound = async (
  app: HostAddressApp,
  actions: ReadonlyArray<Act>,
  cfgIdx: number
): Promise<Reply[]> => {
  // Hold `names()` mid-flight so concurrent `forget`/`setNames`/`configure` run in between.
  app.holdNextNames = true;
  app.namesEntered = Promise.withResolvers<void>();
  const cfgPromise = runOne(app, actions[cfgIdx]!);

  await Promise.race([app.namesEntered.promise, cfgPromise]);
  app.holdNextNames = false;
  app.namesEntered = null;

  const others: Array<{ readonly index: number; readonly promise: Promise<Reply> }> = [];

  for (let i = 0; i < actions.length; i++) {
    if (i === cfgIdx) continue;
    const act = actions[i]!;

    const promise =
      act.op === "setNames" ? Promise.resolve(await runOne(app, act)) : runOne(app, act);

    others.push({ index: i, promise });
  }

  await Promise.resolve();
  releaseNames(app);

  const replies: Array<Reply | undefined> = Array.from({ length: actions.length });

  replies[cfgIdx] = await cfgPromise;

  for (const item of others) replies[item.index] = await item.promise;

  return replies.map((r) => r!);
};

const hasRetiredLoginLeak = (
  app: HostAddressApp,
  session: Session,
  currentProxy: KnownProxy | null
): boolean =>
  app.knownProxies.some((known) => {
    const isCurrent =
      currentProxy !== null &&
      known.port === currentProxy.port &&
      known.realm === currentProxy.realm;

    if (isCurrent) return false;

    return (
      app.ha.proxyLogin(session, {
        isProxy: true,
        host: "127.0.0.1",
        port: known.port,
        realm: known.realm,
      }) !== null
    );
  });

const hasStaleHostName = (app: HostAddressApp, hk: HostKey | null): boolean => {
  if (hk !== "h1" && hk !== "h2") return false;
  const check = app.hostChecks[hk];

  if (check === null) return false;
  const expectedConfigured = new Set(app.configuredNamesOf[hk]);
  const expectedLive = new Set(app.hostNamesConfig[hk]);

  return NAMES.some(
    (name) => !expectedConfigured.has(name) && !expectedLive.has(name) && check(name)
  );
};

const hasCertOffRoute = (app: HostAddressApp, sk: SessionKey): boolean => {
  const applied = app.partitionChecks[sk];

  if (applied === null) return false;
  const route = app.appliedRoute[sk];
  const routed = new Set(route?.kind === "remote" ? route.names : []);

  return NAMES.some((name) => applied.check(name) !== routed.has(name));
};

const observePartition = (app: HostAddressApp, sk: SessionKey): PartitionSnap => {
  const session = app.sessions[sk];
  const hk = app.activeHostOf[sk];
  const currentProxy = hk === null ? null : app.activeProxyOf[hk];

  const currentLoginOk =
    hk === null || hk === "local" || currentProxy === null
      ? true
      : app.ha.proxyLogin(session, {
          isProxy: true,
          host: "127.0.0.1",
          port: currentProxy.port,
          realm: currentProxy.realm,
        })?.username === "polaris";

  return {
    lastOp: app.lastApplied[sk],
    hostKey: hk,
    currentLoginOk,
    retiredLoginLeaked: hasRetiredLoginLeak(app, session, currentProxy),
    staleNameResurrected: hasStaleHostName(app, hk),
    certOffRoute: hasCertOffRoute(app, sk),
  };
};

const hasUnusedRetiredOpen = async (app: HostAddressApp): Promise<boolean> => {
  let leaked = false;

  for (const retired of app.retiredProxies) {
    if (retired.users.size !== 0 || retired.closedChecked) continue;

    if (await canBind(retired.port)) retired.closedChecked = true;
    else leaked = true;
  }

  return leaked;
};

const hostAddressHost = host<HostAddressApp, Act, Reply, Snap>({
  open: () => createApp(),
  act: (app, a) => runOne(app, a),
  round: async (app, actions) => {
    const cfgIdx = actions.findIndex((a) => a.op === "configure" && a.host !== "local");

    const hasInterleaver =
      cfgIdx !== -1 &&
      actions.some((a, i) => i !== cfgIdx && (a.op === "forget" || a.op === "setNames"));

    if (actions.length >= 2 && hasInterleaver) {
      return runInterleavedRound(app, actions, cfgIdx);
    }

    return Promise.all(actions.map((a) => runOne(app, a)));
  },
  observe: async (app) => {
    const forgottenNamesLeaked = SESSIONS.some((sk) => {
      const applied = app.partitionChecks[sk];

      return (
        applied?.hostKey != null &&
        app.forgottenHosts.has(applied.hostKey) &&
        NAMES.some((name) => applied.check(name))
      );
    });

    return {
      partitions: {
        p1: observePartition(app, "p1"),
        p2: observePartition(app, "p2"),
      },
      forgottenNamesLeaked,
      unusedRetiredStillOpen: await hasUnusedRetiredOpen(app),
    };
  },
  close: async (app) => {
    releaseNames(app);
    await app.ha.dispose();
  },
});

const checkPartition = (sk: SessionKey, p: PartitionSnap) => {
  assert(p.currentLoginOk, "current-proxy-login-succeeds", `${sk} failed proxyLogin`);
  assert(
    !p.retiredLoginLeaked,
    "forgotten-host-gets-no-credentials",
    `${sk} got credentials for a retired or foreign proxy`
  );

  assert(
    !p.certOffRoute,
    "partition-cert-matches-route",
    `${sk} passes a certificate for a name its proxy rules send straight to the network`
  );

  assert(
    !p.staleNameResurrected,
    "partition-names-match-latest",
    `${sk} kept stale hostNames after update`
  );

  if (p.hostKey === "local") {
    assert(
      p.lastOp === "local",
      "partition-matches-latest-route",
      `${sk} expected local, got ${p.lastOp}`
    );
  } else if (p.hostKey !== null) {
    assert(
      p.lastOp === "remote",
      "partition-matches-latest-route",
      `${sk} expected remote, got ${p.lastOp}`
    );
  } else if (p.lastOp !== null) {
    assert(
      p.lastOp === "retired",
      "partition-matches-latest-route",
      `${sk} expected retired, got ${p.lastOp}`
    );
  }
};

export default test<Act, undefined, { ha: typeof hostAddressHost }>({
  id: "host-addresses",
  maxSteps: 12,
  concurrency: 3,
  hosts: { ha: hostAddressHost },
  choices(): Choice<Act>[] {
    return [
      choice<Act>({ op: "configure", host: "h1", session: "p1" }, 3),
      choice<Act>({ op: "configure", host: "h1", session: "p2" }, 2),
      choice<Act>({ op: "configure", host: "h2", session: "p1" }, 2),
      choice<Act>({ op: "configure", host: "local", session: "p1" }, 2),
      choice<Act>({ op: "forget", host: "h1" }, 3),
      choice<Act>({ op: "forget", host: "h2" }, 1),
      choice<Act>({ op: "setNames", host: "h1", namesIndex: 0 }, 2),
      choice<Act>({ op: "setNames", host: "h1", namesIndex: 1 }, 2),
      choice<Act>({ op: "setNames", host: "h1", namesIndex: 2 }, 1),
    ];
  },
  act(w, a) {
    w.hosts.ha.send(a);
  },
  check(w) {
    const snap = w.snapshots.ha;

    for (const sk of SESSIONS) checkPartition(sk, snap.partitions[sk]);

    assert(
      !snap.forgottenNamesLeaked,
      "forgotten-host-clears-names",
      "forgotten host still has loopback names in hostNames"
    );
    assert(
      !snap.unusedRetiredStillOpen,
      "retired-proxy-closes-once-unused",
      "retired proxy port stayed bound after all partitions moved away"
    );
  },
});
