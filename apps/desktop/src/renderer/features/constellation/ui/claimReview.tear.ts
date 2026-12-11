/**
 * Interleaving model (ADR 0143) for the keyed Claim review store: concurrent submits from the
 * row button and ClaimCard, out-of-order replies, remounts while pending, Cancel, amendments
 * and forgotten Attempts.
 */
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import { Option } from "effect";
import type { RefusalCopy } from "../model/index.ts";
import type { ReviewMode } from "../state.ts";
import { type ClaimReviewStore, createClaimReviewStore } from "./claimReview.ts";

const ATTEMPTS = ["att:a", "att:b"] as const;

type AttemptKey = (typeof ATTEMPTS)[number];

const HEADS = ["h1", "h2"] as const;

type Head = (typeof HEADS)[number];

const KINDS: ReadonlyArray<ReviewMode> = ["approve", "accept", "send-back"];

interface Call {
  readonly id: number;
  readonly key: AttemptKey;
  readonly kind: ReviewMode;
  readonly head: Head;
  readonly resolve: (refusal: RefusalCopy | null) => void;
  readonly done: Promise<Option.Option<RefusalCopy | null>>;
  orphan: boolean;
}

interface View {
  shown: string;
  readonly stop: () => void;
}

interface App {
  readonly store: ClaimReviewStore;
  readonly calls: Call[];
  readonly views: Map<AttemptKey, View>;
  nextCall: number;
}

type Act =
  | {
      readonly op: "submit";
      readonly key: AttemptKey;
      readonly kind: ReviewMode;
      readonly head: Head;
    }
  | { readonly op: "answer"; readonly index: number; readonly ok: boolean }
  | { readonly op: "cancel"; readonly key: AttemptKey }
  | { readonly op: "clearRefusal"; readonly key: AttemptKey }
  | { readonly op: "mount"; readonly key: AttemptKey }
  | { readonly op: "unmount"; readonly key: AttemptKey }
  | { readonly op: "forget"; readonly key: AttemptKey };

type Reply =
  | {
      readonly kind: "submitted";
      readonly key: AttemptKey;
      readonly mode: ReviewMode;
      readonly head: Head;
      readonly call: number | null;
    }
  | {
      readonly kind: "answered";
      readonly key: AttemptKey;
      readonly mode: ReviewMode;
      readonly head: Head;
      readonly call: number;
      readonly ok: boolean;
      readonly kept: boolean;
    }
  | { readonly kind: "other"; readonly act: Act };

interface SnapEntry {
  readonly state: string;
  readonly pendingKind: ReviewMode | null;
  readonly approvedHead: string | null;
  readonly refusalHead: string | null;
}

interface Snap {
  readonly states: Readonly<Record<AttemptKey, SnapEntry>>;
  readonly inFlight: ReadonlyArray<{
    readonly id: number;
    readonly key: AttemptKey;
    readonly orphan: boolean;
  }>;
  readonly views: ReadonlyArray<{ readonly key: AttemptKey; readonly shown: string }>;
}

const snapOf = (store: ClaimReviewStore, key: AttemptKey): SnapEntry => {
  const s = store.get(key);

  return {
    state: s.value,
    pendingKind: s.context.pendingKind,
    approvedHead: s.context.approvedHead,
    refusalHead: s.context.refusal?.head ?? null,
  };
};

const submit = (app: App, key: AttemptKey, mode: ReviewMode, head: Head): Reply => {
  let call: number | null = null;
  let resolve: (refusal: RefusalCopy | null) => void = () => undefined;

  const done = app.store.submit(key, mode, head, () => {
    call = ++app.nextCall;

    return new Promise((r) => {
      resolve = r;
    });
  });

  if (call !== null)
    app.calls.push({ id: call, key, kind: mode, head, resolve, done, orphan: false });

  return { kind: "submitted", key, mode, head, call };
};

