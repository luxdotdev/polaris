/**
 * Questions to the reviewer (19-5) under interleavings: replies in any order, the reviewer's
 * answers before or after its reply, a resubscribe whose snapshot drops old Turns, a feed that
 * stops, the Host away and back, and the screen gone between a question and its answer.
 */
import { assert, choice, type Choice, host, test } from "@anomaly/tear/mbt";
import { type SessionStreamItem, TurnItem } from "@polaris/protocol";
import { snapshot, turn } from "../../thread/daemon.testing.ts";
import { type AskReply, createAsks, type FollowSession } from "./asks.ts";

const SCOPE = { hostId: "h-1", summaryId: "sum-1" };

const at = "2026-10-29T10:00:00.000Z";

/** Question `i` goes to session rs-(i % 2), answered in Turn i. */
const sessionOf = (i: number) => `rs-${i % 2}`;

const textOf = (i: number) => `answer ${i}`;

interface Pending {
  readonly i: number;
  readonly reply: PromiseWithResolvers<AskReply>;
}

interface App {
  readonly asks: ReturnType<typeof createAsks>;
  readonly pending: Pending[];
  readonly feeds: Map<string, { item: (i: SessionStreamItem) => void; end: () => void }>;
  /** Questions asked, in order; their entries are in the same order. */
  asked: number;
  /** Turns the reviewer has answered. */
  readonly done: Set<number>;
  /** Questions the Host took. */
  readonly taken: Set<number>;
  /** Sessions whose feed dropped old Turns or stopped: their answers may be lost. */
  readonly lossy: Set<string>;
  connected: boolean;
  mounted: boolean;
  following: string;
  stops: Array<() => void>;
  /** The answer each question first showed, which it must keep. */
  readonly kept: Map<number, string>;
}

type Act =
  | { readonly op: "ask" }
  | { readonly op: "reply"; readonly index: number; readonly ok: boolean }
  | { readonly op: "answer"; readonly i: number }
  | { readonly op: "trim"; readonly session: string }
  | { readonly op: "end"; readonly session: string }
  | { readonly op: "away" }
  | { readonly op: "back" }
  | { readonly op: "unmount" }
  | { readonly op: "mount" };

interface Snap {
  readonly connected: boolean;
  readonly mounted: boolean;
  readonly asked: number;
  readonly pending: ReadonlyArray<number>;
  readonly feeds: ReadonlyArray<string>;
  readonly answers: ReadonlyArray<{ readonly kind: string; readonly text: string | null }>;
  readonly replied: ReadonlyArray<boolean>;
  readonly kept: ReadonlyArray<readonly [number, string]>;
  readonly done: ReadonlyArray<number>;
  /** Questions whose answer must be on screen now. */
  readonly due: ReadonlyArray<number>;
}

