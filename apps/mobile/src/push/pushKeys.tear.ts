/**
 * Who ends up with this iPhone's push key (V-555) under interleavings: Hosts unlinked, linked
 * again, and going offline with a registration in flight; Keychain writes and registrations that
 * land late or are refused; and the app closing at any point, its pending write landed or not.
 */
import { assert, choice, type Choice, host, test } from "@anomaly/tear/mbt";
import { Match } from "effect";
import { createPushKeys, type PushKeys } from "./pushKeys.ts";
import { createRegistrar, type Registrar } from "./registrar.ts";

const HOSTS = ["a", "b", "c"];

/** Compared by identity: one per connection. */
type Connection = Readonly<Record<string, never>>;

/** One native call or registration waiting to land. */
interface Pending {
  readonly kind: "rotate" | "save" | "register";
  /** What landing does, on the phone or the Host. */
  readonly apply: () => void;
  readonly resolve: () => void;
  readonly reject: () => void;
  /** The connection a registration went over. */
  readonly connection: Connection | null;
}

interface App {
  keys: PushKeys;
  registrar: Registrar;
  readonly pending: Pending[];
  /** The Keychain: the native key, and the record of who was sent it. */
  native: string | null;
  record: string | null;
  made: number;
  linked: ReadonlyArray<string>;
  /** Each Host's open connection; null while it is offline. */
  readonly connections: Map<string, Connection | null>;
  /** The key each Host's Daemon keeps for this device. */
  readonly holds: Map<string, string>;
  /** Every key each Host was ever sent. */
  readonly knows: Map<string, Set<string>>;
  /** Sends of the native key to a Host the Keychain's record doesn't name. */
  readonly unrecorded: string[];
  /** The app was left alone until nothing was pending, since the last other act. */
  quiet: boolean;
  relaunches: number;
}

type Act =
  | { readonly op: "unlink"; readonly hostId: string }
  | { readonly op: "link"; readonly hostId: string }
  | { readonly op: "offline"; readonly hostId: string; readonly landed: boolean }
  | { readonly op: "online"; readonly hostId: string }
  | { readonly op: "land"; readonly index: number }
  | { readonly op: "refuse"; readonly index: number }
  | { readonly op: "relaunch"; readonly landed: boolean }
  /** Everything lands, the oldest first or the newest. */
  | { readonly op: "quiesce"; readonly newest: boolean };

interface Snap {
  readonly pending: number;
  readonly linked: ReadonlyArray<string>;
  readonly online: ReadonlyArray<string>;
  readonly native: string | null;
  readonly holds: Readonly<Record<string, string>>;
  /** Hosts not linked that were ever sent the key in use. */
  readonly strangers: ReadonlyArray<string>;
  readonly unrecorded: ReadonlyArray<string>;
  readonly quiet: boolean;
  readonly relaunches: number;
}

const pend = (
  app: App,
  kind: Pending["kind"],
  apply: () => void,
  connection: Connection | null = null
) => {
  const done = Promise.withResolvers<void>();

  app.pending.push({
    kind,
    apply,
    connection,
    resolve: () => done.resolve(),
    reject: () => done.reject(new Error("refused")),
  });

  return done.promise;
};

/** Registers with each linked Host online, as `useHostRegistrations` does on every change. */
const sync = (app: App) => {
  const { keys, registrar } = app;
  const key = keys.current();

  if (key === null) return;

  for (const hostId of app.linked) {
    const connection = app.connections.get(hostId) ?? null;

    if (connection === null) continue;

    registrar.want({
      hostId,
      connection,
      as: key,
      send: async () => {
        if (!(await keys.lend(hostId, key))) throw new Error("not to be sent");

        // The process that asked is gone, or the connection is: nothing leaves the phone.
        if (app.keys !== keys || app.connections.get(hostId) !== connection)
          throw new Error("not connected");
        const known = app.knows.get(hostId) ?? new Set();

        app.knows.set(hostId, known.add(key));

        if (key === app.native && app.record?.includes(`"${hostId}"`) !== true)
          app.unrecorded.push(hostId);
        await pend(app, "register", () => app.holds.set(hostId, key), connection);
      },
    });
  }
};

/** A launch: a new process over the same Keychain. */
const launch = (app: App) => {
  const keys = createPushKeys({
    key: async () => (app.native ??= `k${++app.made}`),
    rotate: async () => {
      const fresh = `k${++app.made}`;

      await pend(app, "rotate", () => (app.native = fresh));

      return fresh;
    },
    load: async () => app.record,
    save: (record) => pend(app, "save", () => (app.record = record)),
  });

  app.keys = keys;
  app.registrar = createRegistrar();
  keys.subscribe(() => {
    if (app.keys === keys) sync(app);
  });
  keys.linked(app.linked);
};

/** Lets everything not pending run: here it is all promises, with no timer among them. */
const settle = async () => {
  for (let i = 0; i < 100; i++) await Promise.resolve();
};

const open = async (): Promise<App> => {
  const app: App = {
    keys: createPushKeys({
      key: async () => "",
      rotate: async () => "",
      load: async () => null,
      save: async () => undefined,
    }),
    registrar: createRegistrar(),
    pending: [],
    native: null,
    record: null,
    made: 0,
    linked: HOSTS,
    connections: new Map(HOSTS.map((hostId) => [hostId, {}])),
    holds: new Map(),
    knows: new Map(),
    unrecorded: [],
    quiet: false,
    relaunches: 0,
  };

  launch(app);
  await settle();

  return app;
};

