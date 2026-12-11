/**
 * Requests' send store under interleavings (08-1, ENG-1522): two sends on one Request in one
 * round (⌘↵ twice), replies in any order, picking a Send from the send log mid-flight, saving a
 * Request under a new name mid-flight, views unmounting and remounting, and clearing the session.
 */
import { Send, SessionId, TraceId } from "@polaris/protocol";
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import type { Outcome } from "@polaris/view-state";
import { Option } from "effect";
import type { IpcError } from "../../../../shared/api.ts";
import { refString } from "./draft.ts";
import { sendKey, sends, sendSnapshot } from "./send.ts";
import { dispatchSend, shownSend } from "./sendAction.ts";
import { clearSendLogView, openSend } from "./sendLogView.ts";
import { clearRequestsView, dropDraft, openRequest, requestsView } from "./store.ts";

const AT = { hostKey: "host-a", sessionId: SessionId.make("s-tear-requests") };

interface Ref {
  readonly file: string;
  readonly name: string;
}

const REFS = {
  "req:a": { file: "http/invoices.http", name: "Void invoice" },
  "req:b": { file: "http/invoices.http", name: "List overdue" },
} as const;

const KEYS = ["req:a", "req:b"] as const;

type Key = (typeof KEYS)[number];

const makeSend = (id: string, key: Key, ref: Ref) =>
  new Send({
    id,
    checkout: "/tmp/checkout",
    requestRef: ref,
    environment: "dev",
    method: "POST",
    url: `http://localhost:4000/${key}`,
    requestHeaders: [],
    status: 200,
    statusText: "OK",
    responseHeaders: [],
    responseBody: `{"id":"${id}"}`,
    responseTruncated: false,
    durationMs: 12,
    traceId: TraceId.make("4f1c9a2e4f1c9a2e4f1c9a2e4f1c9a2e"),
    startedAt: "2026-11-09T14:02:11.000Z",
    by: { kind: "user", sessionId: AT.sessionId },
    outcome: "ok",
  });

interface Call {
  readonly id: number;
  readonly key: Key;
  readonly resolve: (outcome: Outcome<Send, IpcError>) => void;
  readonly done: Promise<Option.Option<Outcome<Send, IpcError>>>;
  orphan: boolean;
}

interface View {
  sending: boolean;
  readonly stop: () => void;
}

interface App {
  readonly calls: Call[];
  readonly views: Map<Key, View>;
  /** Each Request's current name: a save under a new name re-keys it. */
  readonly refs: Record<Key, Ref>;
  nextCall: number;
  nextPick: number;
  nextName: number;
}

const requestKeyOf = (app: App, key: Key) => refString(app.refs[key]);

type Act =
  | { readonly op: "send"; readonly key: Key }
  | { readonly op: "answer"; readonly index: number; readonly ok: boolean }
  | { readonly op: "pickLog"; readonly key: Key }
  | { readonly op: "rename"; readonly key: Key }
  | { readonly op: "mount"; readonly key: Key }
  | { readonly op: "unmount"; readonly key: Key }
  | { readonly op: "clearSession" };

type Reply =
  | { readonly kind: "submitted"; readonly key: Key; readonly call: number | null }
  | {
      readonly kind: "answered";
      readonly key: Key;
      readonly call: number;
      readonly ok: boolean;
      readonly kept: boolean;
    }
  | { readonly kind: "picked"; readonly key: Key; readonly id: string }
  | { readonly kind: "other"; readonly act: Act };

interface Snap {
  readonly states: Readonly<
    Record<Key, { readonly sending: boolean; readonly shownId: string | null }>
  >;
  readonly inFlight: ReadonlyArray<{
    readonly id: number;
    readonly key: Key;
    readonly orphan: boolean;
  }>;
  readonly views: ReadonlyArray<{ readonly key: Key; readonly sending: boolean }>;
}

const snapOf = (app: App, key: Key) => {
  const rk = requestKeyOf(app, key);
  const snap = sendSnapshot(AT, rk);
  const shown = shownSend(requestsView(AT), snap, sendKey(AT, rk));

  return { sending: snap.value === "pending", shownId: shown?.id ?? null };
};

