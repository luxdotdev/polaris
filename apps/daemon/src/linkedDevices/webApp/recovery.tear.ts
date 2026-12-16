import { choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import { Effect, Exit, Redacted, Scope } from "effect";
import { listingFixture } from "./listing.testing.ts";

type Action = "approve" | "expired" | "disable" | "switch" | "restart";

// A delayed issuer can return a challenge even after the original binding was cancelled.
const open = async () => {
  const scope = Scope.makeUnsafe();
  let lookup = Promise.withResolvers<void>();
  let answer = Promise.withResolvers<Response>();
  let signed = 0;

  const { db, build, enable } = listingFixture(async (url) => {
    if (url.endsWith("/approve")) {
      signed++;

      return new Response(null, { status: 204 });
    }

    lookup.resolve();

    return answer.promise;
  });

  const route = await Effect.runPromise(build.pipe(Scope.provide(scope)));
  let login = "one";
  await Effect.runPromise(enable(route, login));

  const step = async (action: Action) => {
    lookup = Promise.withResolvers<void>();
    answer = Promise.withResolvers<Response>();
    const pending = Effect.runPromiseExit(route.approveRecovery(Redacted.make("0123456789")));
    await lookup.promise;

    if (action === "disable") await Effect.runPromise(route.disable);

    if (action === "restart") await Effect.runPromise(route.relayChanged);

    if (action === "switch") {
      login = login === "one" ? "two" : "one";
      await Effect.runPromise(enable(route, login));
    }

    answer.resolve(
      Response.json({
        challenge: "A".repeat(43),
        exp: Math.floor(Date.now() / 1000) + (action === "expired" ? -10 : 300),
      })
    );
    await pending;

    if (action === "disable") await Effect.runPromise(enable(route, login));
  };

  return {
    step,
    signed: () => signed,
    async close() {
      await Effect.runPromise(Scope.close(scope, Exit.void));
      db.close();
    },
  };
};

const route = host<Awaited<ReturnType<typeof open>>, Action, void, number>({
  open,
  act: (app, action) => app.step(action),
  observe: (app) => app.signed(),
  close: (app) => app.close(),
});

export default test<Action, { approvals: number }, { route: typeof route }>({
  id: "web-app-recovery-fence",
  maxSteps: 6,
  hosts: { route },
  state: () => ({ approvals: 0 }),
  choices(): Choice<Action>[] {
    return [
      choice<Action>("approve"),
      choice<Action>("expired"),
      choice<Action>("disable"),
      choice<Action>("switch"),
      choice<Action>("restart"),
    ];
  },
  act(w, action) {
    if (action === "approve") w.state.approvals++;
    w.hosts.route.send(action);
  },
  check(w) {
    expect(w.snapshots.route, "only-a-current-binding-signs-an-unexpired-challenge").toEqual(
      w.state.approvals
    );
  },
});
