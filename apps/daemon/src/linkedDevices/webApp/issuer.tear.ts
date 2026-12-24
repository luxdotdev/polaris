import { choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import { Redacted } from "effect";
import { watchIssuer } from "./issuer.ts";

type Action =
  | "deliver"
  | "disable"
  | "rebind"
  | "disable-during-read"
  | "gone"
  | "rebind-before-gone";

// The previous Account Server can finish its response even after the Host aborted the long-poll.
const fixture = () => {
  let generation = 0;
  const applied: string[] = [];
  let current: AbortController | undefined;

  const step = async (action: Action) => {
    current?.abort();
    const number = ++generation;
    const controller = new AbortController();
    current = controller;
    const answer = Promise.withResolvers<void>();
    const delivered = Promise.withResolvers<void>();

    const replace = action === "rebind" || action === "rebind-before-gone";

    const start = (signal: AbortSignal, id: number) => {
      watchIssuer(
        {
          issuer: "https://issuer.test",
          hostId: "host",
          capability: Redacted.make("test"),
          request: async () => {
            await answer.promise;

            if (id > 0 && (action === "gone" || action === "rebind-before-gone"))
              return new Response(null, { status: 401 });

            return Response.json({ browsers: [], passkeys: [] });
          },
        },
        signal,
        () => {
          applied.push(`feed:${id}`);
          delivered.resolve();
        },
        () => applied.push(`gone:${id}`),
        () => applied.push(`lapsed:${id}`)
      );
    };

    start(controller.signal, number);

    if (action === "disable" || replace) controller.abort();

    if (replace) {
      current = new AbortController();
      start(current.signal, -number);
    }

    answer.resolve();

    if (action === "disable-during-read") {
      await Promise.resolve();
      controller.abort();
    }

    if (action === "deliver" || replace) await delivered.promise;
    await new Promise<void>(function settle(resolve) {
      setImmediate(resolve);
    });
    current.abort();

    return number;
  };

  return { step, applied };
};

const feed = host<ReturnType<typeof fixture>, Action, number, string[]>({
  open: fixture,
  act: (app, action) => app.step(action),
  observe: (app) => [...app.applied],
});

export default test<Action, { applied: string[]; generation: number }, { feed: typeof feed }>({
  id: "web-app-feed-fence",
  maxSteps: 8,
  hosts: { feed },
  state: () => ({ applied: [], generation: 0 }),
  choices(): Choice<Action>[] {
    return [
      choice<Action>("deliver"),
      choice<Action>("gone"),
      choice<Action>("rebind-before-gone"),
      choice<Action>("disable"),
      choice<Action>("rebind"),
      choice<Action>("disable-during-read"),
    ];
  },
  act(w, action) {
    const id = ++w.state.generation;

    if (action === "deliver") w.state.applied.push(`feed:${id}`);

    if (action === "gone") w.state.applied.push(`gone:${id}`);

    if (action === "rebind" || action === "rebind-before-gone") w.state.applied.push(`feed:${-id}`);
    w.hosts.feed.send(action);
  },
  check(w) {
    expect(w.snapshots.feed, "only-the-current-binding-updates-peers").toEqual([
      ...w.state.applied,
    ]);
  },
});