const submit = (app: App, key: Key): Reply => {
  let call: number | null = null;
  let resolve: (outcome: Outcome<Send, IpcError>) => void = () => undefined;

  const done = dispatchSend(AT, requestKeyOf(app, key), () => {
    call = ++app.nextCall;

    return new Promise((r) => {
      resolve = r;
    });
  });

  if (call !== null) app.calls.push({ id: call, key, resolve, done, orphan: false });

  return { kind: "submitted", key, call };
};

const answer = async (app: App, index: number, ok: boolean): Promise<Reply> => {
  const [call] = app.calls.splice(index, 1);

  if (call === undefined) return { kind: "other", act: { op: "answer", index, ok } };

  call.resolve(
    ok
      ? { ok: true, value: makeSend(`live-${call.id}`, call.key, app.refs[call.key]) }
      : { ok: false, error: { code: "Unavailable", message: `failed-${call.id}` } }
  );
  const result = await call.done;

  return {
    kind: "answered",
    key: call.key,
    call: call.id,
    ok,
    kept: Option.isOption(result) && Option.isSome(result),
  };
};

const mount = (app: App, key: Key) => {
  if (app.views.has(key)) return;
  const pending = () => sendSnapshot(AT, requestKeyOf(app, key)).value === "pending";

  const view: View = {
    sending: pending(),
    stop: sends.subscribe(() => {
      view.sending = pending();
    }),
  };

  app.views.set(key, view);
};

const unmount = (app: App, key: Key) => {
  app.views.get(key)?.stop();
  app.views.delete(key);
};

/** Saves the Request under a new name, as ⌘S does after a rename or a `new:` draft's first save. */
const rename = (app: App, key: Key) => {
  const from = requestKeyOf(app, key);

  app.refs[key] = { file: REFS[key].file, name: `${REFS[key].name} ${++app.nextName}` };
  openRequest(AT, from);
  dropDraft(AT, from, requestKeyOf(app, key));
};

const sendHost = host<App, Act, Reply, Snap>({
  open: () => {
    clearRequestsView(AT);
    clearSendLogView(AT);

    return {
      calls: [],
      views: new Map(),
      refs: { ...REFS },
      nextCall: 0,
      nextPick: 0,
      nextName: 0,
    };
  },
  async act(app, a) {
    switch (a.op) {
      case "send":
        return submit(app, a.key);
      case "answer":
        return answer(app, a.index, a.ok);
      case "pickLog": {
        const id = `log-${++app.nextPick}`;

        openSend(AT, makeSend(id, a.key, app.refs[a.key]), new Set());

        return { kind: "picked", key: a.key, id };
      }

      case "rename":
        rename(app, a.key);
        break;
      case "mount":
        mount(app, a.key);
        break;
      case "unmount":
        unmount(app, a.key);
        break;
      case "clearSession":
        clearRequestsView(AT);
        clearSendLogView(AT);

        for (const call of app.calls) call.orphan = true;
        break;
    }

    return { kind: "other", act: a };
  },
  observe: (app) => ({
    states: { "req:a": snapOf(app, "req:a"), "req:b": snapOf(app, "req:b") },
    inFlight: app.calls.map((c) => ({ id: c.id, key: c.key, orphan: c.orphan })),
    views: [...app.views].map(([key, v]) => ({ key, sending: v.sending })),
  }),
  async close(app) {
    for (const view of app.views.values()) view.stop();
    app.views.clear();

    for (const call of app.calls.splice(0)) {
      call.resolve({ ok: false, error: { code: "Unavailable", message: "closed" } });
      await call.done;
    }

    clearRequestsView(AT);
    clearSendLogView(AT);
  },
});

interface Expected {
  sending: boolean;
  live: number | null;
  livePickedBefore: string | null;
  lastLiveId: string | null;
  pickedId: string | null;
}

interface Round {
  free: boolean;
  submits: number;
  ran: number;
  cleared: boolean;
}

interface State {
  records: Record<Key, Expected>;
  roundStep: number;
  round: Partial<Record<Key, Round>>;
}

