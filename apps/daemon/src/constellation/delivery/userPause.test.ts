import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  AnswerAction,
  CommandId,
  ConstellationQuestion,
  MessageTarget,
  SetConstellationStateAction,
  type ConstellationCommand,
} from "@polaris/protocol";
import { Effect } from "effect";
import { A, C, CID, LEAD, draft } from "../../engine/constellation.testing.ts";
import { scopedTempDir } from "../../platform/tempDir.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { Constellations } from "../service.ts";
import { ConstellationDelivery } from "./index.ts";
import { awaitDelivery, finishObserved, send, setup, wait, WORKER, world } from "./testing.ts";

const attemptId = draft().id;

const user = { kind: "user" } as const;

const worker = { kind: "session", sessionId: WORKER } as const;

const lead = { kind: "session", sessionId: LEAD } as const;

const command = (binding: typeof user | typeof lead | typeof worker, input: ConstellationCommand) =>
  Effect.flatMap(Constellations, (graphs) =>
    graphs.command(binding, CommandId.make(crypto.randomUUID()), input)
  );

const states = SetConstellationStateAction.cases;

const setState = (action: SetConstellationStateAction) =>
  command(user, C.SetState.make({ constellationId: CID, action }));

const message = (text: string) =>
  C.Message.make({
    constellationId: CID,
    text,
    target: MessageTarget.cases.Worker.make({ attemptId }),
  });

const answer = (text: string) =>
  C.Answer.make({
    constellationId: CID,
    action: AnswerAction.cases.Question.make({ attemptId, questionId: "q1", text }),
  });

const ask = (to: "lead" | "user") =>
  command(
    worker,
    C.WorkerAsk.make({
      constellationId: CID,
      attemptId,
      question: new ConstellationQuestion({
        id: "q1",
        to,
        text: "Which checkout?",
        blocking: true,
      }),
    })
  );

const block = command(
  worker,
  C.WorkerBlock.make({ constellationId: CID, attemptId, on: [], reason: "Waiting for review" })
);

const note = command(
  lead,
  C.Note.make({ constellationId: CID, taskId: A, text: "Leave the agent input held." })
);

const workerTurns = Effect.flatMap(EventStore, (store) =>
  Effect.map(store.model, (model) => model.sessions.get(WORKER)!.turns)
);

const resumeAndReceive = Effect.fnUntraced(function* (before: number, text: string) {
  const result = yield* setState(states.Resume.make({}));
  yield* awaitDelivery(result.sequence!);
  yield* wait(() =>
    workerTurns.pipe(Effect.map((turns) => turns.some((t) => t.prompt.includes(text))))
  );
  yield* (yield* ConstellationDelivery).flush();
  const turns = yield* workerTurns;

  expect(turns).toHaveLength(before + 1);
  expect(turns.filter((turn) => turn.prompt.includes(text))).toHaveLength(1);
});

test.each([
  { name: "idle worker message", blocked: false, live: false, answers: false, restart: false },
  {
    name: "live worker message at its Turn boundary",
    blocked: false,
    live: true,
    answers: false,
    restart: false,
  },
  {
    name: "blocked worker message after replay",
    blocked: true,
    live: false,
    answers: false,
    restart: true,
  },
  { name: "Lead Answer after replay", blocked: true, live: false, answers: true, restart: true },
])(
  "$name stays queued during Pause and runs once on Resume",
  async ({ blocked, live, answers, restart }) => {
    const text = "Use the preserved checkout";
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const path = join(yield* scopedTempDir("pause-input-", { short: true }), "events.sqlite");
          const w = world(path, { canSteer: false });

          const count = yield* Effect.promise(() =>
            w.run(
              Effect.gen(function* () {
                yield* setup();

                if (live) yield* send(WORKER);

                if (answers) yield* ask("lead");

                if (blocked) yield* block;
                yield* setState(states.Pause.make({}));
                const delivery = yield* ConstellationDelivery;
                yield* delivery.start();
                const before = (yield* workerTurns).length;
                const input = yield* command(lead, answers ? answer(text) : message(text));
                yield* awaitDelivery(input.sequence!);

                if (live) yield* finishObserved(WORKER);
                const noted = yield* note;
                yield* awaitDelivery(noted.sequence!);
                yield* delivery.flush();
                expect(yield* workerTurns).toHaveLength(before);
                expect(w.steers).toEqual([]);

                if (!restart) yield* resumeAndReceive(before, text);

                return before;
              })
            )
          );

          if (restart) {
            const replayed = world(path);
            yield* Effect.promise(() =>
              replayed.run(
                Effect.gen(function* () {
                  yield* (yield* ConstellationDelivery).start();
                  yield* awaitDelivery();
                  expect(yield* workerTurns).toHaveLength(count);
                  yield* resumeAndReceive(count, text);
                  expect(replayed.turns.filter((turn) => turn.sessionId === WORKER)).toHaveLength(
                    1
                  );
                })
              )
            );
          }
        })
      )
    );
  }
);

test.each([false, true])(
  "user input (Answer: %s) reaches its worker without draining the paused Lead input",
  async (answers) => {
    const w = world();
    await w.run(
      Effect.gen(function* () {
        yield* setup();

        if (answers) yield* ask("user");
        yield* block;
        yield* setState(states.Pause.make({}));
        yield* command(lead, message("Lead message stays held"));
        yield* (yield* ConstellationDelivery).start();
        yield* command(user, answers ? answer("The user responds") : message("The user responds"));
        yield* wait(() => workerTurns.pipe(Effect.map((turns) => turns.length === 1)));
        const [turn] = yield* workerTurns;
        expect(turn?.prompt).toContain("The user responds");
        expect(turn?.prompt).not.toContain("Lead message stays held");
        yield* finishObserved(WORKER);
        yield* resumeAndReceive(1, "Lead message stays held");
      })
    );
  }
);
