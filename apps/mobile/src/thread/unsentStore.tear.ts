/**
 * A fork's lost first prompt kept on the phone (ENG-1798) under interleavings: its thread opening and
 * closing, the Host's Turn showing before or after the phone's store answers, and app restarts.
 */
import { assert, choice, type Choice, host, test } from "@anomaly/tear/mbt";
import { Command, CommandId } from "@polaris/protocol";
import type { ThreadController } from "./controller.ts";
import { sessionId } from "./daemon.testing.ts";
import { Handoff } from "./handoff.ts";
// oxlint-disable-next-line anti-slop-effect/no-service-constructor-imports -- the registry is a plain object, with no Layer.
import { makeThreadRegistry, type ThreadLease, type ThreadRegistry } from "./threads.ts";
import { unsentStore } from "./unsentStore.ts";

const KEY = "attic\u0000fork";

const COMMAND = Command.cases.SendTurn.make({ sessionId, prompt: "run it", attachments: [] });

const PROMPT = Handoff.LostSend({
  text: "run it",
  attachments: [],
  command: COMMAND,
  commandId: CommandId.make("c1"),
});

const OPS = ["hand", "open", "leave", "feed", "store", "restart"] as const;

type Op = (typeof OPS)[number];

/** A thread as the registry sees it: the sends it lists, until the feed shows their Turn. */
const fakeThread = (applied: () => boolean) => {
  const listeners = new Set<() => void>();
  let sends: ReadonlyArray<{ readonly command: Command }> = [];
  let caughtUp = false;

  const settle = () => {
    if (caughtUp && applied()) sends = [];
    listeners.forEach((listener) => listener());
  };

  const parts: Partial<ThreadController> = {
    // SAFETY: the registry reads only `sends`, and of each only its command.
    get: () => ({ sends }) as ReturnType<ThreadController["get"]>,
    subscribe: (listener) => {
      listeners.add(listener);

      return () => listeners.delete(listener);
    },
    receive: Handoff.$match({
      LostSend: ({ command }) => {
        sends = [...sends, { command }];
        settle();
      },
      Notice: () => settle(),
    }),
    busy: () => false,
    dispose: () => listeners.clear(),
  };

  return {
    // SAFETY: the registry calls only the parts above.
    controller: parts as ThreadController,
    catchUp: () => {
      caughtUp = true;
      settle();
    },
  };
};

interface App {
  /** What is on the phone; the only thing a restart keeps. */
  readonly disk: Map<string, string>;
  /** Store calls the phone hasn't answered yet, oldest first. */
  calls: Array<() => void>;
  registry: ThreadRegistry;
  lease: ThreadLease | null;
  thread: ReturnType<typeof fakeThread> | null;
  /** The Host ran the prompt before its answer was lost. */
  readonly applied: boolean;
  handed: boolean;
  /** `hand` said the phone keeps it, so New session dropped its own draft. */
  kept: boolean;
  /** A thread showed the prompt's Turn. */
  landed: boolean;
}

interface Snap {
  readonly calls: number;
  readonly open: boolean;
  readonly shown: number;
  readonly onDisk: number;
  readonly applied: boolean;
  readonly handed: boolean;
  readonly kept: boolean;
  readonly landed: boolean;
}

const settled = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

const launch = (app: Pick<App, "disk" | "calls">) => {
  // This launch's calls: a restart drops the ones it left unanswered.
  const { calls, disk } = app;

  const answer = <A>(run: () => A) =>
    new Promise<A>((resolve) => void calls.push(() => resolve(run())));

  return makeThreadRegistry(
    unsentStore(async () => ({
      getItemAsync: (key) => answer(() => disk.get(key) ?? null),
      setItemAsync: (key, text) => answer(() => void disk.set(key, text)),
      deleteItemAsync: (key) => answer(() => void disk.delete(key)),
    }))
  );
};

const RUN: Readonly<Record<Op, (app: App) => void>> = {
  hand: (app) => {
    app.handed = true;
    void app.registry.hand(KEY, PROMPT).then((kept) => {
      app.kept = kept;
    });
  },
  open: (app) => {
    const thread = fakeThread(() => app.applied);

    app.lease = app.registry.acquire(KEY, () => thread.controller);
    app.thread = thread;
  },
  leave: (app) => {
    app.lease?.release();
    app.lease = null;
    app.thread = null;
  },
  feed: (app) => {
    app.thread?.catchUp();

    if (app.applied) app.landed = true;
  },
  store: (app) => app.calls.shift()?.(),
  restart: (app) => {
    app.calls = [];
    app.lease = null;
    app.thread = null;
    app.registry = launch(app);
  },
};

const phoneWhere = (applied: boolean) =>
  host<App, Op, null, Snap>({
    open: () => {
      const disk = new Map<string, string>();
      const calls: App["calls"] = [];

      return {
        disk,
        calls,
        registry: launch({ disk, calls }),
        lease: null,
        thread: null,
        applied,
        handed: false,
        kept: false,
        landed: false,
      };
    },
    act: async (app, op) => {
      RUN[op](app);
      await settled();

      return null;
    },
    observe: (app) => ({
      calls: app.calls.length,
      open: app.lease !== null,
      shown: app.lease?.controller.get().sends.length ?? 0,
      onDisk: app.disk.size,
      applied: app.applied,
      handed: app.handed,
      kept: app.kept,
      landed: app.landed,
    }),
    close: () => undefined,
  });

const hosts = { ran: phoneWhere(true), never: phoneWhere(false) };

type On = keyof typeof hosts;

interface Act {
  readonly on: On;
  readonly op: Op;
}

const NAMES: ReadonlyArray<On> = ["ran", "never"];

const possible = (s: Snap): Readonly<Record<Op, boolean>> => ({
  hand: !s.handed,
  open: !s.open,
  leave: s.open,
  feed: s.open,
  store: s.calls > 0,
  restart: s.handed,
});

export default test<Act, undefined, typeof hosts>({
  id: "mobile-unsent-store",
  maxSteps: 24,
  hosts,
  choices(w): Choice<Act>[] {
    return NAMES.flatMap((on) => {
      const can = possible(w.snapshots[on]);

      return OPS.flatMap((op) =>
        can[op] ? [choice<Act>({ on, op }, op === "store" ? 4 : 1)] : []
      );
    });
  },
  act(w, { on, op }) {
    w.hosts[on].send(op);
  },
  check(w) {
    for (const on of NAMES) {
      const s = w.snapshots[on];
      const seen = JSON.stringify(s);

      assert(s.shown <= 1, "the-prompt-shows-once", seen);

      if (s.calls > 0) continue;
      assert(
        !(s.kept && s.open && !s.landed) || s.shown === 1,
        "a-kept-prompt-shows-in-its-open-thread",
        seen
      );
      assert(!(s.kept && !s.landed) || s.onDisk === 1, "kept-until-its-turn-shows", seen);
      // Landed with the thread still open: nothing is left to come back after a restart.
      assert(
        !(s.landed && s.open && s.shown === 0) || s.onDisk === 0,
        "a-landed-prompt-is-forgotten",
        seen
      );
    }
  },
});
