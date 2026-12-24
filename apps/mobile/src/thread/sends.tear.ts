/**
 * A thread's outbox (20-6) under interleavings: answers, lost answers and refusals, the Host's
 * Turns showing before or after them, the Host going away, and Send again on what failed.
 */
import { assert, choice, type Choice, host, test } from "@anomaly/tear/mbt";
import { Command, CommandId } from "@polaris/protocol";
import { Match } from "effect";
import { sessionId } from "./daemon.testing.ts";
import type { SendEvent } from "./sendMachine.ts";
import { openOutbox, type Outbox, type ShownTurn } from "./sends.ts";

/**
 * What the Host did with a send, as only the model knows it; `reapplying` is Send again on one it
 * already applied, which it answers without a second Turn.
 */
type Truth = "inflight" | "applied" | "reapplying" | "refused" | "lost-unapplied";

interface Message {
  readonly id: string;
  readonly prompt: string;
  truth: Truth;
  /** Its Turn shows in the thread. */
  shown: boolean;
  /** An answer was lost: a refused retry leaves the reader unsure the Host never applied it. */
  lost: boolean;
  /** The id it went under when an answer was first lost: every retry must go under it. */
  heldId: string | null;
}

interface App {
  readonly outbox: Outbox;
  readonly messages: Message[];
  readonly turns: ShownTurn[];
  turnCount: number;
  away: boolean;
}

type Act =
  /** `reuse` repeats a refused message's words, as "continue" is typed again. */
  | { readonly op: "submit"; readonly reuse?: number }
  /** New session left a prompt whose answer was lost (`Handoff`); the Host has it, or never got it. */
  | { readonly op: "handed"; readonly applied: boolean }
  | { readonly op: "answer"; readonly index: number; readonly as: "ok" | "refuse" | "lose" }
  | { readonly op: "dropBeforeHost"; readonly index: number }
  | { readonly op: "turn" }
  | { readonly op: "away" }
  | { readonly op: "back" }
  | { readonly op: "again"; readonly index: number };

interface Snap {
  readonly away: boolean;
  readonly inflight: ReadonlyArray<number>;
  readonly failed: ReadonlyArray<number>;
  readonly unshownApplied: number;
  readonly pending: boolean;
  readonly messages: ReadonlyArray<{
    readonly prompt: string;
    readonly truth: Truth;
    readonly shown: boolean;
    readonly status: string | null;
    readonly keepsId: boolean;
  }>;
}

const command = (prompt: string) =>
  Command.cases.SendTurn.make({ sessionId, prompt, attachments: [] });

const statusOf = (app: App, id: string) =>
  app.outbox.view().find((entry) => entry.id === id)?.status ?? null;

const hold = (app: App, message: Message) => {
  message.lost = true;
  message.heldId ??= app.outbox.commandIdOf(message.id);
};

const answer = (app: App, message: Message, as: "ok" | "refuse" | "lose") => {
  // The Host answers a command id it applied as applied again.
  message.truth =
    as === "refuse" && message.truth === "inflight"
      ? message.lost
        ? "lost-unapplied"
        : "refused"
      : "applied";

  if (as === "lose") hold(app, message);
  app.outbox.step(
    message.id,
    Match.value(as).pipe(
      Match.when("ok", (): SendEvent => ({ type: "answered" })),
      Match.when("refuse", (): SendEvent => ({ type: "refused", error: "refused" })),
      Match.when("lose", (): SendEvent => ({ type: "lost", error: "lost" })),
      Match.exhaustive
    )
  );
};

/** The Host shows the oldest applied send's Turn. */
const showTurn = (app: App) => {
  const next = app.messages.find(
    (m) => (m.truth === "applied" || m.truth === "reapplying") && !m.shown
  );

  if (next === undefined) return;
  next.shown = true;
  app.turns.push({ index: app.turnCount, prompt: next.prompt });
  app.turnCount += 1;
  app.outbox.turns(app.turnCount, app.turns);
};

const onItsWay = (m: Message | undefined) => m?.truth === "inflight" || m?.truth === "reapplying";

/**
 * Words the reader can tell apart: every other message with them was refused or its Turn shows.
 * A lost one the Host never got, beside another of its words, is one message to the reader.
 */
const distinct = (
  messages: ReadonlyArray<Pick<Message, "prompt" | "truth" | "shown">>,
  prompt: string,
  except: number
) =>
  messages.every((m, i) => i === except || m.prompt !== prompt || m.truth === "refused" || m.shown);

/** A message while a send is pending waits as a follow-up (the controller's `submit`). */
const submit = (app: App, reuse: number | undefined) => {
  if (app.outbox.pending()) return;
  const reused = reuse === undefined ? undefined : app.messages[reuse];

  if (
    reused !== undefined &&
    (reused.truth !== "refused" || !distinct(app.messages, reused.prompt, -1))
  )
    return;
  const prompt = reused?.prompt ?? `message ${app.messages.length}`;

  const record = app.outbox.add(
    { text: prompt, attachments: [], command: command(prompt) },
    app.away
  );

  app.messages.push({
    id: record.id,
    prompt,
    truth: "inflight",
    shown: false,
    lost: false,
    heldId: null,
  });
};

/** Only a new session's first message, before any other. */
const handed = (app: App, applied: boolean) => {
  if (app.messages.length > 0 || app.turnCount > 0) return;
  const prompt = "message 0";
  const commandId = CommandId.make("sent-by-new-session");

  const record = app.outbox.addLost(
    { text: prompt, attachments: [], command: command(prompt) },
    { commandId, error: "lost" }
  );

  app.messages.push({
    id: record.id,
    prompt,
    truth: applied ? "applied" : "lost-unapplied",
    shown: false,
    lost: true,
    heldId: commandId,
  });
};

