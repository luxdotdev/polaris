/**
 * Interleaving model (ADR 0143) for one Host's resources (13-9): reads (the feed moved) and
 * mutations, taken or refused, share one slot, with replies in any order. A fake Host applies each
 * mutation it takes as it is sent and answers each read with what it held when asked.
 */
import { HostId } from "@polaris/protocol";
import { assert, choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import {
  createLatest,
  feedEnd,
  type FeedState,
  feedStart,
  feedValue,
  RefusableView,
} from "@polaris/view-state";
import type { IpcError, Result } from "../../../shared/api.ts";
import type { HostResourcesSnapshot } from "./model/resources.ts";
import { createResourcesRunner, type ResourcesClient, resourcesViewOf } from "./resources.ts";

const HOST = HostId.make("studio-id");

const NAMES = ["bench", "smoke"] as const;

type Reply = Result<HostResourcesSnapshot>;

interface Call {
  readonly kind: "get" | "mutate";
  readonly refused: boolean;
  readonly reply: () => void;
}

interface App {
  feed: FeedState<HostResourcesSnapshot, IpcError>;
  readonly calls: Call[];
  /** What the fake Host holds now. */
  readonly held: Set<string>;
  /** The newest read or mutation begun; the runner's own reads count too. */
  latest: number;
  /** Reads the model asked for, and reads the runner sent on its own after a refusal. */
  asked: number;
  gets: number;
  expectedOwn: number;
  readonly run: ReturnType<typeof createResourcesRunner>;
  /** Whether the next mutation sent is refused. */
  refuse: boolean;
}

type Act =
  | { readonly op: "read" }
  | { readonly op: "toggle"; readonly name: (typeof NAMES)[number]; readonly refused: boolean }
  | { readonly op: "reply"; readonly index: number };

interface Snap {
  readonly tag: string;
  readonly shown: string | null;
  readonly held: string;
  readonly inFlight: number;
  readonly ownReads: number;
  readonly expectedOwn: number;
}

const drain = () => new Promise((resolve) => setTimeout(resolve, 0));

const snapshotOf = (held: ReadonlySet<string>): HostResourcesSnapshot => ({
  resources: [...held].toSorted().map((name) => ({ hostId: HOST, name, capacity: 1 })),
  resourceLeases: [],
  waiting: [],
  overdueLeaseIds: [],
  workerCap: { cap: 4, default: 4, working: 0, waiting: 0 },
});

const REFUSED: Reply = { ok: false, error: { code: "Refused", message: "No" } };

const open = async (): Promise<App> => {
  const base: Omit<App, "run"> = {
    feed: feedStart(),
    calls: [],
    held: new Set(["bench"]),
    latest: 0,
    asked: 0,
    gets: 0,
    expectedOwn: 0,
    refuse: false,
  };

  const send = (kind: Call["kind"], refused: boolean, apply: () => void) =>
    new Promise<Reply>((resolve) => {
      if (!refused) apply();
      const answer = refused ? REFUSED : { ok: true as const, value: snapshotOf(app.held) };

      app.calls.push({ kind, refused, reply: () => resolve(answer) });
    });

  const toggle = (name: string) => () =>
    app.held.has(name) ? app.held.delete(name) : app.held.add(name);

  const client: ResourcesClient = {
    get: () => {
      app.gets += 1;

      return send("get", false, () => undefined);
    },
    declare: (_hostKey, { name }) => send("mutate", app.refuse, toggle(name)),
    remove: (_hostKey, name) => send("mutate", app.refuse, toggle(name)),
    release: () => send("mutate", app.refuse, () => undefined),
    setCap: () => send("mutate", app.refuse, () => undefined),
  };

  const app: App = Object.assign(base, {
    run: createResourcesRunner({
      hostKey: "studio",
      client: () => client,
      latest: createLatest<"resources">(),
      land: (result) => {
        app.feed = result.ok
          ? feedEnd(feedValue(app.feed, result.value), null)
          : feedEnd(app.feed, result.error);
      },
      // The title carries the mutation's seq; a refusal for the newest op is read again.
      refuse: (title) => {
        if (Number(title) !== base.latest) return;
        base.expectedOwn += 1;
        base.latest += 1;
      },
    }),
  });

  app.latest += 1;
  app.asked += 1;
  void app.run.read();
  app.calls.shift()?.reply();
  await drain();

  return app;
};

const shownOf = (app: App) => {
  const view = resourcesViewOf(app.feed, "connected");

  return RefusableView.$is("Ready")(view)
    ? view.value.resources.map((r) => r.name).join(",")
    : null;
};

const resourcesHost = host<App, Act, null, Snap>({
  open,
  async act(app, a) {
    if (a.op === "read") {
      app.latest += 1;
      app.asked += 1;
      void app.run.read();
    } else if (a.op === "toggle") {
      app.latest += 1;
      app.refuse = a.refused;
      const name = a.name;

      void app.run.run(String(app.latest), (c) =>
        app.held.has(name) ? c.remove("studio", name) : c.declare("studio", { name })
      );
    } else {
      app.calls.splice(a.index, 1)[0]?.reply();
    }

    await drain();

    return null;
  },
  observe: (app) => ({
    tag: resourcesViewOf(app.feed, "connected")._tag,
    shown: shownOf(app),
    held: [...app.held].toSorted().join(","),
    inFlight: app.calls.length,
    ownReads: app.gets - app.asked,
    expectedOwn: app.expectedOwn,
  }),
  async close(app) {
    for (const call of app.calls.splice(0)) call.reply();
    await drain();
  },
});

export default test<Act, null, { resources: typeof resourcesHost }>({
  id: "settings-host-resources",
  maxSteps: 10,
  concurrency: 2,
  hosts: { resources: resourcesHost },
  state: () => null,
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = [
      choice<Act>({ op: "read" }, 2),
      ...NAMES.flatMap((name) =>
        [false, true].map((refused) => choice<Act>({ op: "toggle", name, refused }, 2))
      ),
    ];

    for (let index = 0; index < w.snapshots.resources.inFlight; index++)
      out.push(choice<Act>({ op: "reply", index }, 4));

    return out;
  },
  act(w, a) {
    w.hosts.resources.send(a);
  },
  check(w) {
    const snap = w.snapshots.resources;

    if (snap.inFlight === 0 && snap.shown !== null)
      expect(snap.shown, "a-settled-list-shows-what-the-host-holds").toEqual(snap.held);

    assert(
      snap.ownReads === snap.expectedOwn,
      "only-the-newest-refusal-reads-again",
      `${snap.ownReads} own reads, ${snap.expectedOwn} expected`
    );
  },
});
