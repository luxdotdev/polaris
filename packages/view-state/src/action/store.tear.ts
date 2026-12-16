/**
 * The keyed action store under interleavings: two submits in one round, replies in any order,
 * views unmounting between a send and its reply, records forgotten mid-flight, records re-keyed
 * mid-flight (a saved Request), re-keyed by a listener as the submit is heard, and settled
 * records forgotten in bulk.
 */
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import { Option } from "effect";
import { type ActionStore, createActionStore, type Outcome } from "./store.ts";

const KEYS = ["request:a", "request:b"] as const;

type Key = (typeof KEYS)[number];

interface Call {
  readonly id: number;
  key: Key;
  readonly resolve: (outcome: Outcome<string, string>) => void;
  readonly done: Promise<unknown>;
  /** Its record was forgotten before it answered. */
  orphan: boolean;
}

interface View {
  shown: string;
  readonly stop: () => void;
}

interface App {
  readonly store: ActionStore<string, string>;
  readonly calls: Call[];
  readonly views: Map<Key, View>;
  nextCall: number;
}

type Act =
  | { readonly op: "submit"; readonly key: Key }
  | { readonly op: "answer"; readonly index: number; readonly ok: boolean }
  | { readonly op: "mount"; readonly key: Key }
  | { readonly op: "unmount"; readonly key: Key }
  | { readonly op: "reset"; readonly key: Key }
  | { readonly op: "forget"; readonly key: Key }
  | { readonly op: "rekey"; readonly from: Key; readonly to: Key }
  /** A submit whose own notification re-keys the record (a view saving it as it goes pending). */
  | { readonly op: "submitMoving"; readonly from: Key; readonly to: Key }
  | { readonly op: "forgetSettled" };

type Reply =
  | {
      readonly kind: "submitted";
      readonly key: Key;
      readonly call: number | null;
      /** Where a listener re-keyed the record while the submit was heard. */
      readonly movedTo?: Key;
    }
  | {
      readonly kind: "answered";
      readonly key: Key;
      readonly call: number;
      readonly ok: boolean;
      /** What `run` resolved to: `Some` (the store kept the reply) or `None`. */
      readonly kept: boolean;
    }
  /** The keys that weren't pending when the bulk forget ran, as the store showed them. */
  | { readonly kind: "forgotSettled"; readonly settled: ReadonlyArray<Key> }
  | { readonly kind: "other"; readonly act: Act };

interface Snap {
  readonly states: Readonly<
    Record<Key, { state: string; value: string | null; error: string | null }>
  >;
  readonly inFlight: ReadonlyArray<{
    readonly id: number;
    readonly key: Key;
    readonly orphan: boolean;
  }>;
  readonly views: ReadonlyArray<{ readonly key: Key; readonly shown: string }>;
}

const snapOf = (store: ActionStore<string, string>, key: Key) => {
  const s = store.get(key);

  return {
    state: String(s.value),
    value: Option.getOrNull(s.context.value),
    error: Option.getOrNull(s.context.error),
  };
};

const submit = (app: App, key: Key): Reply => {
  let call: number | null = null;
  let resolve: (outcome: Outcome<string, string>) => void = () => undefined;

  const done = app.store.run(key, () => {
    call = ++app.nextCall;

    return new Promise((r) => {
      resolve = r;
    });
  });

  if (call !== null) app.calls.push({ id: call, key, resolve, done, orphan: false });

  return { kind: "submitted", key, call };
};

/** Submits on `from`; the first notification that finds it pending re-keys it to `to`. */
const submitMoving = (app: App, from: Key, to: Key): Reply => {
  let moved = false;

  const stop = app.store.subscribe(() => {
    if (moved || app.store.get(from).value !== "pending") return;
    moved = true;
    rekey(app, from, to);
  });

  const r = submit(app, from);

  stop();

  if (!moved || r.kind !== "submitted") return r;
  const call = app.calls.find((c) => c.id === r.call);

  if (call !== undefined) call.key = to;

  return { ...r, movedTo: to };
};

const answer = async (app: App, index: number, ok: boolean): Promise<Reply> => {
  const [call] = app.calls.splice(index, 1);

  if (call === undefined) return { kind: "other", act: { op: "answer", index, ok } };
  call.resolve(ok ? { ok, value: `sent ${call.id}` } : { ok, error: `refused ${call.id}` });
  const result = await call.done;

  return {
    kind: "answered",
    // Read after the reply: a rekey meanwhile moved the call to its record's new key.
    key: call.key,
    call: call.id,
    ok,
    kept: Option.isOption(result) && Option.isSome(result),
  };
};

