/**
 * The Home cache against unlinks (ENG-1821): the real cache and the real linked Hosts, with every
 * file and Keychain step answered apart, refused, or cut short by a relaunch. What a forgotten
 * Host's connection knew never comes back, whichever write was on its way.
 */
import { assert, choice, type Choice, host, test } from "@anomaly/tear/mbt";
import { Match } from "effect";
import { createLinkedHosts, type LinkedHosts, restoreLinked } from "../../relay/linked.ts";
import { emptyHostFeed } from "../feed/fold.ts";
import { type CacheHandle, createHomeCache, type HomeCache, recordName } from "./homeCache.ts";
import { linkFresh, sweepUnlinked } from "./linkedCache.ts";
import { recordText } from "./record.ts";

interface Host {
  readonly hostId: string;
}

const HOSTS = ["a", "b"];

/** Longer than any run: a flush or a closing connection writes, never a timer. */
const NEVER = 2 ** 30;

interface Step {
  /** The Hosts whose files stay behind when the phone refuses it. */
  readonly leaves: ReadonlyArray<string>;
  readonly land: () => void;
  readonly refuse: () => void;
}

interface Connection {
  readonly handle: CacheHandle;
  /** What it saves: its Host and the link it was opened in. */
  readonly name: string;
  /** Opened after its Host revoked this phone: refused, so its feed never starts. */
  readonly refused: boolean;
}

interface App {
  cache: HomeCache;
  linked: LinkedHosts<Host>;
  readonly handles: Map<string, Connection>;
  readonly files: Map<string, string>;
  /** Each process waits on its own: what a dead one asks for goes nowhere. */
  fileSteps: Step[];
  keychainSteps: Step[];
  keychain: ReadonlyArray<string>;
  marks: ReadonlyArray<string>;
  /** Times each Host trusted this phone again, saved in the Keychain yet or not. */
  readonly links: Map<string, number>;
  /** The link each Host was last forgotten in. */
  readonly forgotten: Map<string, number>;
  /** Hosts whose file the phone refused to delete, until another step on it lands. */
  readonly refused: Set<string>;
  /** Records a connection was shown after its Host was forgotten. */
  readonly shown: string[];
  relaunches: number;
}

type Act =
  | { readonly op: "feed"; readonly hostId: string }
  | { readonly op: "flush" }
  | { readonly op: "unlink"; readonly hostId: string }
  | { readonly op: "link"; readonly hostId: string }
  | { readonly op: "file"; readonly refused: boolean }
  | { readonly op: "keychain"; readonly refused: boolean }
  | { readonly op: "relaunch"; readonly landed: boolean };

interface Snap {
  readonly linked: ReadonlyArray<string>;
  /** Hosts whose connection may still bring a feed item. */
  readonly feeding: ReadonlyArray<string>;
  /** Files that hold what a forgotten Host's connection knew, and weren't refused. */
  readonly kept: ReadonlyArray<string>;
  readonly shown: ReadonlyArray<string>;
  readonly fileSteps: number;
  readonly keychainSteps: number;
  readonly relaunches: number;
}

const step = <A>(steps: Step[], leaves: ReadonlyArray<string>, land: () => A): Promise<A> => {
  const { promise, resolve, reject } = Promise.withResolvers<A>();

  steps.push({
    leaves,
    land: () => resolve(land()),
    refuse: () => reject(new Error("the phone refused")),
  });

  return promise;
};

const hostOf = (name: string) => HOSTS.find((id) => recordName(id) === name) ?? name;

const cacheOf = (app: () => App, steps: Step[]) =>
  createHomeCache(
    {
      read: (name) => step(steps, [], () => app().files.get(name) ?? null),
      write: (name, text) =>
        step(steps, [], () => {
          app().refused.delete(hostOf(name));
          app().files.set(name, text);
        }),
      remove: (name) =>
        step(steps, [hostOf(name)], () => {
          app().refused.delete(hostOf(name));
          app().files.delete(name);
        }),
      list: () => step(steps, HOSTS, () => [...app().files.keys()]),
    },
    () => 0,
    NEVER
  );

