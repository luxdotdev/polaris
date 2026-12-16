import { choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import { type Context, Effect, Predicate } from "effect";
import { harness, signIn } from "./github.testing.ts";
import { GitHub } from "./index.ts";

const PULL = { repo: { owner: "acme", name: "widgets" }, number: 42 };

const PULL_ID = "PR_kwDOacme42";

const PATH = "src/webhooks/deliver.ts";

const REMOTE_KEY = `${PULL_ID}:mona:${PATH}`;

/** A routing probe or a Viewed mutation, stopped before it reaches the fake. */
interface Gate {
  readonly kind: "probe" | "mark";
  readonly release: () => void;
}

/** A Viewed mutation the fake applied: its wish, the clicks made when it went out, pushes by then. */
interface Applied {
  readonly wish: boolean;
  readonly afterClicks: number;
  readonly pushes: number;
}

interface ViewedApp {
  readonly live: ReturnType<typeof harness>;
  readonly ctx: Context.Context<GitHub>;
  readonly stop: () => Promise<void>;
  readonly gates: Gate[];
  readonly applied: Applied[];
  readonly wishes: boolean[];
  settled: number;
  pushes: number;
  violation: string | null;
}

type Act =
  | { readonly op: "click"; readonly viewed: boolean }
  | { readonly op: "release"; readonly index: number }
  | { readonly op: "dismiss" };

interface Snap {
  readonly gates: number;
  readonly clicks: number;
  readonly settled: number;
  readonly violation: string | null;
  /** Once every click is acked: the last applied mutation carries the last click's wish. */
  readonly latestWishSent: boolean | null;
}

const stateOf = (wish: boolean) => (wish ? "VIEWED" : "UNVIEWED");

const remote = (app: ViewedApp) => app.live.fake.world.viewed.get(REMOTE_KEY) ?? "UNVIEWED";

/** Lets fibers and the fake run until nothing changes for a few turns of the event loop. */
const quiet = async (app: ViewedApp) => {
  let last = "";

  for (let stable = 0; stable < 5;) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    const now = `${app.gates.length}:${app.settled}:${app.applied.length}`;

    stable = now === last ? stable + 1 : 0;
    last = now;
  }
};

/**
 * An ack follows a mutation issued after its click and carrying the latest wish then; GitHub holds
 * that wish at the ack unless a push dismissed it after GitHub applied it.
 */
const checkAck = (app: ViewedApp, click: number) => {
  const last = app.applied.at(-1);

  if (app.violation !== null) return;

  if (last === undefined || last.afterClicks < click) {
    app.violation = `click ${click} acked without a mutation issued after it`;
  } else if (last.wish !== app.wishes[last.afterClicks - 1]) {
    app.violation = `click ${click} acked from a mutation carrying a superseded wish`;
  } else if (last.pushes === app.pushes && remote(app) !== stateOf(last.wish)) {
    app.violation = `click ${click} acked while GitHub holds ${remote(app)}`;
  }
};

type Tracker = Omit<ViewedApp, "live" | "ctx" | "stop">;

const gatedFetch = (app: Tracker, fake: ReturnType<typeof harness>["fake"]) => {
  const fetch = fake.fetch;

  return async (url: string, init?: RequestInit) => {
    const body = Predicate.isString(init?.body) ? init.body : "";

    const kind = body.includes("ProbeRepo")
      ? "probe"
      : body.includes("FileAsViewed")
        ? "mark"
        : null;

    if (kind === null) return fetch(url, init);

    const afterClicks = app.wishes.length;
    const gate = Promise.withResolvers<void>();

    app.gates.push({ kind, release: gate.resolve });
    await gate.promise;

    const response = await fetch(url, init);

    if (kind === "mark")
      app.applied.push({ wish: !body.includes("Unmark"), afterClicks, pushes: app.pushes });

    return response;
  };
};

const viewed = host<ViewedApp, Act, null, Snap>({
  async open() {
    const live = harness();
    const ready = Promise.withResolvers<Context.Context<GitHub>>();
    const stopped = Promise.withResolvers<void>();

    const parts: Tracker = {
      gates: [],
      applied: [],
      wishes: [],
      settled: 0,
      pushes: 0,
      violation: null,
    };

    live.fake.fetch = gatedFetch(parts, live.fake);

    const done = live.run(
      Effect.gen(function* () {
        yield* signIn(live, "mona");
        ready.resolve(yield* Effect.context<GitHub>());
        yield* Effect.promise(() => stopped.promise);
      })
    );

    const stop = async () => {
      stopped.resolve();
      await done.catch(() => undefined);
    };

    return { ...parts, live, ctx: await ready.promise, stop };
  },
  async act(app, a) {
    if (a.op === "click") {
      app.wishes.push(a.viewed);
      const click = app.wishes.length;

      void Effect.runPromiseWith(app.ctx)(
        GitHub.use((gh) =>
          gh.setViewed({ pull: PULL, pullId: PULL_ID, path: PATH, viewed: a.viewed })
        )
      ).then(
        () => {
          app.settled += 1;
          checkAck(app, click);
        },
        () => {
          app.settled += 1;
        }
      );
    } else if (a.op === "dismiss") {
      app.pushes += 1;
      app.live.fake.push("acme/widgets", 42);
    } else {
      app.gates.splice(a.index, 1)[0]?.release();
    }

    await quiet(app);

    return null;
  },
  observe(app) {
    const last = app.applied.at(-1);
    const all = app.settled === app.wishes.length && app.wishes.length > 0;

    return {
      gates: app.gates.length,
      clicks: app.wishes.length,
      settled: app.settled,
      violation: app.violation,
      latestWishSent: all && last !== undefined ? last.wish === app.wishes.at(-1) : null,
    };
  },
  async close(app) {
    while (app.gates.length > 0) {
      for (const gate of app.gates.splice(0)) gate.release();
      await quiet(app);
    }

    await app.stop();
    app.live.cleanup();
  },
});

export default test<Act, undefined, { viewed: typeof viewed }>({
  id: "github-viewed-marks",
  maxSteps: 14,
  hosts: { viewed },
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.viewed;

    const out: Choice<Act>[] = [
      choice<Act>({ op: "click", viewed: true }, 3),
      choice<Act>({ op: "click", viewed: false }, 2),
      choice<Act>({ op: "dismiss" }, 2),
    ];

    for (let index = 0; index < snap.gates; index++)
      out.push(choice<Act>({ op: "release", index }, 3));

    return out;
  },
  act(w, a) {
    w.hosts.viewed.send(a);
  },
  check(w) {
    const snap = w.snapshots.viewed;

    expect(snap.violation, "ack-follows-a-mutation-github-holds").toEqual(null);

    if (snap.latestWishSent !== null)
      expect(snap.latestWishSent, "quiet-ends-at-latest-wish").toEqual(true);
  },
});
