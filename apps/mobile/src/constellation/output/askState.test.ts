import { describe, expect, test } from "bun:test";
import {
  ANSWERED,
  ANSWERED_ELSEWHERE,
  askKey,
  askSlotView,
  beginAnswer,
  type Held,
  settleSend,
  startSend,
} from "./askState.ts";
import type { Ask } from "./model.ts";

const ask = (questionId: string, attemptId = "A3-a1"): Ask => ({
  text: `${questionId}?`,
  attemptId,
  questionId,
  sessionId: "A3-worker",
  hostId: "vega-studio",
});

const q1 = ask("q1");

const q2 = ask("q2");

const typed = (on: Ask, text: string): Held => ({ ...beginAnswer(on), text });

describe("an answer is held by its question, not by the row", () => {
  test("a draft for q1 never becomes q2's when q2 replaces it", () => {
    const held = typed(q1, "Use main");
    const view = askSlotView(held, q2);

    expect(view.closed).toEqual({ ask: q1, note: ANSWERED_ELSEWHERE, waiting: false });
    expect(view.live).toEqual({ ask: q2, held: null });
    // Send is refused: the held question is no longer the live one.
    expect(startSend(held, q2)).toBeNull();
  });

  test("a question closed by another Client while typing says so, and nothing can be sent", () => {
    const held = typed(q1, "Use main");

    expect(askSlotView(held, null)).toEqual({
      closed: { ask: q1, note: ANSWERED_ELSEWHERE, waiting: false },
      live: null,
    });
    expect(startSend(held, null)).toBeNull();
  });

  test("a send in flight when q2 replaces q1 settles on q1, and q2 starts clean", () => {
    const sending = startSend(typed(q1, "Use main"), q1);

    expect(sending?.step).toEqual({ kind: "sending" });
    expect(askSlotView(sending, q2).closed).toEqual({ ask: q1, note: "Sending…", waiting: true });

    const ok = settleSend(sending, askKey(q1), null);
    const view = askSlotView(ok, q2);

    expect(view.closed).toEqual({ ask: q1, note: ANSWERED, waiting: false });
    expect(view.live).toEqual({ ask: q2, held: null });

    // A refusal because q1 was already answered elsewhere: the draft wasn't delivered.
    const refused = settleSend(sending, askKey(q1), "Question q1 is closed");

    expect(askSlotView(refused, q2).closed?.note).toBe(ANSWERED_ELSEWHERE);
  });

  test("q1's late reply never touches an answer the user started on q2", () => {
    const onQ2 = typed(q2, "Rebase first");

    expect(settleSend(onQ2, askKey(q1), null)).toBe(onQ2);
  });

  test("the same question id on a new Attempt is a different question", () => {
    const held = { ...typed(q1, "Use main"), step: { kind: "sent" } } as const;
    const next = ask("q1", "A3-a2");

    expect(askSlotView(held, next)).toEqual({
      closed: { ask: q1, note: ANSWERED, waiting: false },
      live: { ask: next, held: null },
    });
  });

  test("while its question is live, the held answer stays on it and sends to it", () => {
    const held = typed(q1, "Use main");

    expect(askSlotView(held, q1)).toEqual({ closed: null, live: { ask: q1, held } });
    expect(startSend(held, q1)?.ask).toBe(q1);
    expect(startSend(typed(q1, "  "), q1)).toBeNull();
  });
});