const answer = async (app: App, index: number, ok: boolean): Promise<Reply> => {
  const [call] = app.calls.splice(index, 1);

  if (call === undefined) return { kind: "other", act: { op: "answer", index, ok } };
  call.resolve(ok ? null : { message: `refused ${call.id}`, offerApprove: call.kind === "accept" });
  const result = await call.done;

  return {
    kind: "answered",
    key: call.key,
    mode: call.kind,
    head: call.head,
    call: call.id,
    ok,
    kept: Option.isOption(result) && Option.isSome(result),
  };
};

const mount = (app: App, key: AttemptKey) => {
  if (app.views.has(key)) return;

  const view: View = {
    shown: app.store.get(key).value,
    stop: app.store.subscribe(() => {
      view.shown = app.store.get(key).value;
    }),
  };

  app.views.set(key, view);
};

const unmount = (app: App, key: AttemptKey) => {
  app.views.get(key)?.stop();
  app.views.delete(key);
};

const reviewHost = host<App, Act, Reply, Snap>({
  open: () => ({
    store: createClaimReviewStore(),
    calls: [],
    views: new Map(),
    nextCall: 0,
  }),
  async act(app, a) {
    switch (a.op) {
      case "submit":
        return submit(app, a.key, a.kind, a.head);
      case "answer":
        return answer(app, a.index, a.ok);
      case "cancel":
        app.store.cancel(a.key);
        break;
      case "clearRefusal":
        app.store.clearRefusal(a.key);
        break;
      case "mount":
        mount(app, a.key);
        break;
      case "unmount":
        unmount(app, a.key);
        break;
      case "forget":
        app.store.forget(a.key);

        for (const call of app.calls) if (call.key === a.key) call.orphan = true;
        break;
    }

    return { kind: "other", act: a };
  },
  observe: (app) => ({
    states: {
      "att:a": snapOf(app.store, "att:a"),
      "att:b": snapOf(app.store, "att:b"),
    },
    inFlight: app.calls.map((c) => ({ id: c.id, key: c.key, orphan: c.orphan })),
    views: [...app.views].map(([key, v]) => ({ key, shown: v.shown })),
  }),
  async close(app) {
    for (const call of app.calls.splice(0)) {
      call.resolve({ message: "closed", offerApprove: false });
      await call.done;
    }
  },
});

interface Expected {
  state: "idle" | "dismissed" | "submitting" | "approved" | "refused" | "settled";
  live: number | null;
  pendingKind: ReviewMode | null;
  approvedHead: string | null;
  refusalHead: string | null;
}

interface Round {
  eligible: boolean;
  ran: number;
  forgot: boolean;
}

interface State {
  records: Record<AttemptKey, Expected>;
  roundStep: number;
  round: Partial<Record<AttemptKey, Round>>;
}

const idle = (): Expected => ({
  state: "idle",
  live: null,
  pendingKind: null,
  approvedHead: null,
  refusalHead: null,
});

const canSubmit = (r: Expected, kind: ReviewMode, head: Head) =>
  r.state !== "submitting" &&
  r.state !== "settled" &&
  !(kind === "approve" && r.approvedHead === head);

const startRound = (state: State, step: number) => {
  if (state.roundStep === step) return;
  state.roundStep = step;
  state.round = {};
};

const roundOf = (state: State, key: AttemptKey): Round =>
  (state.round[key] ??= { eligible: false, ran: 0, forgot: false });

const applySubmitted = (state: State, r: Extract<Reply, { kind: "submitted" }>) => {
  if (r.call === null) return;
  roundOf(state, r.key).ran++;
  const prev = state.records[r.key];

  state.records[r.key] = {
    state: "submitting",
    live: r.call,
    pendingKind: r.mode,
    approvedHead: prev.approvedHead,
    refusalHead: null,
  };
};