const linkedOf = (app: () => App, steps: Step[]) => {
  const keep = (hosts: ReadonlyArray<string>) =>
    step(steps, [], () => {
      app().keychain = hosts;
    });

  return createLinkedHosts<Host>({
    keep: (hosts) => keep(hosts.map(({ hostId }) => hostId)),
    forget: () => keep([]),
    mark: async (hostIds) => {
      app().marks = hostIds;
    },
    dropped: (hostIds) => {
      for (const id of hostIds) app().forgotten.set(id, app().links.get(id) ?? 0);
      void app().cache.forget(hostIds);
    },
  });
};

/** Whether `name`, a record's Host and link, was forgotten since. */
const isForgotten = (app: App, name: string) => {
  const [hostId = "", link] = name.split(":");

  return Number(link) <= (app.forgotten.get(hostId) ?? -1);
};

/** A connection opens: it reads its Host's record, then saves what its feed brings. */
const connect = (app: App, hostId: string) => {
  app.handles.get(hostId)?.handle.close();
  const handle = app.cache.open(hostId);

  const name = `${hostId}:${app.links.get(hostId) ?? 0}`;

  app.handles.set(hostId, { handle, name, refused: isForgotten(app, name) });
  void handle.load().then((cached) => {
    // A refused delete is known only to the process that asked for it.
    if (cached !== null && isForgotten(app, cached.name) && !app.refused.has(hostId))
      app.shown.push(cached.name);
  });
};

const open = (): App => {
  const fileSteps: Step[] = [];
  const keychainSteps: Step[] = [];

  const app: App = {
    cache: cacheOf(() => app, fileSteps),
    linked: linkedOf(() => app, keychainSteps),
    handles: new Map(),
    // What the launch before kept.
    files: new Map(
      HOSTS.map((id) => [
        recordName(id),
        recordText(id, { name: `${id}:0`, state: emptyHostFeed }, 0) ?? "",
      ])
    ),
    fileSteps,
    keychainSteps,
    keychain: HOSTS,
    marks: [],
    links: new Map(),
    forgotten: new Map(),
    refused: new Set(),
    shown: [],
    relaunches: 0,
  };

  app.linked.loaded(HOSTS.map((hostId) => ({ hostId })));

  for (const hostId of HOSTS) connect(app, hostId);

  return app;
};

const feed = (app: App, hostId: string) => {
  const connection = app.handles.get(hostId);

  connection?.handle.save({ name: connection.name, state: emptyHostFeed });
};

/** As unlinkSome does: the connection closes only once the Keychain has let the Host go. */
const unlink = (app: App, hostId: string) => {
  const connection = app.handles.get(hostId);

  app.linked.drop(new Set([hostId]), app.linked.generation()).then(
    () => {
      if (connection === undefined || app.handles.get(hostId) !== connection) return;
      connection.handle.close();
      app.handles.delete(hostId);
    },
    () => undefined
  );
};

const link = async (app: App, hostId: string) => {
  const { cache, linked, keychainSteps: steps } = app;

  const save = () =>
    step(steps, [], () => {
      app.keychain = [...app.keychain.filter((id) => id !== hostId), hostId];
    });

  // The Host trusts this phone before the phone has saved anything of it.
  app.links.set(hostId, (app.links.get(hostId) ?? 0) + 1);

  for (const { hostId: id } of await linkFresh(cache, linked, [{ hostId }], save)) connect(app, id);
};

const finish = (app: App, steps: Step[], refused: boolean) => {
  const next = steps.shift();

  if (!refused) return next?.land();

  for (const id of next?.leaves ?? []) app.refused.add(id);
  next?.refuse();
};

