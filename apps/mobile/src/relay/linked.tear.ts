/**
 * This iPhone's linked Hosts (18-4) under interleavings: unlinks that overlap and answer in any
 * order or after their wait, a link while an unlink waits (of the same Host too), Keychain writes
 * that finish late or are refused, and a relaunch at any point (ENG-1630).
 */
import { assert, choice, type Choice, host, test } from "@anomaly/tear/mbt";
import { Match } from "effect";
import { createLinkedHosts, type LinkedHosts, restoreLinked, unlinkLinked } from "./linked.ts";
import type { unlinkFrom } from "./unlink.ts";

interface Host {
  readonly hostId: string;
}

const HOSTS = ["a", "b", "c"];

interface Revoke {
  readonly hostId: string;
  /** How many times the Host was linked when this revocation was issued. */
  readonly issued: number;
  readonly answer: PromiseWithResolvers<boolean>;
  /** Set once the unlink stopped waiting: an answer goes here instead. */
  late: (() => void) | null;
  readonly onLate: () => void;
}

interface Write {
  readonly hosts: ReadonlyArray<string> | null;
  /** The Host this write links. */
  readonly links: string | null;
  readonly done: PromiseWithResolvers<void>;
}

interface App {
  linked: LinkedHosts<Host>;
  /** The Hosts marked as revoked in the Keychain. */
  marks: ReadonlyArray<string>;
  readonly revokes: Revoke[];
  readonly writes: Write[];
  /** What the Keychain holds once every finished write landed; null: keys forgotten. */
  keychain: ReadonlyArray<string> | null;
  /** Hosts that revoked this iPhone and were not linked again since. */
  readonly revoked: Set<string>;
  /** Times each Host was linked during the run. */
  readonly links: Map<string, number>;
  /** Hosts linked again after a revocation was issued for them, which it must not drop. */
  readonly fresh: Set<string>;
  overlapping: boolean;
  linkedAgain: number;
  relaunches: number;
}

type Act =
  | { readonly op: "unlink"; readonly hostId: string }
  | { readonly op: "answer"; readonly index: number; readonly revoked: boolean }
  | { readonly op: "timeout"; readonly index: number }
  | { readonly op: "write" }
  | { readonly op: "refuse" }
  | { readonly op: "relaunch" }
  | { readonly op: "link"; readonly hostId: string };

interface Snap {
  readonly linked: ReadonlyArray<string>;
  readonly keychain: ReadonlyArray<string> | null;
  readonly revokes: ReadonlyArray<{ readonly hostId: string; readonly late: boolean }>;
  readonly unwritten: ReadonlyArray<string>;
  readonly writes: number;
  readonly revoked: ReadonlyArray<string>;
  readonly fresh: ReadonlyArray<string>;
  readonly overlapping: boolean;
  readonly linkedAgain: number;
  readonly relaunches: number;
}

const write = (app: App, hosts: ReadonlyArray<string> | null, links: string | null = null) => {
  if (app.writes.length > 0) app.overlapping = true;
  const pending: Write = { hosts, links, done: Promise.withResolvers() };

  app.writes.push(pending);

  return pending.done.promise;
};

const start = (app: () => App) =>
  createLinkedHosts<Host>({
    keep: (hosts) =>
      write(
        app(),
        hosts.map((h) => h.hostId)
      ),
    forget: () => write(app(), null),
    mark: async (hostIds) => {
      app().marks = hostIds;
    },
  });

const open = (): App => {
  const app: App = {
    linked: start(() => app),
    marks: [],
    revokes: [],
    writes: [],
    keychain: HOSTS,
    revoked: new Set(),
    links: new Map(),
    fresh: new Set(),
    overlapping: false,
    linkedAgain: 0,
    relaunches: 0,
  };

  app.linked.loaded(HOSTS.map((hostId) => ({ hostId })));

  return app;
};

/** The process died: what it waited for never lands, and a new one reads the Keychain. */
const relaunch = (app: App) => {
  app.revokes.length = 0;
  app.writes.length = 0;
  app.fresh.clear();
  app.relaunches += 1;
  app.linked = start(() => app);

  void restoreLinked(
    app.linked,
    (app.keychain ?? []).map((hostId) => ({ hostId })),
    new Set(app.marks)
  );
};

const revokeWith =
  (app: App): typeof unlinkFrom<Host> =>
  async (hosts, _connections, targets, _waitMs, onLate) => {
    const answered = await Promise.all(
      [...targets].map(async (hostId) => {
        const answer = Promise.withResolvers<boolean>();

        app.revokes.push({
          hostId,
          issued: app.links.get(hostId) ?? 0,
          answer,
          late: null,
          onLate: () => onLate?.(hostId),
        });

        return (await answer.promise) ? [hostId] : [];
      })
    );

    const revoked = new Set(answered.flat());

    return {
      revoked,
      kept: hosts.filter((h) => !revoked.has(h.hostId)),
      stillTrusting: hosts.filter((h) => targets.has(h.hostId) && !revoked.has(h.hostId)),
    };
  };

