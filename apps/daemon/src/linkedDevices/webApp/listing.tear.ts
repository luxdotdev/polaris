import { choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import { Clock, Effect, Exit, Scope } from "effect";
import { TestClock } from "effect/testing";
import { listingFixture, settle } from "./listing.testing.ts";

type Action =
  | "switch"
  | "disable-offline"
  | "enable-offline"
  | "enable"
  | "change-relay"
  | "recover";

interface Snapshot {
  active: string | null;
  listed: string | null;
  puts: number;
  posts: number;
}

const open = async () => {
  const scope = Scope.makeUnsafe();
  const clock = Effect.runSync(TestClock.make().pipe(Scope.provide(scope)));
  const { db, build, enable, state, calls, listings, puts } = listingFixture();

  const run = <A, E>(effect: Effect.Effect<A, E>) =>
    Effect.runPromise(effect.pipe(Effect.provideService(Clock.Clock, clock)));

  const route = await run(build.pipe(Scope.provide(scope)));
  await run(enable(route, "one"));

  const step = Effect.fnUntraced(function* (action: Action) {
    const current = (yield* route.status).account?.login;

    switch (action) {
      case "change-relay":
        state.relay = `wss://relay-${puts.length}.test`;
        state.put = 503;
        yield* route.relayChanged;
        break;
      case "switch":
        state.failSecret = true;
        yield* enable(route, current === "one" ? "two" : "one");
        break;
      case "disable-offline":
        state.remove = 503;
        yield* route.disable;
        break;
      case "enable-offline":
        yield* Effect.flip(enable(route, "one"));
        break;
      case "enable":
        state.remove = 204;
        yield* enable(route, "one");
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
    snapshot: (): Snapshot => ({
      active: Effect.runSync(route.status).account?.login ?? null,
      listed: [...listings.keys()].join(",") || null,
      puts: puts.length,
      posts: calls.filter((call) => call.startsWith("POST")).length,
    }),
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

interface State extends Snapshot {
  needsPut: boolean;
}

export default test<Action, State, { route: typeof route }>({
  id: "web-app-listing-reconciliation",
  maxSteps: 12,
  hosts: { route },
  state: () => ({ active: "one", listed: "one", puts: 0, posts: 1, needsPut: false }),
  choices({ state }): Choice<Action>[] {
    if (state.active)
      return [
        choice<Action>("switch"),
        choice<Action>("disable-offline"),
        choice<Action>("change-relay", 2),
        choice<Action>("recover"),
      ];
    const choices = [choice<Action>("enable"), choice<Action>("recover")];

    if (state.listed) choices.push(choice<Action>("enable-offline"));

    return choices;
  },
  act(w, action) {
    const state = w.state;

    switch (action) {
      case "change-relay":
        state.needsPut = true;
        state.puts++;
        break;
      case "switch":
      case "enable":
        state.active = state.active === "one" ? "two" : "one";
        state.listed = state.active;
        state.posts++;
        state.needsPut = false;
        break;
      case "disable-offline":
        state.active = null;
        state.needsPut = false;
        break;
      case "recover":
        if (state.needsPut) state.puts++;
        state.needsPut = false;
        state.listed = state.active;
        break;
      case "enable-offline":
        break;
    }

    w.hosts.route.send(action);
  },
  check(w) {
    const { active, listed, puts, posts } = w.state;
    expect(w.snapshots.route, "only-current-work-survives-or-retries").toEqual({
      active,
      listed,
      puts,
      posts,
    });
  },
});
