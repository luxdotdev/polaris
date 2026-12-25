import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SessionId } from "@polaris/protocol";
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import { Effect, Exit, Redacted, Scope } from "effect";
import { REDACTED, sessionSecretFiles, type SessionSecretFiles } from "./sessionFiles.ts";

const SESSIONS = ["s1", "s2"] as const;

type SKey = (typeof SESSIONS)[number];

const SLOTS = [0, 1] as const;

type Slot = (typeof SLOTS)[number];

const secretValue = (session: SKey, slot: Slot) => `k_sec_${session}_${slot}_val`;

const segmentOf = (session: SKey) => Buffer.from(session, "utf8").toString("hex");

type Act =
  | { op: "write"; session: SKey; slot: Slot }
  | { op: "discard"; session: SKey; slot: Slot }
  | { op: "forget"; session: SKey }
  /** The Daemon stops and starts again, with a file it didn't write put in the store meanwhile. */
  | { op: "restart"; session: SKey };

type Reply = { ok: boolean; error?: string };

interface SessionSnap {
  dirExists: boolean;
  diskValues: string[];
  tmpFiles: number;
  liveValues: string[];
}

type Snap = Record<SKey, SessionSnap>;

interface App {
  root: string;
  scope: Scope.Closeable;
  files: SessionSecretFiles;
  paths: Map<string, string>;
  /** The last restart; everything else waits for it, and it waits for everything before it. */
  restarted: Promise<unknown>;
  readonly running: Set<Promise<Reply>>;
}

const PLANTED = "k_planted_word";

const openStore = async (root: string) => {
  const scope = Effect.runSync(Scope.make());

  const files = await Effect.runPromise(
    sessionSecretFiles(root, { ttlMs: 60_000 }).pipe(Effect.provideService(Scope.Scope, scope))
  );

  return { scope, files };
};

