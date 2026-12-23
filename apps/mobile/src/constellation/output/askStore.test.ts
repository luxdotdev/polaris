import { expect, test } from "bun:test";
import { keptStore } from "../../duo/kept.ts";
import type { Held } from "./askState.ts";
import { answering } from "./askStore.ts";
import type { Ask } from "./model.ts";

const SLOT = "vega-studio/c1/A3";

const ask = (questionId: string): Ask => ({
  text: `${questionId}?`,
  attemptId: "A3-a1",
  questionId,
  sessionId: "A3-worker",
  hostId: "vega-studio",
});

const q1 = ask("q1");

/** A Host whose replies come only when the test says. */
const setup = () => {
  const reply = Promise.withResolvers<string | null>();
  const sent: Array<string> = [];

  const onAnswer = (_: Ask, text: string) => {
    sent.push(text);

    return reply.promise;
  };

  return { answers: answering(keptStore<Held | null>()), sent, onAnswer, reply };
};

test("a row folded mid-send opens on that send, and a second answer never goes out (ENG-1681)", async () => {
  const { answers, sent, onAnswer, reply } = setup();

  answers.begin(SLOT, q1);
  answers.type(SLOT, "Use main");
  const first = answers.send(SLOT, q1, onAnswer);

  answers.folded(SLOT, q1);
  expect(answers.get(SLOT)?.step.kind).toBe("sending");
  await answers.send(SLOT, q1, onAnswer);
  expect(sent).toEqual(["Use main"]);

  reply.resolve(null);
  await first;
  // Delivered, but the Host hasn't closed the question yet: still no second answer.
  answers.folded(SLOT, q1);
  await answers.send(SLOT, q1, onAnswer);
  expect(sent).toEqual(["Use main"]);

  answers.folded(SLOT, null);
  expect(answers.get(SLOT)).toBeNull();
});

test("a refused or thrown answer keeps the text and says why, folded or not", async () => {
  const { answers } = setup();

  answers.begin(SLOT, q1);
  answers.type(SLOT, "Use main");
  await answers.send(SLOT, q1, () => Promise.reject(new Error("the Host didn't answer")));
  answers.folded(SLOT, q1);

  expect(answers.get(SLOT)).toEqual({
    ask: q1,
    text: "Use main",
    step: { kind: "typing", error: "the Host didn't answer" },
  });
});
