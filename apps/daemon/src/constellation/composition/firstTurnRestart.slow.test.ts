import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  CommandId,
  DomainEvent,
  type Attempt,
  type SessionId,
  TurnId,
  WorktreeSetupRun,
} from "@polaris/protocol";
import { Effect, Layer } from "effect";
import { A, AT, CID } from "../../engine/constellation.testing.ts";
import { makeFakeDriver } from "../../engine/testing.ts";
import { HarnessEvent } from "../../harness/HarnessDriver.ts";
import { restartForRetry } from "../../mcp/sendback.restart.testing.ts";
import { sendbackWorld } from "../../mcp/sendback.testing.ts";
import { recordSendbackTrace } from "../../mcp/sendback.trace.testing.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { setup, signal } from "../delivery/testing.ts";
import { newTurn } from "../delivery/turns.ts";
import { compositionOn, observeResume } from "./composition.testing.ts";
import { sendBack } from "./sendback.testing.ts";
import { startPendingAttempt } from "./workers.ts";

const setupCard = (sessionId: SessionId, status: "running" | "completed") =>
  DomainEvent.cases.SessionSetupChanged.make({
    sessionId,
    setup: new WorktreeSetupRun({
      id: "dispatch:setup:1",
      constellationId: CID,
      taskId: A,
      command: "bun install",
      cwd: "/tmp",
      status,
      output: "",
      exitCode: status === "completed" ? 0 : null,
      startedAt: AT,
      endedAt: status === "completed" ? AT : null,
    }),
  });

const firstId = (attempt: Attempt) => TurnId.make(`${attempt.id}:start`);

const withRoot = async (run: (root: string, file: string) => Promise<void>) => {
  const root = newTempDir("polaris-first-turn-", { short: true });

  try {
    await run(root, join(root, "state.sqlite"));
  } finally {
    removeTempDir(root);
  }
};

const seedWithSetup = (file: string, started: boolean) =>
  sendbackWorld(file, false).run(
    Effect.gen(function* () {
      yield* setup();
      const store = yield* EventStore;
      const { graph } = (yield* store.model).constellations.get(CID)!;
      const attempt = graph.attempts[0]!;
      yield* store.commit({
        commandId: null,
        decide: () =>
          Effect.succeed([
            setupCard(attempt.sessionId, "running"),
            setupCard(attempt.sessionId, "completed"),
          ]),
      });

      if (started) yield* startPendingAttempt(graph, attempt);

      const model = yield* store.model;
      expect(model.sessions.get(attempt.sessionId)!.turns.map((turn) => turn.id)).toEqual(
        started ? [firstId(attempt)] : []
      );

      return { attempt, cut: model.sequence };
    })
  );

const boot = <R, E>(
  root: string,
  attempt: Attempt,
  check: (
    input: ReadonlyArray<{ readonly turnId: TurnId; readonly prompt: string }>
  ) => Effect.Effect<void, E, R>
) =>
  Effect.gen(function* () {
    const driver = makeFakeDriver("codex", {
      onTurn: (input) => [HarnessEvent.TurnStarted({ turnId: input.turnId, prompt: input.prompt })],
    });

    const resume = yield* observeResume(attempt.id);
    const layer = compositionOn(root, { driver }).pipe(Layer.provide(resume.layer));
    yield* Effect.gen(function* () {
      yield* resume.await;
      yield* check(driver.sessions.flatMap(({ turns }) => turns));
    }).pipe(Effect.provide(layer));
  });

const startsAfter = Effect.fnUntraced(function* (attempt: Attempt, after: number) {
  const store = yield* EventStore;

  const events = yield* store.readEvents({
    sessionId: attempt.sessionId,
    after,
    upTo: (yield* store.model).sequence,
    eventTypes: ["TurnStarted"],
  });

  return events.flatMap(({ event }) =>
    DomainEvent.guards.TurnStarted(event) ? [event.turn.id] : []
  );
});

// ENG-263: the Daemon can stop after setup completes, with or without a first Turn receipt.
for (const started of [false, true])
  test(
    `restart after setup completed ${started ? "and the first Turn started keeps one first Turn" : "and before the first Turn starts that Turn once"}`,
    () =>
      withRoot(async (root, file) => {
        const { attempt, cut } = await seedWithSetup(file, started);
        await Effect.runPromise(
          boot(root, attempt, (inputs) =>
            Effect.gen(function* () {
              const store = yield* EventStore;
              const expected = [firstId(attempt)];
              expect(inputs.map(({ turnId }) => turnId)).toEqual(expected);
              expect(yield* startsAfter(attempt, cut)).toEqual(expected);
              expect(yield* store.hasCommandReceipt(CommandId.make(firstId(attempt)))).toBe(true);

              const model = yield* store.model;
              expect(model.sessions.get(attempt.sessionId)!.turns.map((turn) => turn.id)).toEqual(
                expected
              );
              expect(model.constellations.get(CID)!.recoveries.size).toBe(started ? 1 : 0);
              expect(inputs[0]!.prompt).toContain(
                started ? "The Daemon restarted; continue your Task" : "Build A"
              );
            })
          )
        );
      }),
    15_000
  );

const seedBusy = (file: string, retry: boolean) =>
  sendbackWorld(file, false).run(
    Effect.gen(function* () {
      yield* setup();
      const store = yield* EventStore;
      const model = yield* store.model;
      const initial = model.constellations.get(CID)!.graph.attempts[0]!;

      const prior = newTurn(
        model.sessions.get(initial.sessionId)!.session,
        "Earlier Session work",
        initial.startedAt
      );

      yield* signal(initial.sessionId, { type: "turn.send", turn: prior });
      const attempt = retry ? yield* sendBack() : initial;

      return { attempt, prior: prior.id, cut: (yield* store.model).sequence };
    })
  );

for (const retry of [false, true])
  test(
    `production composition resumes pending ${retry ? "SendBack" : "Initial"} over an interrupted prior Turn`,
    () =>
      withRoot(async (root, file) => {
        const { attempt, prior, cut } = await seedBusy(file, retry);
        await Effect.runPromise(
          boot(root, attempt, (inputs) =>
            Effect.gen(function* () {
              const store = yield* EventStore;
              const model = yield* store.model;
              const graph = model.constellations.get(CID)!;
              expect(inputs.map(({ turnId }) => turnId)).toEqual([firstId(attempt)]);
              expect(yield* startsAfter(attempt, cut)).toEqual([firstId(attempt)]);
              const turns = model.sessions.get(attempt.sessionId)!.turns;
              expect(turns.find(({ id }) => id === prior)?.status).toBe("interrupted");
              expect(graph.recoveries.size).toBe(0);
              expect(yield* store.hasCommandReceipt(CommandId.make(firstId(attempt)))).toBe(true);

              if (retry)
                expect(inputs[0]!.prompt).toContain(
                  "Review feedback from the user:\nFinish the cleanup"
                );
              else
                expect(graph.interruptions.get(attempt.id)).toMatchObject({
                  turnId: prior,
                  eligible: true,
                });
              yield* recordSendbackTrace(`busy-restart-${retry}`);
            })
          )
        );
      }),
    15_000
  );

test(
  "serve commits a fresh worker lease before the recovered startup Turn",
  () =>
    withRoot(async (root, file) => {
      const { attempt } = await seedWithSetup(file, false);
      const turn = await restartForRetry(root, attempt, undefined, true);
      expect(turn.id).toBe(firstId(attempt));
    }),
  20_000
);