const mount = (app: App, key: Key) => {
  if (app.views.has(key)) return;

  const view: View = {
    shown: String(app.store.get(key).value),
    stop: app.store.subscribe(() => {
      view.shown = String(app.store.get(key).value);
    }),
  };

  app.views.set(key, view);
};

const unmount = (app: App, key: Key) => {
  app.views.get(key)?.stop();
  app.views.delete(key);
};

const rekey = (app: App, from: Key, to: Key) => {
  app.store.rekey(from, to);

  if (from === to) return;

  for (const call of app.calls) {
    if (call.key === to) call.orphan = true;
    else if (call.key === from) call.key = to;
  }
};

const forgetSettled = (app: App): Reply => {
  const settled = KEYS.filter((key) => app.store.get(key).value !== "pending");

  app.store.forgetSettled();

  return { kind: "forgotSettled", settled };
};

const storeHost = host<App, Act, Reply, Snap>({
  open: () => ({
    store: createActionStore<string, string>({ defect: String }),
    calls: [],
    views: new Map(),
    nextCall: 0,
  }),
  async act(app, a) {
    switch (a.op) {
      case "submit":
        return submit(app, a.key);
      case "answer":
        return answer(app, a.index, a.ok);
      case "mount":
        mount(app, a.key);
        break;
      case "unmount":
        unmount(app, a.key);
        break;
      case "reset":
        app.store.reset(a.key);
        break;
      case "rekey":
        rekey(app, a.from, a.to);
        break;
      case "submitMoving":
        return submitMoving(app, a.from, a.to);
      case "forgetSettled":
        return forgetSettled(app);
      case "forget":
        app.store.forget(a.key);

        for (const call of app.calls) if (call.key === a.key) call.orphan = true;
        break;
    }

    return { kind: "other", act: a };
  },
  observe: (app) => ({
    states: {
      "request:a": snapOf(app.store, "request:a"),
      "request:b": snapOf(app.store, "request:b"),
    },
    inFlight: app.calls.map((c) => ({ id: c.id, key: c.key, orphan: c.orphan })),
    views: [...app.views].map(([key, v]) => ({ key, shown: v.shown })),
  }),
  async close(app) {
    for (const call of app.calls.splice(0)) {
      call.resolve({ ok: false, error: "closed" });
      await call.done;
    }
  },
});

interface Expected {
  state: "idle" | "pending" | "done" | "failed";
  /** The call the record waits on; its reply alone settles it. */
  live: number | null;
  value: string | null;
  error: string | null;
}

/** This round's submits on a key: whether it was free when the round began, and how many ran. */
interface Round {
  free: boolean;
  submits: number;
  ran: number;
  forgot: boolean;
  /** A rekey from or to this key ran this round. */
  moved: boolean;
  /** The bulk forget dropped this key while the model still had it pending on this call. */
  droppedOnReply: number | null;
}

interface State {
  records: Record<Key, Expected>;
  /** The step `round` belongs to; a new step starts an empty one. */
  roundStep: number;
  round: Partial<Record<Key, Round>>;
}

const idle = (): Expected => ({ state: "idle", live: null, value: null, error: null });

const startRound = (state: State, step: number) => {
  if (state.roundStep === step) return;
  state.roundStep = step;
  state.round = {};
};

const roundOf = (state: State, key: Key): Round =>
  (state.round[key] ??= {
    free: state.records[key].state !== "pending",
    submits: 0,
    ran: 0,
    forgot: false,
    moved: false,
    droppedOnReply: null,
  });

/** A submit keeps the last answer and waits on its own call. */
const applySubmitted = (state: State, r: Extract<Reply, { kind: "submitted" }>) => {
  if (r.call === null) return;
  roundOf(state, r.key).ran++;
  state.records[r.key] = { ...state.records[r.key], state: "pending", live: r.call, error: null };

  if (r.movedTo !== undefined) applyRekey(state, r.key, r.movedTo);
};

/** Whether a forget or rekey this round touched `key`, so it may land on either side of a reply. */
const raced = (state: State, key: Key | undefined) => {
  const round = key === undefined ? undefined : state.round[key];

  return round !== undefined && (round.forgot || round.moved || round.droppedOnReply !== null);
};

