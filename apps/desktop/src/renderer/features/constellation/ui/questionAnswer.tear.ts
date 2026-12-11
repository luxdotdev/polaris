/**
 * Interleaving model (ADR 0143) for answering questions to the user (02-8): two questions,
 * sends and replies in any order, Cancel and typing mid-send, and a question that closes
 * (its event folded) before its reply.
 */
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import { Option } from "effect";
import { createQuestionAnswerStore, type QuestionAnswerStore } from "./questionAnswer.ts";

const KEYS = ["q:a", "q:b"] as const;

type Key = (typeof KEYS)[number];

const TEXTS = ["Yes", " "] as const;

interface Call {
  readonly id: number;
  readonly key: Key;
  readonly text: string;
  readonly resolve: (sent: boolean) => void;
  readonly done: Promise<Option.Option<boolean>>;
  orphan: boolean;
}

interface App {
  readonly store: QuestionAnswerStore;
  readonly calls: Call[];
  nextCall: number;
}

type Act =
  | { readonly op: "open"; readonly key: Key }
  | { readonly op: "type"; readonly key: Key; readonly text: string }
  | { readonly op: "cancel"; readonly key: Key }
  | { readonly op: "submit"; readonly key: Key }
  /** A send whose task throws before its Promise (`throw`) or rejects (`reject`). */
  | { readonly op: "broken"; readonly key: Key; readonly how: "throw" | "reject" }
  | { readonly op: "answer"; readonly index: number; readonly ok: boolean }
  | { readonly op: "close"; readonly key: Key };

type Reply =
  | { readonly kind: "submitted"; readonly key: Key; readonly call: number | null }
  | {
      readonly kind: "answered";
      readonly key: Key;
      readonly call: number;
      readonly ok: boolean;
      readonly kept: boolean;
    }
  | { readonly kind: "broke"; readonly key: Key; readonly ran: boolean }
  | { readonly kind: "other"; readonly act: Act };

interface SnapEntry {
  readonly state: string;
  readonly text: string;
}

interface Snap {
  readonly states: Readonly<Record<Key, SnapEntry>>;
  readonly inFlight: ReadonlyArray<{
    readonly key: Key;
    readonly text: string;
    readonly orphan: boolean;
  }>;
}

const submit = (app: App, key: Key): Reply => {
  let call: number | null = null;
  let resolve: (sent: boolean) => void = () => undefined;
  let text = "";

  const done = app.store.submit(key, (sent) => {
    call = ++app.nextCall;
    text = sent;

    return new Promise((r) => {
      resolve = r;
    });
  });

  if (call !== null) app.calls.push({ id: call, key, text, resolve, done, orphan: false });

  return { kind: "submitted", key, call };
};

/** A send whose task breaks: it throws before returning its Promise, or its Promise rejects. */
const broken = (app: App, key: Key, how: "throw" | "reject"): Reply => {
  let ran = false;

  void app.store.submit(key, () => {
    ran = true;

    if (how === "throw") throw new Error("bridge gone");

    return Promise.reject(new Error("refused"));
  });

  return { kind: "broke", key, ran };
};

const answer = async (app: App, index: number, ok: boolean): Promise<Reply> => {
  const [call] = app.calls.splice(index, 1);

  if (call === undefined) return { kind: "other", act: { op: "answer", index, ok } };
  call.resolve(ok);
  const result = await call.done;

  return { kind: "answered", key: call.key, call: call.id, ok, kept: Option.isSome(result) };
};

const questionHost = host<App, Act, Reply, Snap>({
  open: () => ({ store: createQuestionAnswerStore(), calls: [], nextCall: 0 }),
  async act(app, a) {
    switch (a.op) {
      case "submit":
        return submit(app, a.key);
      case "answer":
        return answer(app, a.index, a.ok);
      case "broken":
        return broken(app, a.key, a.how);
      case "open":
        app.store.open(a.key);
        break;
      case "type":
        app.store.type(a.key, a.text);
        break;
      case "cancel":
        app.store.cancel(a.key);
        break;
      case "close":
        app.store.forget(a.key);

        for (const call of app.calls) if (call.key === a.key) call.orphan = true;
        break;
    }

    return { kind: "other", act: a };
  },
  observe: (app) => ({
    // SAFETY: the entries are built from KEYS, one per key.
    states: Object.fromEntries(
      KEYS.map((key) => {
        const s = app.store.get(key);

        return [key, { state: s.value, text: s.context.text }];
      })
    ) as Record<Key, SnapEntry>,
    inFlight: app.calls.map((c) => ({ key: c.key, text: c.text, orphan: c.orphan })),
  }),
  async close(app) {
    for (const call of app.calls.splice(0)) {
      call.resolve(false);
      await call.done;
    }
  },
});