const settle = async () => {
  for (let i = 0; i < 3; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

const subscribeIn =
  (app: App): FollowSession =>
  (sessionId, on) => {
    app.feeds.set(sessionId, on);
    on.item(itemFor(app, sessionId, false));

    return () => app.feeds.delete(sessionId);
  };

/** The session's snapshot: every answered Turn of its questions, or only the newest one. */
const itemFor = (app: App, sessionId: string, trimmed: boolean) => {
  const turns = [...app.done]
    .filter((i) => sessionOf(i) === sessionId)
    .sort((a, b) => a - b)
    .map((i) => ({
      turn: turn(i),
      items: [
        TurnItem.cases.AssistantMessage.make({ id: `m-${i}`, text: textOf(i), startedAt: at }),
      ],
    }));

  return snapshot(trimmed ? turns.slice(-1).filter(() => turns.length < 2) : turns);
};

/** The screen's effect: follow what the questions wait on, while mounted and connected. */
const reconcile = (app: App) => {
  const want = app.mounted && app.connected ? app.asks.following(SCOPE).join("\n") : "";

  if (want === app.following) return;
  app.stops.forEach((stop) => stop());
  app.following = want;
  app.stops =
    want === "" ? [] : want.split("\n").map((id) => app.asks.follow(SCOPE, id, subscribeIn(app)));
};

const run = (app: App, a: Act) => {
  if (a.op === "ask") {
    const i = app.asked;
    const reply = Promise.withResolvers<AskReply>();

    app.asked += 1;
    app.pending.push({ i, reply });
    app.asks.ask(SCOPE, `f-${i}`, `question ${i}`, () => reply.promise);
  } else if (a.op === "reply") {
    const [p] = app.pending.splice(a.index, 1);

    if (p !== undefined && a.ok) app.taken.add(p.i);
    p?.reply.resolve(
      a.ok
        ? { ok: true, sessionId: sessionOf(p.i), turnId: `t-${p.i}` }
        : { ok: false, message: "refused" }
    );
  } else if (a.op === "answer") {
    app.done.add(a.i);
    app.feeds.get(sessionOf(a.i))?.item(itemFor(app, sessionOf(a.i), false));
  } else if (a.op === "trim" || a.op === "end") app.lossy.add(a.session);

  if (a.op === "trim") app.feeds.get(a.session)?.item(itemFor(app, a.session, true));
  else if (a.op === "end") app.feeds.get(a.session)?.end();
  else if (a.op === "away" || a.op === "back") app.connected = a.op === "back";
  else if (a.op === "mount" || a.op === "unmount") app.mounted = a.op === "mount";
};

const observe = (app: App): Snap => {
  const entries = app.asks.entries(SCOPE, app.connected ? "connected" : "reconnecting");

  entries.forEach((entry, i) => {
    if (entry.answer.kind === "answered" && !app.kept.has(i)) app.kept.set(i, entry.answer.text);
  });

  return {
    connected: app.connected,
    mounted: app.mounted,
    asked: app.asked,
    pending: app.pending.map((p) => p.i),
    feeds: [...app.feeds.keys()].sort(),
    answers: entries.map((e) => ({
      kind: e.answer.kind,
      text: e.answer.kind === "answered" || e.answer.kind === "failed" ? e.answer.text : null,
    })),
    replied: entries.map((_, i) => !app.pending.some((p) => p.i === i)),
    kept: [...app.kept],
    done: [...app.done],
    due:
      app.mounted && app.connected
        ? [...app.taken].filter((i) => app.done.has(i) && !app.lossy.has(sessionOf(i)))
        : [],
  };
};

const asksHost = host<App, Act, null, Snap>({
  open: () => ({
    asks: createAsks(),
    pending: [],
    feeds: new Map(),
    asked: 0,
    done: new Set(),
    taken: new Set(),
    lossy: new Set(),
    connected: true,
    mounted: true,
    following: "",
    stops: [],
    kept: new Map(),
  }),
  act: async (app, a) => {
    run(app, a);
    await settle();
    reconcile(app);
    await settle();

    return null;
  },
  observe,
  close: (app) => app.stops.forEach((stop) => stop()),
});

const answerChoices = (s: Snap): Choice<Act>[] =>
  Array.from({ length: s.asked }, (_, i) => i)
    .filter((i) => !s.done.includes(i))
    .map((i) => choice<Act>({ op: "answer", i }, 2));

export default test<Act, undefined, { asks: typeof asksHost }>({
  id: "mobile-review-asks",
  maxSteps: 16,
  hosts: { asks: asksHost },
  choices(w): Choice<Act>[] {
    const s = w.snapshots.asks;

    const list: Choice<Act>[] = [
      ...s.pending.flatMap((_, index) => [
        choice<Act>({ op: "reply", index, ok: true }, 3),
        choice<Act>({ op: "reply", index, ok: false }),
      ]),
      ...answerChoices(s),
      ...s.feeds.flatMap((session) => [
        choice<Act>({ op: "trim", session }),
        choice<Act>({ op: "end", session }),
      ]),
      choice<Act>({ op: s.connected ? "away" : "back" }),
      choice<Act>({ op: s.mounted ? "unmount" : "mount" }),
    ];

    if (s.asked < 3) list.push(choice<Act>({ op: "ask" }, 3));

    return list;
  },
  act(w, a) {
    w.hosts.asks.send(a);
  },
  check(w) {
    const s = w.snapshots.asks;

    for (const [i, text] of s.kept) {
      const now = s.answers[i];

      assert(
        now?.kind === "answered" && now.text === text,
        "answered-stays-answered",
        `question ${i} showed "${text}", now ${JSON.stringify(now)}`
      );
    }

    for (const i of s.due)
      assert(
        s.answers[i]?.kind === "answered",
        "an-answer-shows",
        `question ${i} was answered and reads ${JSON.stringify(s.answers[i])}`
      );

    s.answers.forEach((answer, i) => {
      if (answer.kind === "answered")
        assert(answer.text === textOf(i), "own-answer", `question ${i} shows "${answer.text}"`);

      if (!s.connected && s.replied[i] === true && answer.kind === "thinking")
        assert(false, "away-says-so", `question ${i} reads as thinking while the Host is away`);
    });
  },
});
