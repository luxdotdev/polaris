/**
 * This iPhone's linked Hosts (18-4) under interleavings: unlinks that overlap and answer in any
 * order, a link while an unlink waits (of the same Host too), and Keychain writes that finish late.
 */
import { assert, choice, type Choice, host, test } from "@anomaly/tear/mbt";
import { createLinkedHosts, type LinkedHosts, unlinkLinked } from "./linked.ts";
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
}

interface Write {
  readonly hosts: ReadonlyArray<string> | null;
  readonly done: PromiseWithResolvers<void>;
}

interface App {
  readonly linked: LinkedHosts<Host>;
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
}

type Act =
  | { readonly op: "unlink"; readonly hostId: string }
  | { readonly op: "answer"; readonly index: number; readonly revoked: boolean }
  | { readonly op: "write" }
  | { readonly op: "link"; readonly hostId: string };

interface Snap {
  readonly linked: ReadonlyArray<string>;
  readonly keychain: ReadonlyArray<string> | null;
  readonly revokes: ReadonlyArray<string>;
  readonly writes: number;
  readonly revoked: ReadonlyArray<string>;
  readonly fresh: ReadonlyArray<string>;
  readonly overlapping: boolean;
  readonly linkedAgain: number;
}

const write = (app: App, hosts: ReadonlyArray<string> | null) => {
  if (app.writes.length > 0) app.overlapping = true;
  const pending: Write = { hosts, done: Promise.withResolvers() };

  app.writes.push(pending);

  return pending.done.promise;
};

const open = (): App => {
  const app: App = {
    linked: createLinkedHosts<Host>({
      keep: (hosts) =>
        write(
          app,
          hosts.map((h) => h.hostId)
        ),
      forget: () => write(app, null),
    }),
    revokes: [],
    writes: [],
    keychain: HOSTS,
    revoked: new Set(),
    links: new Map(),
    fresh: new Set(),
    overlapping: false,
    linkedAgain: 0,
  };

  app.linked.loaded(HOSTS.map((hostId) => ({ hostId })));

  return app;
};

const revokeWith =
  (app: App): typeof unlinkFrom<Host> =>
  async (hosts, _connections, targets) => {
    const answered = await Promise.all(
      [...targets].map(async (hostId) => {
        const answer = Promise.withResolvers<boolean>();

        app.revokes.push({ hostId, issued: app.links.get(hostId) ?? 0, answer });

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

const run = (app: App, a: Act) => {
  if (a.op === "unlink") {
    app.fresh.delete(a.hostId);
    void unlinkLinked(app.linked, [], new Set([a.hostId]), revokeWith(app));

    return;
  }

  if (a.op === "answer") {
    const [revoke] = app.revokes.splice(a.index, 1);

    if (revoke === undefined) return;

    // The Host revoked the link this was issued for; one made since is a new link it trusts.
    if (a.revoked && revoke.issued === (app.links.get(revoke.hostId) ?? 0))
      app.revoked.add(revoke.hostId);
    revoke.answer.resolve(a.revoked);

    return;
  }

  if (a.op === "write") {
    const finished = app.writes.shift();

    if (finished === undefined) return;
    app.keychain = finished.hosts;
    finished.done.resolve();

    return;
  }

  app.revoked.delete(a.hostId);
  app.linkedAgain += 1;
  app.links.set(a.hostId, (app.links.get(a.hostId) ?? 0) + 1);

  if (app.revokes.some((r) => r.hostId === a.hostId)) app.fresh.add(a.hostId);
  // As saveLink does: it reads the Keychain when its turn comes and adds the Host.
  void app.linked.add([{ hostId: a.hostId }], () =>
    write(app, [...(app.keychain ?? []).filter((id) => id !== a.hostId), a.hostId])
  );
};

const observe = (app: App): Snap => ({
  linked: app.linked.current().map((h) => h.hostId),
  keychain: app.keychain,
  revokes: app.revokes.map((r) => r.hostId),
  writes: app.writes.length,
  revoked: [...app.revoked],
  fresh: [...app.fresh],
  overlapping: app.overlapping,
  linkedAgain: app.linkedAgain,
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

    s.revokes.forEach((_, index) => {
      list.push(choice<Act>({ op: "answer", index, revoked: true }, 3));
      list.push(choice<Act>({ op: "answer", index, revoked: false }));
    });

    if (s.writes > 0) list.push(choice<Act>({ op: "write" }, 3));

    for (const hostId of s.linked) list.push(choice<Act>({ op: "unlink", hostId }, 2));

    if (s.linkedAgain < 2)
      for (const hostId of HOSTS)
        if (!s.linked.includes(hostId) || s.revokes.includes(hostId))
          list.push(choice<Act>({ op: "link", hostId }));

    return list;
  },
  act(w, a) {
    w.hosts.linked.send(a);
  },
  check(w) {
    const s = w.snapshots.linked;
    const back = s.revoked.filter((id) => s.linked.includes(id));

    assert(back.length === 0, "revoked-host-stays-unlinked", `linked again: ${back.join()}`);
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