interface Expected {
  state: "asked" | "answering" | "sending" | "sent";
  text: string;
  live: number | null;
  /** A broken send in flight: it settles as a refusal before the round's check. */
  broken?: true;
}

interface State {
  records: Record<Key, Expected>;
  closedThisRound: Partial<Record<Key, boolean>>;
  roundStep: number;
}

const asked = (): Expected => ({ state: "asked", text: "", live: null });

/** A broken send never stays sending: by the round's end it is back to answering, text kept. */
const settled = (r: Expected): Expected =>
  r.broken === true ? { state: "answering", text: r.text, live: null } : r;

const applyAct = (records: Record<Key, Expected>, a: Act) => {
  if (a.op === "answer" || a.op === "submit" || a.op === "broken") return;
  const r = records[a.key];

  if (a.op === "close") records[a.key] = asked();
  else if (a.op === "open" && r.state === "asked") records[a.key] = { ...r, state: "answering" };
  else if (a.op === "type" && r.state === "answering") records[a.key] = { ...r, text: a.text };
  else if (a.op === "cancel" && r.state === "answering") records[a.key] = asked();
};

const applyReply = (state: State, r: Reply) => {
  if (r.kind === "other") return applyAct(state.records, r.act);
  const prev = state.records[r.key];

  if (r.kind === "submitted") {
    const may = prev.state === "answering" && prev.text.trim() !== "";

    expect(r.call !== null, `submit-runs-iff-text-and-answering:${r.key}`).toEqual(may);

    if (r.call !== null) state.records[r.key] = { ...prev, state: "sending", live: r.call };

    return;
  }

  if (r.kind === "broke") {
    const may = prev.state === "answering" && prev.text.trim() !== "";

    expect(r.ran, `broken-send-runs-iff-text-and-answering:${r.key}`).toEqual(may);

    if (r.ran) state.records[r.key] = { ...prev, state: "sending", live: null, broken: true };

    return;
  }

  const counts = prev.live === r.call;

  if (state.closedThisRound[r.key] !== true)
    expect(r.kept, `reply-kept-only-for-its-send:${r.key}`).toEqual(counts);

  if (counts) state.records[r.key] = { ...prev, state: r.ok ? "sent" : "answering", live: null };
};

export default test<Act, State, { questions: typeof questionHost }>({
  id: "constellation-question-answer-store",
  maxSteps: 14,
  concurrency: 2,
  hosts: { questions: questionHost },
  state: () => ({
    records: { "q:a": asked(), "q:b": asked() },
    closedThisRound: {},
    roundStep: 0,
  }),
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = KEYS.flatMap((key) => [
      choice<Act>({ op: "open", key }, 3),
      ...TEXTS.map((text) => choice<Act>({ op: "type", key, text }, 2)),
      choice<Act>({ op: "cancel", key }, 2),
      choice<Act>({ op: "submit", key }, 3),
      choice<Act>({ op: "broken", key, how: "throw" }),
      choice<Act>({ op: "broken", key, how: "reject" }),
      choice<Act>({ op: "close", key }),
    ]);

    for (let index = 0; index < w.snapshots.questions.inFlight.length; index++) {
      out.push(choice<Act>({ op: "answer", index, ok: true }, 4));
      out.push(choice<Act>({ op: "answer", index, ok: false }, 4));
    }

    return out;
  },
  act(w, a) {
    if (w.state.roundStep !== w.step) {
      w.state.roundStep = w.step;
      w.state.closedThisRound = {};

      for (const key of KEYS) w.state.records[key] = settled(w.state.records[key]);
    }

    if (a.op === "close") w.state.closedThisRound[a.key] = true;
    w.hosts.questions.send(a);
  },
  reply(w, _sent, raw) {
    // SAFETY: questionHost.act only returns Reply values.
    applyReply(w.state, raw as Reply);
  },
  check(w) {
    const snap = w.snapshots.questions;

    for (const key of KEYS) {
      const { live: _live, broken: _broken, ...expected } = settled(w.state.records[key]);

      expect(snap.states[key], `store-matches-model:${key}`).toEqual(expected);

      const running = snap.inFlight.filter((c) => c.key === key && !c.orphan);

      expect(running.length <= 1, `one-answer-in-flight-per-question:${key}`).toEqual(true);
      expect(
        running.every((c) => c.text.trim() !== ""),
        `no-blank-answer-sent:${key}`
      ).toEqual(true);
    }
  },
});