const empty = (): Expected => ({
  sending: false,
  live: null,
  livePickedBefore: null,
  lastLiveId: null,
  pickedId: null,
});

const startRound = (state: State, step: number) => {
  if (state.roundStep === step) return;
  state.roundStep = step;
  state.round = {};
};

const roundOf = (state: State, key: Key): Round =>
  (state.round[key] ??= {
    free: !state.records[key].sending,
    submits: 0,
    ran: 0,
    cleared: false,
  });

const applySubmitted = (state: State, r: Extract<Reply, { kind: "submitted" }>) => {
  if (r.call === null) return;
  roundOf(state, r.key).ran++;
  const rec = state.records[r.key];

  state.records[r.key] = { ...rec, sending: true, live: r.call, livePickedBefore: rec.pickedId };
};

const applyAnswered = (state: State, r: Extract<Reply, { kind: "answered" }>) => {
  const rec = state.records[r.key];
  const counts = rec.live === r.call;

  if (state.round[r.key]?.cleared !== true)
    expect(r.kept, `run-answers-only-live-send:${r.key}`).toEqual(counts);

  if (!counts) return;

  const pickedId = r.ok && rec.pickedId === rec.livePickedBefore ? null : rec.pickedId;

  state.records[r.key] = {
    sending: false,
    live: null,
    livePickedBefore: null,
    lastLiveId: r.ok ? `live-${r.call}` : rec.lastLiveId,
    pickedId,
  };
};

const applyReply = (state: State, r: Reply) => {
  if (r.kind === "submitted") return applySubmitted(state, r);

  if (r.kind === "answered") return applyAnswered(state, r);

  if (r.kind === "picked") {
    state.records[r.key] = { ...state.records[r.key], pickedId: r.id };

    return;
  }

  if (r.act.op === "clearSession") state.records = { "req:a": empty(), "req:b": empty() };
};

export default test<Act, State, { sends: typeof sendHost }>({
  id: "requests-send-double-press",
  maxSteps: 14,
  concurrency: 2,
  hosts: { sends: sendHost },
  state: () => ({ records: { "req:a": empty(), "req:b": empty() }, roundStep: 0, round: {} }),
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.sends;

    const out: Choice<Act>[] = [
      ...KEYS.flatMap((key) => [
        choice<Act>({ op: "send", key }, 5),
        choice<Act>({ op: "pickLog", key }, 2),
        choice<Act>({ op: "rename", key }, 2),
        choice<Act>({ op: "mount", key }, 2),
        choice<Act>({ op: "unmount", key }, 2),
      ]),
      choice<Act>({ op: "clearSession" }),
    ];

    for (let index = 0; index < snap.inFlight.length; index++) {
      out.push(choice<Act>({ op: "answer", index, ok: true }, 3));
      out.push(choice<Act>({ op: "answer", index, ok: false }, 2));
    }

    return out;
  },
  act(w, a) {
    startRound(w.state, w.step);

    if (a.op === "send") roundOf(w.state, a.key).submits++;

    if (a.op === "clearSession") for (const key of KEYS) roundOf(w.state, key).cleared = true;
    w.hosts.sends.send(a);
  },
  reply(w, _sent, raw) {
    // SAFETY: sendHost.act only returns Reply values.
    applyReply(w.state, raw as Reply);
  },
  check(w) {
    const snap = w.snapshots.sends;

    for (const key of KEYS) {
      const round = w.state.roundStep === w.step ? w.state.round[key] : undefined;

      if (round !== undefined && round.free && !round.cleared && round.submits > 0)
        expect(round.ran, `a-send-on-a-free-request-runs-once:${key}`).toEqual(1);

      const running = snap.inFlight.filter((c) => c.key === key && !c.orphan).length;

      expect(running <= 1, `one-send-in-flight-per-request:${key}`).toEqual(true);

      const rec = w.state.records[key];

      expect(snap.states[key], `shown-send-matches-model:${key}`).toEqual({
        sending: rec.sending,
        shownId: rec.pickedId ?? rec.lastLiveId,
      });
    }

    for (const view of snap.views)
      expect(view.sending, "remounted-view-matches-store").toEqual(snap.states[view.key].sending);
  },
});