const settle = async () => {
  for (let i = 0; i < 4; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

const answer = (app: App, index: number, revoked: boolean) => {
  const [revoke] = app.revokes.splice(index, 1);

  if (revoke === undefined) return;

  // The Host revoked the link this was issued for; one made since is a new link it trusts.
  if (revoked && revoke.issued === (app.links.get(revoke.hostId) ?? 0))
    app.revoked.add(revoke.hostId);

  if (revoke.late === null) revoke.answer.resolve(revoked);
  else if (revoked) revoke.late();
};

const timeout = (app: App, index: number) => {
  const revoke = app.revokes[index];

  if (revoke === undefined) return;
  revoke.late = revoke.onLate;
  revoke.answer.resolve(false);
};

const refuse = (app: App) => {
  const refused = app.writes.shift();

  // A link that was never saved isn't one the phone has to keep.
  if (refused?.links != null) app.fresh.delete(refused.links);
  refused?.done.reject(new Error("errSecInteractionNotAllowed"));
};

const finish = (app: App) => {
  const finished = app.writes.shift();

  if (finished === undefined) return;
  app.keychain = finished.hosts;
  finished.done.resolve();
};

const link = (app: App, hostId: string) => {
  app.revoked.delete(hostId);
  app.linkedAgain += 1;
  app.links.set(hostId, (app.links.get(hostId) ?? 0) + 1);

  if (app.revokes.some((r) => r.hostId === hostId)) app.fresh.add(hostId);
  // As saveLink does: it reads the Keychain when its turn comes and adds the Host.
  app.linked
    .add([{ hostId }], () =>
      write(app, [...(app.keychain ?? []).filter((id) => id !== hostId), hostId], hostId)
    )
    .catch(() => undefined);
};

const unlink = (app: App, hostId: string) => {
  app.fresh.delete(hostId);
  unlinkLinked(app.linked, [], new Set([hostId]), revokeWith(app)).catch(() => undefined);
};

const run = (app: App, act: Act): void =>
  Match.value(act).pipe(
    Match.discriminatorsExhaustive("op")({
      unlink: ({ hostId }) => unlink(app, hostId),
      answer: ({ index, revoked }) => answer(app, index, revoked),
      timeout: ({ index }) => timeout(app, index),
      write: () => finish(app),
      refuse: () => refuse(app),
      relaunch: () => relaunch(app),
      link: ({ hostId }) => link(app, hostId),
    })
  );

const observe = (app: App): Snap => ({
  linked: app.linked.current().map((h) => h.hostId),
  keychain: app.keychain,
  revokes: app.revokes.map((r) => ({ hostId: r.hostId, late: r.late !== null })),
  unwritten: [...app.linked.revokedUnwritten()],
  writes: app.writes.length,
  revoked: [...app.revoked],
  fresh: [...app.fresh],
  overlapping: app.overlapping,
  linkedAgain: app.linkedAgain,
  relaunches: app.relaunches,
});

const linkedHost = host<App, Act, null, Snap>({
  open,
  act: async (app, a) => {
    run(app, a);
    await settle();

    return null;
  },
  observe,
  close: () => undefined,
});

const same = (a: ReadonlyArray<string> | null, b: ReadonlyArray<string>) =>
  a === null ? b.length === 0 : [...a].sort().join() === [...b].sort().join();

export default test<Act, undefined, { linked: typeof linkedHost }>({
  id: "mobile-linked-hosts",
  maxSteps: 14,
  hosts: { linked: linkedHost },
  choices(w): Choice<Act>[] {
    const s = w.snapshots.linked;
    const list: Choice<Act>[] = [];

    s.revokes.forEach(({ late }, index) => {
      if (!late) list.push(choice<Act>({ op: "timeout", index }));
      list.push(choice<Act>({ op: "answer", index, revoked: true }, 3));
      list.push(choice<Act>({ op: "answer", index, revoked: false }));
    });

    if (s.writes > 0) {
      list.push(choice<Act>({ op: "write" }, 3));
      list.push(choice<Act>({ op: "refuse" }));
    }

    if (s.relaunches < 2) list.push(choice<Act>({ op: "relaunch" }));

    for (const hostId of s.linked) list.push(choice<Act>({ op: "unlink", hostId }, 2));

    if (s.linkedAgain < 2)
      for (const hostId of HOSTS)
        if (!s.linked.includes(hostId) || s.revokes.some((r) => r.hostId === hostId))
          list.push(choice<Act>({ op: "link", hostId }));

    return list;
  },
  act(w, a) {
    w.hosts.linked.send(a);
  },
  check(w) {
    const s = w.snapshots.linked;
    // Back only as revoked but unwritten, which the next Unlink or launch finishes by itself.
    const back = s.revoked.filter((id) => s.linked.includes(id) && !s.unwritten.includes(id));

    assert(back.length === 0, "revoked-host-reads-as-trusting", `linked again: ${back.join()}`);
    const lost = s.fresh.filter((id) => !s.linked.includes(id));

    assert(lost.length === 0, "a-later-link-outlives-the-revoke", `dropped: ${lost.join()}`);
    assert(!s.overlapping, "keychain-writes-in-order", "a write started before the last landed");

    if (s.writes === 0)
      assert(
        same(s.keychain, s.linked),
        "keychain-matches-the-list",
        `Keychain ${JSON.stringify(s.keychain)}, list ${s.linked.join()}`
      );
  },
});
