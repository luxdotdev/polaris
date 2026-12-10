import { assert, choice, host, knownBug, test, type Choice } from "@anomaly/tear/mbt";
import { existsSync } from "node:fs";
import {
  type Context,
  Effect,
  Exit,
  Option,
  Predicate,
  Schema,
  Stream,
  SubscriptionRef,
} from "effect";
import { createGitHubFake } from "../../../scripts/lib/githubFake/index.ts";
import { testSealer } from "../secure/secure.testing.ts";
import { harness, signIn, until } from "./github.testing.ts";
import { GitHub } from "./index.ts";

const PULL = { repo: { owner: "acme", name: "widgets" }, number: 42 };

const ACCOUNT_ID = 1001;

const LOGIN = "mona";

const EIGHT_HOURS_MS = 8 * 60 * 60 * 1000;

const OAuthBody = Schema.Struct({
  access_token: Schema.optionalKey(Schema.String),
  refresh_token: Schema.optionalKey(Schema.String),
});

const decodeOAuthBody = Schema.decodeUnknownOption(Schema.fromJsonString(OAuthBody));

type Act =
  | { readonly op: "call" }
  | { readonly op: "advance" }
  | { readonly op: "expire" }
  | { readonly op: "restart" }
  | { readonly op: "reSignIn" }
  | { readonly op: "revoke" };

interface Reply {
  readonly op: Act["op"];
  readonly ok: boolean;
  readonly state: string | null;
}

interface Snap {
  readonly accountState: string | null;
  readonly maxConcurrentRefreshes: number;
  readonly voidedAccessServed: string | null;
  readonly voidedRefreshSent: string | null;
  readonly signedOutUnexpectedly: boolean;
  readonly staleOpenOverlap: boolean;
  readonly putSealOverlap: boolean;
  readonly heldOpen: boolean;
}

interface Gate {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
}

interface Tracker {
  revoked: boolean;
  generation: number;
  readonly activeAccess: Set<string>;
  deviceAccess: string | null;
  currentRefresh: string | null;
  readonly voidedAccess: Map<string, number>;
  readonly voidedRefresh: Set<string>;
  inFlightRefreshes: number;
  maxConcurrentRefreshes: number;
  voidedAccessServed: string | null;
  voidedRefreshSent: string | null;
  stepStartGen: number;
  openWaiter: Gate | null;
  openStartedAtGen: number;
  staleOpenOverlap: boolean;
  holdNextSeal: boolean;
  sealEntered: Gate | null;
  sealGate: Gate | null;
  sealStartedAtGen: number;
  putSealOverlap: boolean;
}

interface LiveApp extends Tracker {
  readonly fake: ReturnType<typeof createGitHubFake>;
  readonly cleanupSeed: () => void;
  live: ReturnType<typeof harness>;
  ctx: Context.Context<GitHub>;
  stopLive: () => Promise<void>;
  readonly syncClock: (ms: number) => void;
  readonly reopen: (holdOpen: boolean) => Promise<void>;
  readonly releaseOpen: () => Promise<void>;
  readonly releaseSeal: () => void;
}

const openLiveHarness = async (input: {
  readonly seedDir: string;
  readonly spiedFake: ReturnType<typeof createGitHubFake>;
  readonly sealer: ReturnType<typeof testSealer>;
}) => {
  const live = harness({ dir: input.seedDir, sharedFake: input.spiedFake, sealer: input.sealer });
  const ready = Promise.withResolvers<Context.Context<GitHub>>();
  const stop = Promise.withResolvers<void>();

  const done = live.run(
    Effect.gen(function* () {
      const ctx = yield* Effect.context<GitHub>();

      ready.resolve(ctx);
      yield* Effect.promise(() => stop.promise);
    })
  );

  const ctx = await ready.promise;

  const stopLive = async () => {
    stop.resolve();
    await done.catch(() => undefined);
  };

  return { live, ctx, stopLive };
};

const accountStateOf = async (ctx: Context.Context<GitHub>): Promise<string | null> => {
  const view = await Effect.runPromiseWith(ctx)(
    GitHub.use((gh) => SubscriptionRef.get(gh.accounts))
  );

  return view.accounts.find((a) => a.id === ACCOUNT_ID)?.state ?? null;
};

const nextPollEmission = (ctx: Context.Context<GitHub>): Promise<void> =>
  Effect.runPromiseWith(ctx)(
    GitHub.use((gh) =>
      SubscriptionRef.changes(gh.pulls).pipe(Stream.drop(1), Stream.runHead, Effect.asVoid)
    )
  );

