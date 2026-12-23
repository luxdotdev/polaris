/**
 * Answers to workers' questions under interleavings (ENG-1681): rows folding mid-send, replies
 * landing late or refused, and the question closing or a newer one opening under the user.
 */
import { assert, choice, type Choice, host, test } from "@anomaly/tear/mbt";
import { keptStore } from "../../duo/kept.ts";
import { askSlotView, type Held } from "./askState.ts";
import { answering } from "./askStore.ts";
import type { Ask } from "./model.ts";

const SLOT = "mac/c1/A1";

interface Sent {
  readonly question: string;
  readonly text: string;
  readonly reply: PromiseWithResolvers<string | null>;
  outcome: "waiting" | "delivered" | "refused";
}

interface Row {
  readonly answers: ReturnType<typeof answering>;
  asked: number;
  current: Ask | null;
  readonly sends: Sent[];
  /** What the user last typed, while it is still theirs to send. */
  typed: { readonly question: string; readonly text: string } | null;
  strokes: number;
}

type Act =
  | { readonly op: "ask" }
  | { readonly op: "close" }
  | { readonly op: "begin" }
  | { readonly op: "type" }
  | { readonly op: "send" }
  | { readonly op: "fold" }
  | { readonly op: "reply"; readonly index: number; readonly refused: boolean };

interface Snap {
  /** The row shows Answer: the live question has nothing held, though an older one may. */
  readonly offers: boolean;
  readonly step: Held["step"]["kind"] | null;
  readonly waiting: ReadonlyArray<number>;
  readonly twice: string | null;
  readonly lost: string | null;
  readonly misplaced: string | null;
}

const questionOf = (n: number): Ask => ({
  text: `question ${n}`,
  attemptId: "A1-a1",
  questionId: `q${n}`,
  sessionId: "A1-worker",
  hostId: "mac",
});

const open = (): Row => ({
  answers: answering(keptStore<Held | null>()),
  asked: 1,
  current: questionOf(1),
  sends: [],
  typed: null,
  strokes: 0,
});

const onAnswerOf = (row: Row) => (ask: Ask, text: string) => {
  const reply = Promise.withResolvers<string | null>();

  row.sends.push({ question: ask.questionId, text, reply, outcome: "waiting" });

  return reply.promise;
};

const run = (row: Row, a: Act) => {
  const { answers, current } = row;

  if (a.op === "ask") {
    row.asked += 1;
    row.current = questionOf(row.asked);
  } else if (a.op === "close") row.current = null;
  else if (a.op === "begin" && current !== null) {
    answers.begin(SLOT, current);
    row.typed = null;
  } else if (a.op === "type") {
    row.strokes += 1;
    const text = `answer ${row.strokes}`;

    answers.type(SLOT, text);
    row.typed = { question: answers.get(SLOT)?.ask.questionId ?? "", text };
  } else if (a.op === "send") void answers.send(SLOT, current, onAnswerOf(row));
  else if (a.op === "fold") answers.folded(SLOT, current);
  else if (a.op === "reply") {
    const sent = row.sends[a.index];

    if (sent === undefined) return;
    sent.outcome = a.refused ? "refused" : "delivered";
    sent.reply.resolve(a.refused ? "The host refused" : null);
  }
};

/** A question sent again while its earlier answer was in flight or delivered. */
const twiceOf = ({ sends }: Row): string | null => {
  const again = sends.find((sent, i) =>
    sends.slice(0, i).some((s) => s.question === sent.question && s.outcome !== "refused")
  );

  return again === undefined ? null : `${again.question} was answered twice`;
};

/** Text typed and not delivered that the row no longer holds. */
const lostOf = ({ typed, sends, answers }: Row): string | null => {
  if (typed === null) return null;
  const last = sends.findLast((s) => s.question === typed.question);

  if (last?.outcome === "delivered") return null;

  return answers.get(SLOT)?.text === typed.text ? null : `${typed.text} was lost`;
};

const STEP_AFTER = { waiting: "sending", delivered: "sent", refused: "typing" } as const;

/** The held step says something else than what became of that question's own last send. */
const misplacedOf = ({ sends, answers }: Row): string | null => {
  const held = answers.get(SLOT);

  if (held === null) return null;
  const outcome = sends.findLast((s) => s.question === held.ask.questionId)?.outcome;
  const step = outcome === undefined ? "typing" : STEP_AFTER[outcome];

  return held.step.kind === step ? null : `${held.ask.questionId} reads ${held.step.kind}`;
};

const rowHost = host<Row, Act, null, Snap>({
  open,
  act: async (row, a) => {
    run(row, a);
    // Lets a reply reach the store; nothing here waits on the clock.
    await new Promise((resolve) => setTimeout(resolve, 0));

    return null;
  },
  observe: (row) => ({
    offers: askSlotView(row.answers.get(SLOT), row.current).live?.held === null,
    step: row.answers.get(SLOT)?.step.kind ?? null,
    waiting: row.sends.flatMap((s, i) => (s.outcome === "waiting" ? [i] : [])),
    twice: twiceOf(row),
    lost: lostOf(row),
    misplaced: misplacedOf(row),
  }),
});

export default test<Act, undefined, { row: typeof rowHost }>({
  id: "mobile-ask-answers",
  maxSteps: 16,
  hosts: { row: rowHost },
  choices(w): Choice<Act>[] {
    const s = w.snapshots.row;

    return [
      ...s.waiting.flatMap((index) => [
        choice<Act>({ op: "reply", index, refused: false }, 2),
        choice<Act>({ op: "reply", index, refused: true }, 2),
      ]),
      ...(s.offers ? [choice<Act>({ op: "begin" }, 4)] : []),
      ...(s.step === "typing" ? [choice<Act>({ op: "type" }, 3)] : []),
      choice<Act>({ op: "send" }, 3),
      choice<Act>({ op: "fold" }, 3),
      choice<Act>({ op: "ask" }),
      choice<Act>({ op: "close" }),
    ];
  },
  act(w, a) {
    w.hosts.row.send(a);
  },
  check(w) {
    const s = w.snapshots.row;

    assert(s.twice === null, "answered-once", s.twice ?? "");
    assert(s.lost === null, "undelivered-text-kept", s.lost ?? "");
    assert(s.misplaced === null, "step-is-its-own-sends", s.misplaced ?? "");
  },
});