/** Send again, only with nothing pending (the controller's `sendAgain`). */
const again = (app: App, target: Message) => {
  if (!distinct(app.messages, target.prompt, app.messages.indexOf(target))) return;

  if (app.outbox.pending() || app.outbox.again(target.id, app.away) === null) return;
  // A lost send the Host already applied answers as applied again; it starts no second Turn.
  target.truth = target.truth === "applied" ? "reapplying" : "inflight";
};

const run = (app: App, a: Act) => {
  const target = "index" in a ? app.messages[a.index] : undefined;

  if (a.op === "submit") return submit(app, a.reuse);

  if (a.op === "handed") return handed(app, a.applied);

  if (a.op === "turn") return showTurn(app);

  if (a.op === "away" || a.op === "back") {
    app.away = a.op === "away";

    return void app.outbox.connection(a.op === "back");
  }

  if (target === undefined) return;

  if (a.op === "again") return again(app, target);

  if (!onItsWay(target)) return;

  if (a.op === "answer") return answer(app, target, a.as);
  target.truth = target.truth === "reapplying" ? "applied" : "lost-unapplied";
  hold(app, target);
  app.outbox.step(target.id, { type: "lost", error: "lost" });
};

const outboxHost = host<App, Act, null, Snap>({
  open: () => ({ outbox: openOutbox(), messages: [], turns: [], turnCount: 0, away: false }),
  act: (app, a) => {
    run(app, a);

    return null;
  },
  observe: (app) => ({
    away: app.away,
    inflight: app.messages.flatMap((m, i) => (onItsWay(m) ? [i] : [])),
    failed: app.messages.flatMap((m, i) => (statusOf(app, m.id) === "failed" ? [i] : [])),
    unshownApplied: app.messages.filter(
      (m) => (m.truth === "applied" || m.truth === "reapplying") && !m.shown
    ).length,
    pending: app.outbox.pending(),
    messages: app.messages.map((m) => ({
      prompt: m.prompt,
      truth: m.truth,
      shown: m.shown,
      status: statusOf(app, m.id),
      keepsId:
        m.heldId === null ||
        statusOf(app, m.id) === null ||
        app.outbox.commandIdOf(m.id) === m.heldId,
    })),
  }),
  close: () => undefined,
});

/** A new message, or one repeating a refused message's words while the reader can tell them apart. */
const submits = (s: Snap): Choice<Act>[] =>
  s.pending
    ? []
    : [
        choice<Act>({ op: "submit" }, 3),
        ...s.messages.flatMap((m, reuse) =>
          m.truth === "refused" && distinct(s.messages, m.prompt, -1)
            ? [choice<Act>({ op: "submit", reuse }, 2)]
            : []
        ),
      ];

const agains = (s: Snap): Choice<Act>[] =>
  s.failed.flatMap((index) =>
    distinct(s.messages, s.messages[index]?.prompt ?? "", index)
      ? [choice<Act>({ op: "again", index }, 2)]
      : []
  );

export default test<Act, undefined, { outbox: typeof outboxHost }>({
  id: "mobile-thread-outbox",
  maxSteps: 14,
  concurrency: 2,
  hosts: { outbox: outboxHost },
  choices(w): Choice<Act>[] {
    const s = w.snapshots.outbox;
    const list: Choice<Act>[] = [choice<Act>({ op: "turn" }, 3)];

    list.push(...submits(s));

    if (s.messages.length === 0)
      list.push(
        choice<Act>({ op: "handed", applied: true }),
        choice<Act>({ op: "handed", applied: false })
      );
    list.push(choice<Act>({ op: s.away ? "back" : "away" }));

    // The source waits for the Host: nothing answers while it is away.
    if (!s.away)
      for (const index of s.inflight) {
        list.push(choice<Act>({ op: "answer", index, as: "ok" }, 3));

        // A command id the Host applied is never refused on a retry.
        if (s.messages[index]?.truth === "inflight")
          list.push(choice<Act>({ op: "answer", index, as: "refuse" }));
        list.push(choice<Act>({ op: "answer", index, as: "lose" }, 2));
        list.push(choice<Act>({ op: "dropBeforeHost", index }));
      }

    list.push(...agains(s));

    return list;
  },
  act(w, a) {
    w.hosts.outbox.send(a);
  },
  check(w) {
    const s = w.snapshots.outbox;

    for (const [i, m] of s.messages.entries()) {
      assert(
        !(m.shown && m.status !== null),
        "turn-shown-once",
        `message ${i}: its Turn shows and so does its bubble (${m.status})`
      );
      assert(
        m.truth === "applied" || m.truth === "reapplying" || m.status !== null,
        "unapplied-never-vanishes",
        `message ${i} (${m.truth}) is neither on the Host nor in the thread`
      );

      assert(m.keepsId, "held-send-keeps-its-id", `message ${i} went under a new id`);

      if (m.truth === "refused" || m.truth === "lost-unapplied")
        assert(m.status === "failed", "unapplied-offers-send-again", `message ${i}: ${m.status}`);
    }

    // Every answer in and every Turn shown: nothing holds the next message.
    if (s.inflight.length === 0 && s.unshownApplied === 0)
      assert(!s.pending, "quiet-outbox-holds-nothing", JSON.stringify(s.messages));
  },
});