const recordApiAuth = (tracker: Tracker, init: RequestInit) => {
  const auth = new Headers(init.headers).get("authorization") ?? "";
  const bearer = auth.replace(/^Bearer\s+/i, "");
  const voidedAt = tracker.voidedAccess.get(bearer);

  if (
    voidedAt !== undefined &&
    tracker.stepStartGen >= voidedAt &&
    tracker.voidedAccessServed === null
  ) {
    tracker.voidedAccessServed = bearer;
  }
};

const recordOAuthToken = (tracker: Tracker, text: string, isRefresh: boolean) => {
  const decoded = decodeOAuthBody(text);

  if (Option.isNone(decoded) || decoded.value.access_token === undefined) return;
  const nextGen = tracker.generation + 1;

  if (isRefresh) {
    for (const access of tracker.activeAccess) tracker.voidedAccess.set(access, nextGen);
    tracker.activeAccess.clear();

    if (tracker.currentRefresh !== null) tracker.voidedRefresh.add(tracker.currentRefresh);
  }

  tracker.generation = nextGen;
  tracker.activeAccess.add(decoded.value.access_token);

  if (!isRefresh) tracker.deviceAccess = decoded.value.access_token;
  tracker.currentRefresh = decoded.value.refresh_token ?? null;
};

const makeSpiedFetch = (
  tracker: Tracker,
  baseFake: ReturnType<typeof createGitHubFake>
): ReturnType<typeof createGitHubFake>["fetch"] => {
  return async (input: string, init?: RequestInit) => {
    const reqInit = init ?? {};
    const url = new URL(input);
    const body = Predicate.isString(reqInit.body) ? reqInit.body : "";
    const params = new URLSearchParams(body);
    const isOAuthToken = url.pathname === "/login/oauth/access_token";
    const isRefresh = isOAuthToken && params.get("grant_type") === "refresh_token";

    if (isRefresh) {
      const sentRefresh = params.get("refresh_token") ?? "";

      if (tracker.voidedRefresh.has(sentRefresh) && tracker.voidedRefreshSent === null) {
        tracker.voidedRefreshSent = sentRefresh;
      }

      tracker.inFlightRefreshes += 1;

      if (tracker.inFlightRefreshes > tracker.maxConcurrentRefreshes) {
        tracker.maxConcurrentRefreshes = tracker.inFlightRefreshes;
      }

      await Promise.resolve();
    } else if (!isOAuthToken) {
      recordApiAuth(tracker, reqInit);
    }

    try {
      const response = await baseFake.fetch(input, reqInit);

      if (!isOAuthToken) return response;
      const text = await response.text();

      recordOAuthToken(tracker, text, isRefresh);

      return new Response(text, { status: response.status, headers: response.headers });
    } finally {
      if (isRefresh) tracker.inFlightRefreshes -= 1;
    }
  };
};

const makeTracker = (): Tracker => ({
  revoked: false,
  generation: 0,
  activeAccess: new Set(),
  deviceAccess: null,
  currentRefresh: null,
  voidedAccess: new Map(),
  voidedRefresh: new Set(),
  inFlightRefreshes: 0,
  maxConcurrentRefreshes: 0,
  voidedAccessServed: null,
  voidedRefreshSent: null,
  stepStartGen: 0,
  openWaiter: null,
  openStartedAtGen: 0,
  staleOpenOverlap: false,
  holdNextSeal: false,
  sealEntered: null,
  sealGate: null,
  sealStartedAtGen: 0,
  putSealOverlap: false,
});

