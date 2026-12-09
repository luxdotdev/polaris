import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "bun:test";
import {
  AttemptCause,
  AttemptId,
  CommandId,
  ConstellationEvent,
  MessageTarget,
  WorkerPlacement,
} from "@polaris/protocol";
import { Effect } from "effect";
import { A, C, CID, draft } from "../../engine/constellation.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { Constellations } from "../service.ts";
import { statusOutline } from "../status.ts";
import { ConstellationDelivery } from "./index.ts";
import { newTurn } from "./turns.ts";
import { finish, setup, signal, wait, WORKER, world } from "./testing.ts";

const dirs: Array<string> = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const TEXT = "Use the v2 feed";

/** The first run: A's Attempt is lost, and the user's message to it is held. */
const holdMessage = Effect.gen(function* () {
  yield* setup();
  const store = yield* EventStore;
  yield* store.commit({
    commandId: null,
    decide: (model) => {
      const graph = model.constellations.get(CID)!.graph;
      const attempt = graph.attempts.at(-1)!;

      return Effect.succeed([
        ConstellationEvent.cases.AttemptSettled.make({
          constellationId: CID,
          revision: graph.revision + 1,
          attemptId: attempt.id,
          attemptRevision: attempt.revision + 1,
          outcome: "lost",
          reason: "10 min silent",
        }),
      ]);
    },
  });
  yield* (yield* Constellations).command(
    { kind: "user" },
    CommandId.make("held"),
    C.Message.make({
      constellationId: CID,
      target: MessageTarget.cases.Worker.make({ attemptId: draft().id }),
      text: TEXT,
    })
  );
});

const record = Effect.gen(function* () {
  const model = yield* (yield* EventStore).model;

  return model.constellations.get(CID)!;
});

for (const canSteer of [true, false])
  test(`a held message survives a restart and reaches the next Attempt's first Turn: ${canSteer ? "steered in" : "the next Turn"}`, async () => {
    const dir = mkdtempSync(join(tmpdir(), "polaris-held-"));
    dirs.push(dir);
    const file = join(dir, "polaris.db");
    let next = draft();

    const options = {
      canSteer,
      get attempt() {
        return next;
      },
    };

    await world(file, options).run(holdMessage);

    // A new world on the same file is a Daemon restart: the hold is folded from the log.
    const w = world(file, options);
    await w.run(
      Effect.gen(function* () {
        expect(statusOutline(yield* record)).toContain("held for A's next Attempt");
        next = draft(
          A,
          "a2",
          WORKER,
          AttemptCause.cases.Recover.make({ ref: AttemptId.make("a1") })
        );
        yield* (yield* Constellations).command(
          { kind: "user" },
          CommandId.make("retry"),
          C.Dispatch.make({
            constellationId: CID,
            tasks: [
              { taskId: A, worker: WorkerPlacement.cases.Existing.make({ sessionId: WORKER }) },
            ],
          })
        );

        // The brief Turn starts before the delivery observer runs.
        const store = yield* EventStore;
        const session = (yield* store.model).sessions.get(WORKER)!.session;
        yield* signal(WORKER, {
          type: "turn.send",
          turn: newTurn(session, "Brief", new Date().toISOString(), `${next.id}:start`),
        });
        yield* store.commit({
          internalReceipt: "startup",
          commandId: CommandId.make(`${next.id}:start`),
          decide: () => Effect.succeed([]),
        });
        yield* (yield* ConstellationDelivery).start();

        if (canSteer) yield* wait(() => Effect.succeed(w.steers.length === 1));
        else {
          yield* Effect.promise(() => Bun.sleep(50));
          expect(w.prompts).toEqual([]);
          yield* finish(WORKER);
          yield* wait(() => Effect.succeed(w.prompts.length === 1));
        }

        const heard = canSteer ? w.steers : w.prompts;
        expect(heard).toHaveLength(1);
        expect(heard[0]).toContain(TEXT);
        yield* wait(() =>
          Effect.map(record, (r) => r.messages.size === 0).pipe(
            Effect.provideService(EventStore, store)
          )
        );
        expect(canSteer ? w.prompts : w.steers).toEqual([]);
      })
    );
  }, 10000);
