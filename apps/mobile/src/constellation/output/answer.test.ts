import { expect, test } from "bun:test";
import type { DaemonClient } from "@polaris/client/rpc";
import { AnswerAction, AttemptId, ConstellationQuestion, OpenQuestion } from "@polaris/protocol";
import { Effect } from "effect";
import type { ConstellationSource } from "../model.ts";
import { answerOn } from "./answer.ts";
import { askOf } from "./model.ts";
import { paperConstellation } from "./paper.testing.ts";

type AnswerInput = Parameters<DaemonClient["constellation.answer"]>[0];

const NOW = Date.parse("2026-12-15T14:00:00Z");

/** The graph's Host: it applies an answer as the Daemon does, closing the matching question. */
const graphHost = (
  build: (open: ReadonlyArray<OpenQuestion>) => ConstellationSource,
  start: ReadonlyArray<OpenQuestion>
) => {
  let open = start;
  const sent: Array<AnswerInput> = [];

  // SAFETY: answerQuestion runs only this RPC and ignores what it returns.
  const answer = ((input: AnswerInput) =>
    Effect.sync(() => {
      sent.push(input);
      const { action } = input;

      if (!AnswerAction.guards.Question(action)) return;
      open = open.filter(
        (q) => !(q.attemptId === action.attemptId && q.question.id === action.questionId)
      );
    })) as DaemonClient["constellation.answer"];

  // SAFETY: as above, the answer is the only RPC used.
  const client = { "constellation.answer": answer } as DaemonClient;

  return {
    sent,
    source: () => build(open),
    run: <A, E>(operation: (c: DaemonClient) => Effect.Effect<A, E>) =>
      Effect.runPromise(operation(client)),
  };
};

test("an Asks row answers on the graph's Host with the constellation answer, and the question closes", async () => {
  const asked = new OpenQuestion({
    attemptId: AttemptId.make("A3-a1"),
    question: new ConstellationQuestion({
      id: "q7",
      to: "user",
      text: "Which base should I use?",
      blocking: true,
    }),
    askedAt: new Date(NOW).toISOString(),
  });

  const build = (openQuestions: ReadonlyArray<OpenQuestion>) =>
    paperConstellation(NOW, false, false, { openQuestions, workerHosts: { A3: "linux-box" } });

  const host = graphHost(build, [asked]);
  const ask = askOf(host.source(), "A3");

  if (ask === null) throw new Error("A3 asks nothing");

  expect(await answerOn(host, "paper")(ask, "  Use main.  ")).toBeNull();

  const [sent, ...more] = host.sent;

  expect(more).toEqual([]);
  expect(String(sent?.constellationId)).toBe("paper");
  expect(sent?.action).toEqual(
    AnswerAction.cases.Question.make({
      attemptId: AttemptId.make("A3-a1"),
      questionId: "q7",
      text: "Use main.",
    })
  );
  expect(askOf(host.source(), "A3")).toBeNull();
});

test("a failed answer says why, so the field stays to try again", async () => {
  const failing = {
    run: () => Promise.reject(new Error("vega-studio is not connected")),
  };

  const ask = {
    text: "Which base?",
    attemptId: "A3-a1",
    questionId: "q7",
    sessionId: "A3-worker",
    hostId: "linux-box",
  };

  expect(await answerOn(failing, "paper")(ask, "main")).toBe("vega-studio is not connected");
});