const createApp = async (): Promise<LiveApp> => {
  let clockMs = 0;
  const baseFake = createGitHubFake({ now: () => clockMs });
  const baseSealer = testSealer();
  const tracker = makeTracker();

  let holdNextOpen = false;
  let openEntered: Gate | null = null;

  const spiedFake: ReturnType<typeof createGitHubFake> = {
    ...baseFake,
    fetch: makeSpiedFetch(tracker, baseFake),
  };

  const sealer: ReturnType<typeof testSealer> = {
    ...baseSealer,
    seal: async (plain) => {
      if (
        tracker.holdNextSeal &&
        tracker.sealGate === null &&
        tracker.deviceAccess !== null &&
        plain.includes(tracker.deviceAccess)
      ) {
        tracker.holdNextSeal = false;
        const gate = Promise.withResolvers<void>();

        tracker.sealGate = gate;
        tracker.sealStartedAtGen = tracker.generation;
        tracker.sealEntered?.resolve();
        await gate.promise;

        if (tracker.generation > tracker.sealStartedAtGen) tracker.putSealOverlap = true;
      }

      return baseSealer.seal(plain);
    },
    open: async (sealed) => {
      if (holdNextOpen && tracker.openWaiter === null) {
        holdNextOpen = false;
        const gate = Promise.withResolvers<void>();

        tracker.openWaiter = gate;
        tracker.openStartedAtGen = tracker.generation;
        openEntered?.resolve();
        await gate.promise;

        if (tracker.generation > tracker.openStartedAtGen) tracker.staleOpenOverlap = true;
      }

      return baseSealer.open(sealed);
    },
  };

  const seed = harness({ sharedFake: spiedFake });

  await seed.run(
    Effect.gen(function* () {
      clockMs += 5000;
      yield* signIn(seed, LOGIN);
    })
  );

  const opened = await openLiveHarness({ seedDir: seed.dir, spiedFake, sealer });

  const releaseSeal = () => {
    if (tracker.sealGate === null) return;
    const gate = tracker.sealGate;

    tracker.sealGate = null;
    gate.resolve();
  };

  const app: LiveApp = Object.assign(tracker, {
    fake: baseFake,
    cleanupSeed: seed.cleanup,
    live: opened.live,
    ctx: opened.ctx,
    stopLive: opened.stopLive,
    syncClock: (ms: number) => {
      clockMs += ms;
    },
    releaseSeal,
    releaseOpen: async () => {
      if (tracker.openWaiter === null) return;
      const gate = tracker.openWaiter;

      tracker.openWaiter = null;
      const polled = nextPollEmission(app.ctx);

      gate.resolve();
      await polled;
    },
    reopen: async (holdOpen: boolean) => {
      releaseSeal();
      await app.releaseOpen();
      await app.stopLive();
      const canHold = holdOpen && existsSync(seed.tokenPath(ACCOUNT_ID));

      holdNextOpen = canHold;
      openEntered = canHold ? Promise.withResolvers<void>() : null;

      const next = await openLiveHarness({ seedDir: seed.dir, spiedFake, sealer });

      app.live = next.live;
      app.ctx = next.ctx;
      app.stopLive = next.stopLive;

      if (canHold && openEntered !== null) {
        await openEntered.promise;
        openEntered = null;
      } else {
        await nextPollEmission(app.ctx);
      }
    },
  });

  await nextPollEmission(app.ctx);

  return app;
};

const runReSignIn = async (app: LiveApp): Promise<Reply> => {
  await Effect.runPromiseWith(app.ctx)(
    Effect.gen(function* () {
      const gh = yield* GitHub;
      const started = yield* gh.startSignIn();

      app.fake.approveDevice(started.userCode, LOGIN);

      for (let attempt = 0; attempt < 4; attempt++) {
        yield* Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, 1)));
        const view = yield* SubscriptionRef.get(gh.accounts);

        if (view.signIn === null || view.signIn.state === "failed") return;

        if (app.sealGate !== null) break;
        app.syncClock(5000);
        yield* app.live.advance(5000);
      }

      yield* until(gh.accounts, (v) => v.signIn === null || v.signIn.state === "failed");
    })
  );
  app.revoked = false;

  return { op: "reSignIn", ok: true, state: await accountStateOf(app.ctx) };
};

const runAction = async (app: LiveApp, a: Act): Promise<Reply> => {
  if (a.op === "advance") {
    app.syncClock(EIGHT_HOURS_MS);
    await Effect.runPromiseWith(app.ctx)(app.live.advance(EIGHT_HOURS_MS));

    return { op: a.op, ok: true, state: await accountStateOf(app.ctx) };
  }

  if (a.op === "expire") {
    app.fake.expireAccessTokens();

    return { op: a.op, ok: true, state: await accountStateOf(app.ctx) };
  }

  if (a.op === "revoke") {
    app.fake.revoke(LOGIN);
    app.revoked = true;

    return { op: a.op, ok: true, state: await accountStateOf(app.ctx) };
  }

  if (a.op === "restart") {
    await app.releaseOpen();
    const state = await accountStateOf(app.ctx);

    await app.reopen(state === "ok");

    return { op: a.op, ok: true, state: await accountStateOf(app.ctx) };
  }

  if (a.op === "reSignIn") return runReSignIn(app);

  const exit = await Effect.runPromiseWith(app.ctx)(
    Effect.exit(GitHub.use((gh) => gh.searchReviewers(PULL, "")))
  );

  await app.releaseOpen();

  return { op: a.op, ok: Exit.isSuccess(exit), state: await accountStateOf(app.ctx) };
};