const relink = (app: App, linked: ReadonlyArray<string>) => {
  app.linked = linked;
  app.keys.linked(linked);
  sync(app);
};

const land = (app: App, index: number) => {
  const [done] = app.pending.splice(index, 1);

  done?.apply();
  done?.resolve();
};

/** The connection is lost: what it carried may have landed, and never answers. */
const offline = (app: App, hostId: string, landed: boolean) => {
  const connection = app.connections.get(hostId) ?? null;

  if (connection === null) return;
  app.connections.set(hostId, null);

  for (const lost of app.pending.filter((p) => p.connection === connection)) {
    app.pending.splice(app.pending.indexOf(lost), 1);

    if (landed) lost.apply();
  }
};

/** The process died: a Keychain write or a registration on its way landed, or never does. */
const relaunch = (app: App, landed: boolean) => {
  for (const lost of app.pending.splice(0)) if (landed) lost.apply();

  for (const [hostId, connection] of app.connections)
    if (connection !== null) app.connections.set(hostId, {});
  app.relaunches += 1;
  launch(app);
};

/** Everything lands and the app comes back to the front, until nothing is left to do. */
const quiesce = async (app: App, newest: boolean) => {
  for (let front = 0; front < 3; front++) {
    app.keys.retry();
    sync(app);
    await settle();

    for (let i = 0; app.pending.length > 0; i++) {
      assert(i < 60, "it-settles", "registrations or rotations never stop");
      land(app, newest ? app.pending.length - 1 : 0);
      await settle();
    }
  }

  app.quiet = true;
};

const run = (app: App, act: Act): Promise<void> | void =>
  Match.value(act).pipe(
    Match.discriminatorsExhaustive("op")({
      unlink: ({ hostId }) => {
        offline(app, hostId, true);
        relink(
          app,
          app.linked.filter((id) => id !== hostId)
        );
      },
      link: ({ hostId }) => {
        app.connections.set(hostId, {});
        relink(app, [...app.linked, hostId]);
      },
      offline: ({ hostId, landed }) => offline(app, hostId, landed),
      online: ({ hostId }) => {
        app.connections.set(hostId, {});
        sync(app);
      },
      land: ({ index }) => land(app, index),
      refuse: ({ index }) => app.pending.splice(index, 1)[0]?.reject(),
      relaunch: ({ landed }) => relaunch(app, landed),
      quiesce: ({ newest }) => quiesce(app, newest),
    })
  );

const phone = host<App, Act, null, Snap>({
  open,
  act: async (app, act) => {
    app.quiet = false;
    await run(app, act);
    await settle();

    return null;
  },
  observe: (app) => ({
    pending: app.pending.length,
    linked: app.linked,
    online: HOSTS.filter((hostId) => (app.connections.get(hostId) ?? null) !== null),
    native: app.native,
    holds: Object.fromEntries(app.holds),
    strangers: HOSTS.filter(
      (hostId) =>
        !app.linked.includes(hostId) &&
        app.native !== null &&
        app.knows.get(hostId)?.has(app.native) === true
    ),
    unrecorded: [...app.unrecorded],
    quiet: app.quiet,
    relaunches: app.relaunches,
  }),
  close: () => undefined,
});

/** What may happen to one Host now. */
const hostChoices = (s: Snap, hostId: string): ReadonlyArray<Choice<Act>> => {
  if (!s.linked.includes(hostId)) return [choice<Act>({ op: "link", hostId })];
  const unlink = choice<Act>({ op: "unlink", hostId }, 2);

  if (!s.online.includes(hostId)) return [unlink, choice<Act>({ op: "online", hostId }, 2)];

  return [unlink, ...[true, false].map((landed) => choice<Act>({ op: "offline", hostId, landed }))];
};

export default test<Act, undefined, { phone: typeof phone }>({
  id: "mobile-push-key",
  maxSteps: 16,
  hosts: { phone },
  choices(w): Choice<Act>[] {
    const s = w.snapshots.phone;
    const list = [true, false].map((newest) => choice<Act>({ op: "quiesce", newest }, 2));

    for (let index = 0; index < s.pending; index++) {
      list.push(choice<Act>({ op: "land", index }, 4));
      list.push(choice<Act>({ op: "refuse", index }));
    }

    if (s.relaunches < 3)
      for (const landed of [true, false]) list.push(choice<Act>({ op: "relaunch", landed }));

    list.push(...HOSTS.flatMap((hostId) => hostChoices(s, hostId)));

    return list;
  },
  act(w, act) {
    w.hosts.phone.send(act);
  },
  check(w) {
    const s = w.snapshots.phone;

    assert(
      s.unrecorded.length === 0,
      "recorded-before-it-is-sent",
      `sent, unrecorded: ${s.unrecorded.join()}`
    );

    if (!s.quiet) return;
    assert(
      s.strangers.length === 0,
      "no-unlinked-host-holds-the-key",
      `${s.strangers.join()} holds ${s.native}`
    );
    const behind = s.linked.filter((id) => s.online.includes(id) && s.holds[id] !== s.native);

    assert(
      behind.length === 0,
      "every-linked-host-online-has-the-key",
      `${behind.join()} without ${s.native}`
    );
  },
});
