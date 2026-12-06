import { expect, test } from "bun:test";
import { AnswerAction, QuestionDraft } from "@polaris/protocol";
import { Effect } from "effect";
import { C, CID } from "../../engine/constellation.testing.ts";
import { makeRepo, removeTempDir } from "../../git/testing.ts";
import { fakeHost } from "./fakeHost.testing.ts";
import { commit, graphOf, id, prepare, roots, seed, workerHooks } from "./relay.testing.ts";

test("a remote worker asks twice without ids and the owning Host names them q1, then q2 (ENG-1234)", async () => {
  const paths = roots();
  const repo = await makeRepo();

  try {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const owner = yield* fakeHost(paths.owner);
          const worker = yield* fakeHost(paths.worker, { workers: workerHooks() });
          yield* seed(owner, repo);
          const { attempt } = yield* prepare(owner, worker, repo);

          const ask = (text: string) =>
            Effect.gen(function* () {
              yield* worker.outbox.enqueue(
                { kind: "session", sessionId: attempt.sessionId },
                id(text),
                C.WorkerAsk.make({
                  constellationId: CID,
                  attemptId: attempt.id,
                  question: QuestionDraft.make({ to: "lead", text, blocking: false }),
                })
              );
              const queued = (yield* worker.storage.packets).at(-1)!;
              yield* owner.outbox.apply(queued);
            });

          yield* ask("Which base?");
          yield* commit(
            owner,
            "answer",
            C.Answer.make({
              constellationId: CID,
              action: AnswerAction.cases.Question.make({
                attemptId: attempt.id,
                questionId: "q1",
                text: "main",
              }),
            })
          );
          yield* ask("Which port?");

          const open = (yield* graphOf(owner)).openQuestions ?? [];

          expect(open.map((q) => [q.question.id, q.question.text])).toEqual([
            ["q2", "Which port?"],
          ]);
        })
      )
    );
  } finally {
    removeTempDir(paths.owner);
    removeTempDir(paths.worker);
    removeTempDir(repo);
  }
}, 15_000);