const restart = async (app: App, session: SKey): Promise<Reply> => {
  await Effect.runPromise(Scope.close(app.scope, Exit.void));
  const dir = join(app.root, segmentOf(session));
  const planted = join(dir, "d".repeat(32));
  const isNew = !existsSync(dir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(planted, PLANTED, { mode: 0o600 });
  Object.assign(app, await openStore(app.root));
  const believed = app.files.redactText(PLANTED) !== PLANTED;
  rmSync(isNew ? dir : planted, { recursive: true });

  return believed ? { ok: false, error: "a planted file became a live secret" } : { ok: true };
};

const slotKey = (session: SKey, slot: Slot) => `${session}:${slot}`;

const inspectSession = (app: App, session: SKey): SessionSnap => {
  const dir = join(app.root, segmentOf(session));
  const dirExists = existsSync(dir);
  const diskValues: string[] = [];
  let tmpFiles = 0;

  if (dirExists) {
    for (const entry of readdirSync(dir)) {
      if (entry.endsWith(".tmp")) tmpFiles++;
      else diskValues.push(readFileSync(join(dir, entry), "utf8"));
    }
  }

  diskValues.sort();

  const liveValues = SLOTS.flatMap((slot) => {
    const value = secretValue(session, slot);

    return app.files.redactText(value) === REDACTED ? [value] : [];
  }).sort();

  return { dirExists, diskValues, tmpFiles, liveValues };
};

/** Runs one action on the store that is open. */
const perform = async (app: App, action: Exclude<Act, { op: "restart" }>): Promise<Reply> => {
  if (action.op === "write") {
    const sid = SessionId.make(action.session);
    const path = app.files.reserve(sid);
    app.paths.set(slotKey(action.session, action.slot), path);
    const value = secretValue(action.session, action.slot);

    try {
      await Effect.runPromise(app.files.write(sid, path, Redacted.make(value)));

      return { ok: true };
    } catch (cause) {
      const message = (cause instanceof Error ? cause.message : String(cause))
        .replaceAll(app.root, "<root>")
        .replace(/\/[0-9a-f]{32}(\.tmp)?/g, "/<file>$1");

      return { ok: false, error: message };
    }
  }

  if (action.op === "discard") {
    const path = app.paths.get(slotKey(action.session, action.slot));

    if (path !== undefined) await Effect.runPromise(app.files.discard(path));

    return { ok: true };
  }

  await Effect.runPromise(app.files.forget(SessionId.make(action.session)));

  return { ok: true };
};

const secretHost = host<App, Act, Reply, Snap>({
  open: async (ctx) => {
    const root = join(ctx.dataDir, "secrets");

    return {
      root,
      ...(await openStore(root)),
      paths: new Map(),
      restarted: Promise.resolve(),
      running: new Set(),
    };
  },
  act: async (app, action) => {
    if (action.op === "restart") {
      const before = app.restarted;

      const done = (async () => {
        await before;
        await Promise.allSettled(app.running);

        return restart(app, action.session);
      })();

      app.restarted = done;

      return done;
    }

    await app.restarted;
    const done = perform(app, action);
    app.running.add(done);

    try {
      return await done;
    } finally {
      app.running.delete(done);
    }
  },
  observe: (app) => ({
    s1: inspectSession(app, "s1"),
    s2: inspectSession(app, "s2"),
  }),
  close: async (app) => {
    await Effect.runPromise(Scope.close(app.scope, Exit.void));
    rmSync(app.root, { recursive: true, force: true });
  },
});

/** One file the test asked for: its slot and whether its secret should be live. */
interface Token {
  slot: Slot;
  live: boolean;
}

/** The shadow store: each session's files, and the path each slot's discard would target. */
interface Model {
  tokens: Record<SKey, Token[]>;
  latest: Record<SKey, Partial<Record<Slot, number>>>;
}

/** A Model as the test's world hands it back: read-only throughout. */
interface Frozen {
  readonly tokens: Readonly<Record<SKey, ReadonlyArray<Readonly<Token>>>>;
  readonly latest: Readonly<Record<SKey, Readonly<Partial<Record<Slot, number>>>>>;
}

interface State {
  step: number;
  /** Shadow stores the observations so far allow; concurrent rounds can end more than one way. */
  models: Model[];
  round: Act[];
}

const emptyModel = (): Model => ({ tokens: { s1: [], s2: [] }, latest: { s1: {}, s2: {} } });

const cloneModel = (m: Frozen): Model => ({
  tokens: { s1: m.tokens.s1.map((t) => ({ ...t })), s2: m.tokens.s2.map((t) => ({ ...t })) },
  latest: { s1: { ...m.latest.s1 }, s2: { ...m.latest.s2 } },
});

/** Each action takes its path when sent, in order, and runs whole, in some order. */
const registered = (m: Frozen, round: ReadonlyArray<Act>) => {
  const model = cloneModel(m);

  const targets = round.map((a) => {
    if (a.op === "write") {
      model.tokens[a.session].push({ slot: a.slot, live: false });
      model.latest[a.session][a.slot] = model.tokens[a.session].length - 1;

      return model.tokens[a.session].length - 1;
    }

    return a.op === "discard" ? model.latest[a.session][a.slot] : undefined;
  });

  return { model, targets };
};

const execute = (m: Model, a: Act, target: number | undefined) => {
  // A restart keeps every live secret, and adds none.
  if (a.op === "restart") return;

  if (a.op === "forget") for (const t of m.tokens[a.session]) t.live = false;
  else if (target !== undefined) m.tokens[a.session][target]!.live = a.op === "write";
};

const orders = (n: number): number[][] =>
  n <= 1
    ? [[...Array(n).keys()]]
    : orders(n - 1).flatMap((o) =>
        [...Array(n).keys()].map((i) => [...o.slice(0, i), n - 1, ...o.slice(i)])
      );

const outcomes = (models: ReadonlyArray<Frozen>, round: ReadonlyArray<Act>): Model[] => {
  const seen = new Map<string, Model>();

  for (const m of models) {
    const { model, targets } = registered(m, round);

    for (const order of orders(round.length)) {
      const next = cloneModel(model);

      for (const i of order) execute(next, round[i]!, targets[i]);
      seen.set(JSON.stringify(next), next);
    }
  }

  return [...seen.values()];
};

const expectedLive = (m: Frozen, session: SKey) =>
  [
    ...new Set(m.tokens[session].filter((t) => t.live).map((t) => secretValue(session, t.slot))),
  ].sort();

const matches = (m: Frozen, snap: Snap) =>
  SESSIONS.every(
    (session) =>
      JSON.stringify(expectedLive(m, session)) === JSON.stringify(snap[session].liveValues)
  );

export default test<Act, State, { store: typeof secretHost }>({
  id: "session-secret-files",
  maxSteps: 10,
  concurrency: 2,
  hosts: { store: secretHost },
  state: () => ({ step: 0, models: [emptyModel()], round: [] }),
  choices(): Choice<Act>[] {
    return [
      choice<Act>({ op: "write", session: "s1", slot: 0 }, 3),
      choice<Act>({ op: "write", session: "s1", slot: 1 }, 2),
      choice<Act>({ op: "discard", session: "s1", slot: 0 }, 2),
      choice<Act>({ op: "forget", session: "s1" }, 3),
      choice<Act>({ op: "write", session: "s2", slot: 0 }, 1),
      choice<Act>({ op: "forget", session: "s2" }, 1),
      choice<Act>({ op: "restart", session: "s1" }, 2),
    ];
  },
  act(w, a) {
    if (w.state.step !== w.step) {
      const snap = w.snapshots.store;
      const previous = outcomes(w.state.models, w.state.round);
      w.state.models = previous.filter((m) => matches(m, snap));
      w.state.step = w.step;
      w.state.round = [];
    }

    w.state.round.push(a);
    w.hosts.store.send(a);
  },
  reply(_w, _sent, raw) {
    // SAFETY: secretHost.act always returns a Reply object.
    const reply = raw as Reply;
    assert(reply.ok, "action-succeeds", reply.error ?? "the action failed");
  },
  check(w) {
    const snap = w.snapshots.store;
    const possible = outcomes(w.state.models, w.state.round);

    assert(
      possible.some((m) => matches(m, snap)),
      "live-matches-model",
      `live ${JSON.stringify({ s1: snap.s1.liveValues, s2: snap.s2.liveValues })} after ${JSON.stringify(w.state.round)}`
    );

    for (const session of SESSIONS) {
      const view = snap[session];
      expect(view.tmpFiles, `no-stray-tmp-${session}`).toEqual(0);
      expect([...new Set(view.diskValues)].sort(), `disk-matches-live-${session}`).toEqual(
        view.liveValues
      );

      const forgotten = w.state.round.some((a) => a.op === "forget" && a.session === session);
      const written = w.state.round.some((a) => a.op === "write" && a.session === session);

      if (forgotten && !written && possible.every((m) => expectedLive(m, session).length === 0))
        expect(view.dirExists, `forget-removes-dir-${session}`).toEqual(false);
    }
  },
});
