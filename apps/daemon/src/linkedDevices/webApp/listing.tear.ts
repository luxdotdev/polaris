import { choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import { Clock, Effect, Exit, Scope } from "effect";
import { TestClock } from "effect/testing";
import { listingFixture, settle } from "./listing.testing.ts";

type Action =
  | "switch"
  | "disable-offline"
  | "enable-offline"
  | "enable"
  | "enable-across-relay"
  | "enable-across-outage"
  | "change-relay"
  | "recover";

interface Snapshot {
  active: string | null;
  listed: string | null;
  puts: number;
  posts: number;
  stale: boolean;
}

const open = async () => {
  const scope = Scope.makeUnsafe();
  const clock = Effect.runSync(TestClock.make().pipe(Scope.provide(scope)));
  const { db, build, enable, state, calls, listings, puts } = listingFixture();

  const run = <A, E>(effect: Effect.Effect<A, E>) =>
    Effect.runPromise(effect.pipe(Effect.provideService(Clock.Clock, clock)));

  const route = await run(build.pipe(Scope.provide(scope)));
  await run(enable(route, "one").pipe(Effect.andThen(settle)));

  const changeRelay = Effect.gen(function* () {
    state.relay = `wss://relay-${puts.length}.test`;
    yield* route.relayChanged;
    yield* settle;
  });

  const step = Effect.fnUntraced(function* (action: Action) {
    const current = (yield* route.status).account?.login;

    switch (action) {
      case "change-relay":
        state.put = 503;
        yield* changeRelay;
        break;
      case "switch":
      case "enable":
      case "enable-across-relay":
      case "enable-across-outage": {
        state.remove = 204;
        state.put = action === "enable-across-outage" ? 503 : 204;

        if (action === "switch") state.failSecret = true;
        const afterPrepare = action === "switch" || action === "enable" ? Effect.void : changeRelay;
        yield* enable(route, current === "one" ? "two" : "one", afterPrepare);
        break;
      }

      case "disable-offline":
        state.remove = 503;
        yield* route.disable;
        break;
      case "enable-offline":
        yield* Effect.flip(enable(route, "one"));
        break;
      case "recover":
        state.remove = 204;
        state.put = 204;
        state.failSecret = false;
        yield* clock.adjust(60000);
        break;
    }

    yield* settle;
  });

  return {
    step: (action: Action) => run(step(action)),
    snapshot: (): Snapshot => {
      const active = Effect.runSync(route.status).account?.login ?? null;

      return {
        active,
        listed: [...listings.keys()].join(",") || null,
        puts: puts.length,
        posts: calls.filter((call) => call.startsWith("POST")).length,
        stale: active !== null && listings.get(active)?.relay !== state.relay,
      };
    },
    async close() {
      await run(Scope.close(scope, Exit.void));
      db.close();
    },
  };
};

const route = host<Awaited<ReturnType<typeof open>>, Action, void, Snapshot>({
  open,
  act: (app, action) => app.step(action),
  observe: (app) => app.snapshot(),
  close: (app) => app.close(),
});

export default test<Action, Snapshot, { route: typeof route }>({
  id: "web-app-listing-reconciliation",
  maxSteps: 12,
  hosts: { route },
  state: () => ({ active: "one", listed: "one", puts: 1, posts: 1, stale: false }),
  choices({ state }): Choice<Action>[] {
    const choices = [
      choice<Action>("enable-across-relay"),
      choice<Action>("enable-across-outage"),
      choice<Action>("recover"),
    ];

    if (state.active)
      return [
        ...choices,
        choice<Action>("switch"),
        choice<Action>("disable-offline"),
        choice<Action>("change-relay", 2),
      ];
    choices.push(choice<Action>("enable"));

    if (state.listed) choices.push(choice<Action>("enable-offline"));

    return choices;
  },
  act(w, action) {
    const state = w.state;

    switch (action) {
      case "change-relay":
        state.stale = true;
        state.puts++;
        break;
      case "switch":
      case "enable":
      case "enable-across-relay":
      case "enable-across-outage":
        // A relay change also updates the previous Account if it's still bound during prepare.
        if (state.active && action !== "switch") state.puts++;
        state.puts++;
        state.active = state.active === "one" ? "two" : "one";
        state.listed = state.active;
        state.posts++;
        state.stale = action === "enable-across-outage";
        break;
      case "disable-offline":
        state.active = null;
        state.stale = false;
        break;
      case "recover":
        if (state.stale) state.puts++;
        state.stale = false;
        state.listed = state.active;
        break;
      case "enable-offline":
        break;
    }

    w.hosts.route.send(action);
  },
  check(w) {
    expect(w.snapshots.route, "only-current-work-survives-or-retries").toEqual({ ...w.state });
  },
});