const credentialsHost = host<LiveApp, Act, Reply, Snap>({
  open: () => createApp(),
  act: (app, a) => {
    app.stepStartGen = app.generation;

    return runAction(app, a);
  },
  round: async (app, actions) => {
    app.stepStartGen = app.generation;
    const signInIndex = actions.findIndex((a) => a.op === "reSignIn");
    const hasCall = actions.some((a) => a.op === "call");

    if (signInIndex !== -1 && hasCall && actions.length === 2) {
      // Hold `reSignIn`'s `put()` mid-seal so the concurrent `call` races it without lock exclusion.
      app.holdNextSeal = true;
      app.sealEntered = Promise.withResolvers<void>();
      const signInPromise = runAction(app, actions[signInIndex]!);

      await Promise.race([app.sealEntered.promise, signInPromise]);
      app.holdNextSeal = false;
      app.sealEntered = null;

      const otherIndex = signInIndex === 0 ? 1 : 0;
      const otherReply = await runAction(app, actions[otherIndex]!);

      app.releaseSeal();
      const signInReply = await signInPromise;

      return signInIndex === 0 ? [signInReply, otherReply] : [otherReply, signInReply];
    }

    if (actions.some((a) => a.op === "restart" || a.op === "reSignIn")) {
      const replies: Array<Reply> = [];

      for (const a of actions) replies.push(await runAction(app, a));

      return replies;
    }

    return Promise.all(actions.map((a) => runAction(app, a)));
  },
  observe: async (app) => {
    const accountState = await accountStateOf(app.ctx);

    return {
      accountState,
      maxConcurrentRefreshes: app.maxConcurrentRefreshes,
      voidedAccessServed: app.voidedAccessServed,
      voidedRefreshSent: app.voidedRefreshSent,
      signedOutUnexpectedly: accountState === "signed-out" && !app.revoked,
      staleOpenOverlap: app.staleOpenOverlap,
      putSealOverlap: app.putSealOverlap,
      heldOpen: app.openWaiter !== null,
    };
  },
  close: async (app) => {
    app.releaseSeal();
    await app.releaseOpen();
    await app.stopLive();
    app.cleanupSeed();
  },
});

interface State {
  revoked: boolean;
}

export default test<Act, State, { credentials: typeof credentialsHost }>({
  id: "github-credentials",
  maxSteps: 10,
  concurrency: 2,
  hosts: { credentials: credentialsHost },
  state: () => ({ revoked: false }),
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.credentials;

    const out: Choice<Act>[] = [
      choice<Act>({ op: "call" }, 3),
      choice<Act>({ op: "expire" }, 2),
      choice<Act>({ op: "restart" }, 2),
      choice<Act>({ op: "reSignIn" }, 2),
    ];

    if (snap.heldOpen) out.push(choice<Act>({ op: "advance" }, 2));

    if (!w.state.revoked && snap.accountState === "ok") {
      out.push(choice<Act>({ op: "revoke" }, 1));
    }

    return out;
  },
  act(w, a) {
    if (a.op === "revoke") w.state.revoked = true;
    else if (a.op === "reSignIn") w.state.revoked = false;
    w.hosts.credentials.send(a);
  },
  check(w) {
    const snap = w.snapshots.credentials;

    if (
      snap.staleOpenOverlap &&
      (snap.voidedRefreshSent !== null ||
        snap.signedOutUnexpectedly ||
        snap.voidedAccessServed !== null)
    ) {
      knownBug("credentials-current-stale-cache", { issue: "ENG-1441" });
    }

    if (
      snap.putSealOverlap &&
      (snap.voidedAccessServed !== null ||
        snap.voidedRefreshSent !== null ||
        snap.signedOutUnexpectedly)
    ) {
      knownBug("credentials-put-unlocked", { issue: "ENG-1441" });
    }

    assert(
      snap.maxConcurrentRefreshes <= 1,
      "single-refresh-in-flight",
      `saw ${snap.maxConcurrentRefreshes} concurrent refreshes`
    );
    assert(
      snap.voidedAccessServed === null,
      "no-voided-access-token",
      `served voided access token ${snap.voidedAccessServed}`
    );
    assert(
      snap.voidedRefreshSent === null,
      "no-voided-refresh-token",
      `sent voided refresh token ${snap.voidedRefreshSent}`
    );
    assert(
      !snap.signedOutUnexpectedly,
      "only-github-refusal-signs-out",
      "account signed out without GitHub revoking its current pair"
    );
  },
});