const applyAnswered = (state: State, r: Extract<Reply, { kind: "answered" }>) => {
  const prev = state.records[r.key];
  const counts = prev.live === r.call;

  if (state.round[r.key]?.forgot !== true)
    expect(r.kept, `submit-answers-only-when-kept:${r.key}`).toEqual(counts);

  if (!counts) return;

  if (r.ok) {
    state.records[r.key] =
      r.mode === "approve"
        ? {
            state: "approved",
            live: null,
            pendingKind: null,
            approvedHead: r.head,
            refusalHead: null,
          }
        : {
            state: "settled",
            live: null,
            pendingKind: null,
            approvedHead: prev.approvedHead,
            refusalHead: null,
          };

    return;
  }

  state.records[r.key] = {
    state: "refused",
    live: null,
    pendingKind: null,
    approvedHead: prev.approvedHead,
    refusalHead: r.mode === "accept" ? r.head : null,
  };
};

const applyOther = (state: State, a: Act) => {
  if (a.op === "forget") {
    state.records[a.key] = idle();

    return;
  }

  if (a.op === "cancel") {
    const r = state.records[a.key];

    if (r.state === "idle" || r.state === "approved" || r.state === "refused")
      state.records[a.key] = { ...r, state: "dismissed", refusalHead: null };

    return;
  }

  if (a.op === "clearRefusal") {
    const r = state.records[a.key];

    if (r.state === "refused")
      state.records[a.key] = {
        ...r,
        state: r.approvedHead !== null ? "approved" : "idle",
        refusalHead: null,
      };
  }
};

export default test<Act, State, { review: typeof reviewHost }>({
  id: "constellation-claim-review-store",
  maxSteps: 14,
  concurrency: 2,
  hosts: { review: reviewHost },
  state: () => ({ records: { "att:a": idle(), "att:b": idle() }, roundStep: 0, round: {} }),
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.review;

    const out: Choice<Act>[] = ATTEMPTS.flatMap((key) => [
      ...KINDS.flatMap((kind) =>
        HEADS.map((head) => choice<Act>({ op: "submit", key, kind, head }, 2))
      ),
      choice<Act>({ op: "cancel", key }, 2),
      choice<Act>({ op: "clearRefusal", key }),
      choice<Act>({ op: "mount", key }, 2),
      choice<Act>({ op: "unmount", key }, 2),
      choice<Act>({ op: "forget", key }),
    ]);

    for (let index = 0; index < snap.inFlight.length; index++) {
      out.push(choice<Act>({ op: "answer", index, ok: true }, 4));
      out.push(choice<Act>({ op: "answer", index, ok: false }, 4));
    }

    return out;
  },
  act(w, a) {
    startRound(w.state, w.step);

    if (a.op === "submit" && canSubmit(w.state.records[a.key], a.kind, a.head))
      roundOf(w.state, a.key).eligible = true;

    if (a.op === "forget") roundOf(w.state, a.key).forgot = true;
    w.hosts.review.send(a);
  },
  reply(w, _sent, raw) {
    // SAFETY: reviewHost.act only returns Reply values.
    const r = raw as Reply;

    if (r.kind === "submitted") applySubmitted(w.state, r);
    else if (r.kind === "answered") applyAnswered(w.state, r);
    else applyOther(w.state, r.act);
  },
  check(w) {
    const snap = w.snapshots.review;

    for (const key of ATTEMPTS) {
      const round = w.state.roundStep === w.step ? w.state.round[key] : undefined;

      // In a round with an eligible submit (and no racing forget/cancel/answer), exactly one submit ran.
      if (round !== undefined && round.eligible && !round.forgot)
        expect(round.ran <= 1, `at-most-one-submit-per-round:${key}`).toEqual(true);
    }

    for (const key of ATTEMPTS) {
      const { live: _live, ...expected } = w.state.records[key];

      expect(snap.states[key], `store-matches-model:${key}`).toEqual(expected);
    }

    for (const key of ATTEMPTS) {
      const running = snap.inFlight.filter((c) => c.key === key && !c.orphan).length;

      expect(running <= 1, `one-review-in-flight-per-attempt:${key}`).toEqual(true);
    }

    for (const view of snap.views)
      expect(view.shown, "remounted-view-matches-store").toEqual(snap.states[view.key].state);
  },
});
