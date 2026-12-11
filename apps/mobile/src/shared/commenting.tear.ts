/**
 * Writing Comments (19-10) under interleavings: Comment pressed twice in one round, another
 * message picked or the composer cancelled while one is on its way, and replies in any order.
 */
import { assert, choice, type Choice, host, test } from "@anomaly/tear/mbt";
import { CommentAnchor, TurnId } from "@polaris/protocol";
import {
  clearCommenting,
  type CommentTarget,
  commentKeyOf,
  commentPostOf,
  postComment,
  targetAfter,
} from "./commenting.ts";

const SCOPE = "h-1/s-1";

/** m-2 and m-3 quote the same words. */
const MESSAGES = ["m-1", "m-2", "m-3"] as const;

type Message = (typeof MESSAGES)[number];

const targetOf = (messageId: Message): CommentTarget => {
  const quote = messageId === "m-1" ? "Rename it" : "Ship it";

  return {
    anchor: CommentAnchor.cases.MessageText.make({
      turnId: TurnId.make("t-1"),
      messageId,
      start: 0,
      end: quote.length,
      quote,
    }),
    quote,
  };
};

const keyOf = (messageId: Message) => commentKeyOf(SCOPE, targetOf(messageId));

interface Call {
  readonly on: Message;
  readonly reply: (refused: string | null) => void;
  settled: boolean;
}

interface Landed {
  readonly on: Message;
  readonly ok: boolean;
  readonly before: Message | null;
  readonly after: Message | null;
}

interface App {
  target: CommentTarget | null;
  readonly calls: Call[];
  /** The last reply and the composer's target around it. */
  landed: Landed | null;
}

type Act =
  | { readonly op: "pick"; readonly on: Message }
  | { readonly op: "cancel" }
  | { readonly op: "comment" }
  | { readonly op: "answer"; readonly index: number; readonly ok: boolean };

interface Snap {
  readonly target: Message | null;
  readonly pending: ReadonlyArray<{ readonly index: number; readonly on: Message }>;
  readonly posting: ReadonlyArray<Message>;
  readonly landed: Landed | null;
}

const settle = async () => {
  for (let i = 0; i < 3; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

const messageOf = (target: CommentTarget | null): Message | null =>
  MESSAGES.find((m) => target !== null && commentKeyOf(SCOPE, target) === keyOf(m)) ?? null;

const comment = (app: App) => {
  const on = messageOf(app.target);

  if (on === null) return;

  void postComment(
    keyOf(on),
    () =>
      new Promise<string | null>((resolve) => {
        app.calls.push({ on, settled: false, reply: resolve });
      }),
    (sent) => {
      app.target = targetAfter(SCOPE, app.target, sent);
    }
  );
};

const answer = async (app: App, index: number, ok: boolean) => {
  const call = app.calls[index];

  if (call === undefined || call.settled) return;
  const before = messageOf(app.target);

  call.settled = true;
  call.reply(ok ? null : "Comments are off");
  await settle();
  app.landed = { on: call.on, ok, before, after: messageOf(app.target) };
};

const commentsHost = host<App, Act, null, Snap>({
  open: () => ({ target: null, calls: [], landed: null }),
  act: async (app, a) => {
    if (a.op === "pick") app.target = targetOf(a.on);

    if (a.op === "cancel") app.target = null;

    if (a.op === "comment") comment(app);

    if (a.op === "answer") await answer(app, a.index, a.ok);

    await settle();

    return null;
  },
  observe: (app) => ({
    target: messageOf(app.target),
    pending: app.calls.flatMap((c, index) => (c.settled ? [] : [{ index, on: c.on }])),
    posting: MESSAGES.filter((m) => commentPostOf(keyOf(m)).value === "pending"),
    landed: app.landed,
  }),
  close: () => clearCommenting(),
});

export default test<Act, undefined, { comments: typeof commentsHost }>({
  id: "mobile-shared-comments",
  maxSteps: 14,
  hosts: { comments: commentsHost },
  choices(w): Choice<Act>[] {
    const s = w.snapshots.comments;

    const list: Choice<Act>[] = s.pending.flatMap(({ index }) => [
      choice<Act>({ op: "answer", index, ok: true }, 3),
      choice<Act>({ op: "answer", index, ok: false }, 1),
    ]);

    for (const on of MESSAGES) list.push(choice<Act>({ op: "pick", on }));
    list.push(choice<Act>({ op: "cancel" }), choice<Act>({ op: "comment" }, 3));

    return list;
  },
  act(w, a) {
    w.hosts.comments.send(a);
  },
  check(w) {
    const s = w.snapshots.comments;

    for (const on of MESSAGES) {
      const inFlight = s.pending.filter((p) => p.on === on).length;

      assert(inFlight <= 1, "one-post-per-message", `${inFlight} posts for ${on}`);
      assert(
        (inFlight === 1) === s.posting.includes(on),
        "commenting-exactly-while-in-flight",
        JSON.stringify(s)
      );
    }

    const { landed } = s;

    if (landed === null) return;

    // A reply closes the composer only when it is still on that reply's message.
    const closes = landed.ok && landed.before === landed.on;

    assert(
      landed.after === (closes ? null : landed.before),
      "reply-touches-only-its-own-target",
      JSON.stringify(landed)
    );
  },
});
