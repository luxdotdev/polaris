import { assert, choice, host, test, type Choice } from "@anomaly/tear/mbt";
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
  | { readonly op: "replace" }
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
  readonly replacedTokenServed: string | null;
  readonly signedOutUnexpectedly: boolean;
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
  /** Every access token GitHub issued, in order. */
  readonly issued: Set<string>;
  /** While a call is held across its account's replacement: the tokens issued before it. */
  heldCallTokens: ReadonlySet<string> | null;
  replacedTokenServed: string | null;
  holdNextSearch: boolean;
  /** Requests to the fake not yet answered. */
  inFlightRequests: number;
  searchEntered: Gate | null;
  searchGate: Gate | null;
  stepStartGen: number;
  openWaiter: Gate | null;
  holdNextSeal: boolean;
  sealEntered: Gate | null;
  sealGate: Gate | null;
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

const bearerOf = (init: RequestInit) =>
  (new Headers(init.headers).get("authorization") ?? "").replace(/^Bearer\s+/i, "");

const isSearch = (init: RequestInit) =>
  Predicate.isString(init.body) && init.body.includes('"operationName":"ReviewerSearch"');

/** The held call's retry must carry a token of the account it started with. */
const recordHeldCall = (tracker: Tracker, init: RequestInit) => {
  const bearer = bearerOf(init);

  if (
    tracker.heldCallTokens !== null &&
    isSearch(init) &&
    !tracker.heldCallTokens.has(bearer) &&
    tracker.replacedTokenServed === null
  ) {
    tracker.replacedTokenServed = bearer;
  }
};

/** Holds the next reviewer search until the replace action releases it. */
const holdSearch = async (tracker: Tracker, init: RequestInit) => {
  if (!tracker.holdNextSearch || !isSearch(init)) return;
  tracker.holdNextSearch = false;
  const gate = Promise.withResolvers<void>();

  tracker.searchGate = gate;
  tracker.searchEntered?.resolve();
  await gate.promise;
};

const recordApiAuth = (tracker: Tracker, init: RequestInit) => {
  const bearer = bearerOf(init);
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
  tracker.issued.add(decoded.value.access_token);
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

    tracker.inFlightRequests += 1;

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
      recordHeldCall(tracker, reqInit);
      await holdSearch(tracker, reqInit);
      recordApiAuth(tracker, reqInit);
    }

    try {
      const response = await baseFake.fetch(input, reqInit);

      if (!isOAuthToken) return response;
      const text = await response.text();

      recordOAuthToken(tracker, text, isRefresh);

      return new Response(text, { status: response.status, headers: response.headers });
    } finally {
      tracker.inFlightRequests -= 1;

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
  issued: new Set(),
  heldCallTokens: null,
  replacedTokenServed: null,
  holdNextSearch: false,
  inFlightRequests: 0,
  searchEntered: null,
  searchGate: null,
  stepStartGen: 0,
  openWaiter: null,
  holdNextSeal: false,
  sealEntered: null,
  sealGate: null,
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
        tracker.sealEntered?.resolve();
        await gate.promise;
      }

      return baseSealer.seal(plain);
    },
    open: async (sealed) => {
      if (holdNextOpen && tracker.openWaiter === null) {
        holdNextOpen = false;
        const gate = Promise.withResolvers<void>();

        tracker.openWaiter = gate;
        openEntered?.resolve();
        await gate.promise;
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

      yield* app.live.asleep((ms) => ms === 5000);
      app.syncClock(5000);
      yield* app.live.advance(5000);
      yield* until(gh.accounts, (v) => v.signIn === null || v.signIn.state === "failed");
    })
  );
  app.revoked = false;

  return { op: "reSignIn", ok: true, state: await accountStateOf(app.ctx) };
};

/** A turn of the event loop: a poked poll loop wakes within one, and then is no longer at rest. */
const turn = () => new Promise<void>((resolve) => void setImmediate(resolve));

/** The poll loop waits for its next poll, or is stopped at a token read the model holds. */
const loopAtRest = (app: LiveApp) =>
  app.openWaiter !== null || app.live.sleeping().includes(60_000);