/** The process died, its last file step landed or not; the next one starts as RelayProvider does. */
const relaunch = (app: App, landed: boolean) => {
  if (landed) app.fileSteps[0]?.land();
  const fileSteps: Step[] = [];
  const keychainSteps: Step[] = [];

  app.fileSteps = fileSteps;
  app.keychainSteps = keychainSteps;
  app.handles.clear();
  app.relaunches += 1;
  app.cache = cacheOf(() => app, fileSteps);
  app.linked = linkedOf(() => app, keychainSteps);
  const { cache, linked } = app;
  const stored = app.keychain.map((hostId) => ({ hostId }));

  void restoreLinked(linked, stored, new Set(app.marks)).then(() => {
    // Another relaunch may have come first.
    if (app.linked !== linked) return;
    const ids = linked.current().map(({ hostId }) => hostId);

    for (const hostId of ids) connect(app, hostId);
    sweepUnlinked(cache, linked);
  });
};

const run = (app: App, act: Act): void =>
  Match.value(act).pipe(
    Match.discriminatorsExhaustive("op")({
      feed: ({ hostId }) => feed(app, hostId),
      flush: () => void app.cache.flush(),
      unlink: ({ hostId }) => unlink(app, hostId),
      link: ({ hostId }) => void link(app, hostId).catch(() => undefined),
      file: ({ refused }) => finish(app, app.fileSteps, refused),
      keychain: ({ refused }) => finish(app, app.keychainSteps, refused),
      relaunch: ({ landed }) => relaunch(app, landed),
    })
  );

const settle = async () => {
  for (let i = 0; i < 4; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

const savedName = (text: string): string => {
  // SAFETY: recordText wrote it, and every record has its Host's name.
  const record = JSON.parse(text) as { readonly name: string };

  return record.name;
};

const observe = (app: App): Snap => {
  const linked = app.linked.current().map(({ hostId }) => hostId);

  return {
    linked,
    feeding: [...app.handles].flatMap(([id, { refused }]) => (refused ? [] : [id])),
    kept: [...app.files.values()].flatMap((text) => {
      const name = savedName(text);
      const left = isForgotten(app, name) && !app.refused.has(name.split(":")[0] ?? "");

      return left ? [name] : [];
    }),
    shown: [...app.shown],
    fileSteps: app.fileSteps.length,
    keychainSteps: app.keychainSteps.length,
    relaunches: app.relaunches,
  };
};

const phone = host<App, Act, null, Snap>({
  open,
  act: async (app, act) => {
    run(app, act);
    await settle();

    return null;
  },
  observe,
  close: () => undefined,
});

export default test<Act, undefined, { phone: typeof phone }>({
  id: "mobile-home-cache",
  maxSteps: 24,
  hosts: { phone },
  choices(w): Choice<Act>[] {
    const s = w.snapshots.phone;
    const list: Choice<Act>[] = [choice<Act>({ op: "flush" }, 2)];

    for (const hostId of s.feeding) list.push(choice<Act>({ op: "feed", hostId }, 2));

    for (const hostId of HOSTS)
      list.push(choice<Act>({ op: s.linked.includes(hostId) ? "unlink" : "link", hostId }));

    if (s.fileSteps > 0) {
      list.push(choice<Act>({ op: "file", refused: false }, 3));
      list.push(choice<Act>({ op: "file", refused: true }));
    }

    if (s.keychainSteps > 0) {
      list.push(choice<Act>({ op: "keychain", refused: false }, 3));
      list.push(choice<Act>({ op: "keychain", refused: true }));
    }

    if (s.relaunches < 2)
      for (const landed of [true, false]) list.push(choice<Act>({ op: "relaunch", landed }));

    return list;
  },
  act(w, a) {
    w.hosts.phone.send(a);
  },
  check(w) {
    const s = w.snapshots.phone;

    assert(s.shown.length === 0, "forgotten-never-shown", `shown again: ${s.shown.join()}`);

    // A delete still waiting its turn, or a relaunch still finishing one, isn't a leak yet.
    if (s.fileSteps === 0 && s.keychainSteps === 0)
      assert(s.kept.length === 0, "forgotten-stays-deleted", `still kept: ${s.kept.join()}`);
  },
});