const applyAnswered = (state: State, r: Extract<Reply, { kind: "answered" }>) => {
  // The record waiting on this call, wherever a rekey moved it; none if it was dropped.
  const key = KEYS.find((k) => state.records[k].live === r.call);

  if (!raced(state, r.key) && !raced(state, key))
    expect(r.kept, `run-answers-only-a-kept-reply:${r.key}`).toEqual(key !== undefined);

  if (key === undefined) return;
  const record = state.records[key];

  // The bulk forget ran after this reply landed in the store: the record ends up forgotten.
  if (state.round[key]?.droppedOnReply === r.call) {
    state.records[key] = idle();

    return;
  }

  state.records[key] = r.ok
    ? { state: "done", live: null, value: `sent ${r.call}`, error: null }
    : { state: "failed", live: null, value: record.value, error: `refused ${r.call}` };
};

const applyRekey = (state: State, from: Key, to: Key) => {
  if (from === to) return;
  state.records[to] = state.records[from];
  state.records[from] = idle();
};

/**
 * The model decides what a bulk forget drops: every settled record. One still pending in the
 * model may read as settled only when its reply raced the forget in this round.
 */
const applyForgotSettled = (state: State, settled: ReadonlyArray<Key>) => {
  for (const key of KEYS) {
    const record = state.records[key];
    const seenSettled = settled.includes(key);

    if (record.state !== "pending") {
      expect(seenSettled, `forget-settled-drops-every-settled-record:${key}`).toEqual(true);
      state.records[key] = idle();
    } else if (seenSettled) roundOf(state, key).droppedOnReply = record.live;
  }
};

const applyOther = (state: State, a: Act) => {
  if (a.op === "rekey") applyRekey(state, a.from, a.to);

  if (a.op === "forget") state.records[a.key] = idle();

  if (a.op === "reset" && state.records[a.key].state !== "pending") state.records[a.key] = idle();
};

export default test<Act, State, { store: typeof storeHost }>({
  id: "view-state-action-store",
  maxSteps: 14,
  concurrency: 2,
  hosts: { store: storeHost },
  state: () => ({ records: { "request:a": idle(), "request:b": idle() }, roundStep: 0, round: {} }),
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.store;

    const out: Choice<Act>[] = KEYS.flatMap((key) => [
      choice<Act>({ op: "submit", key }, 4),
      choice<Act>({ op: "mount", key }, 2),
      choice<Act>({ op: "unmount", key }, 2),
      choice<Act>({ op: "reset", key }),
      choice<Act>({ op: "forget", key }),
      ...KEYS.flatMap((to) =>
        to === key
          ? []
          : [
              choice<Act>({ op: "rekey", from: key, to }),
              choice<Act>({ op: "submitMoving", from: key, to }),
            ]
      ),
    ]);

    out.push(choice<Act>({ op: "forgetSettled" }));

    for (let index = 0; index < snap.inFlight.length; index++) {
      out.push(choice<Act>({ op: "answer", index, ok: true }, 3));
      out.push(choice<Act>({ op: "answer", index, ok: false }, 3));
    }

    return out;
  },
  act(w, a) {
    // The model, not the store, decides whether a submit had to run: one on a free record must.
    startRound(w.state, w.step);

    if (a.op === "submit") roundOf(w.state, a.key).submits++;

    if (a.op === "submitMoving") {
      roundOf(w.state, a.from).moved = true;
      roundOf(w.state, a.to).moved = true;
    }

    if (a.op === "forget") roundOf(w.state, a.key).forgot = true;

    if (a.op === "rekey") {
      roundOf(w.state, a.from).moved = true;
      roundOf(w.state, a.to).moved = true;
    }

    w.hosts.store.send(a);
  },
  reply(w, _sent, raw) {
    // SAFETY: storeHost.act only returns Reply values.
    const r = raw as Reply;

    if (r.kind === "submitted") applySubmitted(w.state, r);
    else if (r.kind === "answered") applyAnswered(w.state, r);
    else if (r.kind === "forgotSettled") applyForgotSettled(w.state, r.settled);
    else applyOther(w.state, r.act);
  },
  check(w) {
    const snap = w.snapshots.store;

    for (const key of KEYS) {
      const round = w.state.roundStep === w.step ? w.state.round[key] : undefined;

      if (round !== undefined && round.free && !round.moved && round.submits > 0)
        expect(round.ran, `a-submit-on-a-free-record-runs:${key}`).toEqual(1);
    }

    for (const key of KEYS) {
      const { live: _live, ...expected } = w.state.records[key];

      expect(snap.states[key], `outcome-on-its-own-record:${key}`).toEqual(expected);
    }

    for (const key of KEYS) {
      const running = snap.inFlight.filter((c) => c.key === key && !c.orphan).length;

      expect(running <= 1, `one-send-in-flight-per-record:${key}`).toEqual(true);
    }

    for (const view of snap.views)
      expect(view.shown, "a-remounted-view-shows-the-store").toEqual(snap.states[view.key].state);
  },
});
