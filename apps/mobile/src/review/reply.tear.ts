/**
 * Send back's reply (18-6) under interleavings: Send pressed twice in one round, the Host's
 * answers late or failing, and the screen gone between a send and its answer.
 */
import { assert, choice, type Choice, host, test } from "@anomaly/tear/mbt";
import { openReplies, type ReplyAction, replyViewOf } from "./reply.ts";
import { reviewSubmissions } from "./submissions.ts";
import { Effect } from "effect";
import type { Command } from "@polaris/protocol";

const KEY = "send-back:s-1:t-1";

interface Call {
  readonly text: string;
  readonly answer: PromiseWithResolvers<string | null>;
  settled: boolean;
}

interface App {
  readonly replies: ReturnType<typeof openReplies>;
  readonly submissions: ReturnType<typeof reviewSubmissions>;
  readonly calls: Call[];
  /** Dispatches that reached the Host. */
  dispatched: number;
  /** The text of the send the user last made, as the machine took it. */
  lastSent: string | null;
  mounted: boolean;
}

type Act =
  | { readonly op: "user"; readonly action: ReplyAction }
  | { readonly op: "answer"; readonly index: number; readonly ok: boolean }
  | { readonly op: "unmount" }
  | { readonly op: "mount" };

interface Snap {
  readonly mounted: boolean;
  readonly value: string;
  readonly text: string;
  readonly error: string | null;
  readonly pending: ReadonlyArray<number>;
  readonly dispatched: number;
  readonly lastSent: string | null;
  readonly view: string;
}

const settle = async () => {
  for (let i = 0; i < 3; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

const open = (): App => {
  const app: App = {
    replies: openReplies(),
    submissions: reviewSubmissions(),
    calls: [],
    dispatched: 0,
    lastSent: null,
    mounted: true,
  };

  return app;
};

// SAFETY: the dispatch below never reads the command.
const build = () => ({}) as Command;

const submit = (app: App) => (text: string) =>
  app.submissions.submit(KEY, text.trim(), build, () =>
    Effect.flatMap(
      Effect.promise(() => {
        const call: Call = { text, answer: Promise.withResolvers(), settled: false };

        app.dispatched += 1;
        app.calls.push(call);

        return call.answer.promise;
      }),
      (failure) => (failure === null ? Effect.void : Effect.fail({ message: failure }))
    )
  );

const run = (app: App, a: Act) => {
  if (a.op === "mount" || a.op === "unmount") {
    app.mounted = a.op === "mount";

    return;
  }

  if (a.op === "answer") {
    const call = app.calls[a.index];

    if (call === undefined || call.settled) return;
    call.settled = true;
    call.answer.resolve(a.ok ? null : "lost the connection");

    return;
  }

  const before = app.replies.get(KEY).value;

  app.replies.act(KEY, a.action, submit(app));

  if (a.action.type === "send" && before !== "sending" && app.replies.get(KEY).value === "sending")
    app.lastSent = app.replies.get(KEY).context.text;
};

const observe = (app: App): Snap => {
  const snapshot = app.replies.get(KEY);

  return {
    mounted: app.mounted,
    value: String(snapshot.value),
    text: snapshot.context.text,
    error: snapshot.context.error,
    pending: app.calls.flatMap((c, i) => (c.settled ? [] : [i])),
    dispatched: app.dispatched,
    lastSent: app.lastSent,
    view: replyViewOf(snapshot, "ready")._tag,
  };
};

const repliesHost = host<App, Act, null, Snap>({
  open,
  act: async (app, a) => {
    run(app, a);
    await settle();

    return null;
  },
  observe,
  close: () => undefined,
});

const USER: ReadonlyArray<ReplyAction> = [
  { type: "open" },
  { type: "edit", text: "rename it" },
  { type: "edit", text: "" },
  { type: "send" },
  { type: "cancel" },
];

export default test<Act, undefined, { replies: typeof repliesHost }>({
  id: "mobile-review-reply",
  maxSteps: 14,
  hosts: { replies: repliesHost },
  choices(w): Choice<Act>[] {
    const s = w.snapshots.replies;

    const list: Choice<Act>[] = s.pending.flatMap((index) => [
      choice<Act>({ op: "answer", index, ok: true }, 2),
      choice<Act>({ op: "answer", index, ok: false }, 2),
    ]);

    list.push(choice<Act>({ op: s.mounted ? "unmount" : "mount" }));

    if (s.mounted)
      for (const action of USER)
        list.push(choice<Act>({ op: "user", action }, action.type === "send" ? 3 : 2));

    return list;
  },
  act(w, a) {
    w.hosts.replies.send(a);
  },
  check(w) {
    const s = w.snapshots.replies;

    assert(s.pending.length <= 1, "one-reply-in-flight", `${s.pending.length} sends in flight`);
    assert(
      (s.value === "sending") === (s.pending.length === 1),
      "sending-exactly-while-in-flight",
      JSON.stringify(s)
    );

    if (s.value === "failed")
      assert(
        s.text === s.lastSent && s.error !== null,
        "failed-keeps-reply",
        `sent "${s.lastSent}", kept "${s.text}"`
      );

    if (s.value === "closed") assert(s.text === "", "closed-is-empty", s.text);
  },
});