/** Waits until the polls a sign-in and a removal poked have finished, and their saves with them. */
const settled = async (app: LiveApp) => {
  for (let quiet = 0; quiet < 3;) {
    await turn();
    quiet = app.inFlightRequests === 0 && loopAtRest(app) ? quiet + 1 : 0;
  }
};

const releaseSearch = (app: LiveApp) => {
  const gate = app.searchGate;

  app.searchGate = null;
  gate?.resolve();
};

/**
 * A reviewer search held open while its account is removed and signed in again under the
 * same id; GitHub then answers the held request 401 (V-239).
 */
const runReplace = async (app: LiveApp): Promise<Reply> => {
  app.holdNextSearch = true;
  app.searchEntered = Promise.withResolvers<void>();

  const call = Effect.runPromiseWith(app.ctx)(
    Effect.exit(GitHub.use((gh) => gh.searchReviewers(PULL, "")))
  );

  await Promise.race([app.searchEntered.promise, call]);
  app.holdNextSearch = false;
  app.searchEntered = null;

  if (app.searchGate !== null) {
    app.heldCallTokens = new Set(app.issued);
    await Effect.runPromiseWith(app.ctx)(GitHub.use((gh) => gh.removeAccount(ACCOUNT_ID)));
    app.fake.expireAccessTokens();
    await runReSignIn(app);
    releaseSearch(app);
  }

  await call;
  await app.releaseOpen();
  await settled(app);
  app.heldCallTokens = null;

  return { op: "replace", ok: true, state: await accountStateOf(app.ctx) };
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

  if (a.op === "replace") return runReplace(app);

  const exit = await Effect.runPromiseWith(app.ctx)(
    Effect.exit(GitHub.use((gh) => gh.searchReviewers(PULL, "")))
  );

  await app.releaseOpen();

  return { op: a.op, ok: Exit.isSuccess(exit), state: await accountStateOf(app.ctx) };
};

const roundOf = async (app: LiveApp, actions: ReadonlyArray<Act>): Promise<Array<Reply>> => {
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

  if (actions.some((a) => a.op === "restart" || a.op === "reSignIn" || a.op === "replace")) {
    const replies: Array<Reply> = [];

    for (const a of actions) replies.push(await runAction(app, a));

    return replies;
  }

  return Promise.all(actions.map((a) => runAction(app, a)));
};

/** A step ends once the polls it set off are answered, so none spills into the next. */
const settledAfter = async <A>(app: LiveApp, step: Promise<A>) => {
  const result = await step;

  await settled(app);

  return result;
};

const credentialsHost = host<LiveApp, Act, Reply, Snap>({
  open: () => createApp(),
  act: (app, a) => {
    app.stepStartGen = app.generation;

    return settledAfter(app, runAction(app, a));
  },
  round: (app, actions) => settledAfter(app, roundOf(app, actions)),
  observe: async (app) => {
    const accountState = await accountStateOf(app.ctx);

    return {
      accountState,
      maxConcurrentRefreshes: app.maxConcurrentRefreshes,
      voidedAccessServed: app.voidedAccessServed,
      voidedRefreshSent: app.voidedRefreshSent,
      replacedTokenServed: app.replacedTokenServed,
      signedOutUnexpectedly: accountState === "signed-out" && !app.revoked,
      heldOpen: app.openWaiter !== null,
    };
  },
  close: async (app) => {
    releaseSearch(app);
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
      choice<Act>({ op: "replace" }, 2),
    ];

    if (snap.heldOpen) out.push(choice<Act>({ op: "advance" }, 2));

    if (!w.state.revoked && snap.accountState === "ok") {
      out.push(choice<Act>({ op: "revoke" }, 1));
    }

    return out;
  },
  act(w, a) {
    if (a.op === "revoke") w.state.revoked = true;
    else if (a.op === "reSignIn" || a.op === "replace") w.state.revoked = false;
    w.hosts.credentials.send(a);
  },
  check(w) {
    const snap = w.snapshots.credentials;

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
      snap.replacedTokenServed === null,
      "held-call-keeps-its-account",
      `a call held across its account's replacement retried with ${snap.replacedTokenServed}`
    );
    assert(
      !snap.signedOutUnexpectedly,
      "only-github-refusal-signs-out",
      "account signed out without GitHub revoking its current pair"
    );
  },
});
