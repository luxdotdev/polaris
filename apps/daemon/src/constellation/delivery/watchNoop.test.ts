import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  DomainEvent,
  MessageTarget,
  PlanOperation,
  TurnItem,
  TurnTrigger,
  watchTriggered,
} from "@polaris/protocol";
import { Clock, Effect } from "effect";
import { TestClock } from "effect/testing";
import { A, B, C, CID, task } from "../../engine/constellation.testing.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { commandId, LEAD, NAV, navigator, seed, start } from "../navigator/navigator.testing.ts";
import { Constellations } from "../service.ts";
import { ConstellationDelivery } from "./index.ts";
import { awaitDelivery, finishObserved, send, signal, world } from "./testing.ts";
import { newTurn } from "./turns.ts";
import { NAVIGATOR_DIGEST_CEILING_MS } from "./watch.ts";

const now = Clock.currentTimeMillis.pipe(Effect.map((ms) => new Date(ms).toISOString()));

const lead = { kind: "session" as const, sessionId: LEAD };

const leadCommand = (id: string, command: import("@polaris/protocol").ConstellationCommand) =>
  Effect.flatMap(Constellations, (graphs) => graphs.command(lead, commandId(id), command));

const tellNavigator = (id: string, text: string) =>
  leadCommand(
    id,
    C.Message.make({ constellationId: CID, target: MessageTarget.cases.Navigator.make({}), text })
  );

const leadSays = Effect.fnUntraced(function* (text: string) {
  const store = yield* EventStore;
  const turn = (yield* store.model).sessions.get(LEAD)?.turns.find((t) => t.status === "working");

  if (turn === undefined) throw new Error("No working Lead Turn");

  yield* store.commit({
    commandId: null,
    decide: () =>
      Effect.succeed([
        DomainEvent.cases.TurnItemCompleted.make({
          sessionId: LEAD,
          turnId: turn.id,
          subagentId: null,
          item: TurnItem.cases.AssistantMessage.make({ id: crypto.randomUUID(), text }),
        }),
      ]),
  });

  return turn.id;
});

const catchUp = Effect.gen(function* () {
  yield* TestClock.setTime(Date.now());
  yield* seed;
  yield* (yield* Constellations).command(navigator, commandId("start"), start());
  yield* leadCommand(
    "plan",
    C.Plan.make({
      constellationId: CID,
      operations: [PlanOperation.cases.Add.make({ task: task(A) })],
    })
  );
  const delivery = yield* ConstellationDelivery;
  yield* delivery.start();
  yield* leadSays("The plan is ready.");
  yield* finishObserved(LEAD, "completed", yield* now);
  yield* tellNavigator("summary", "The plan is ready.");
  yield* delivery.flush();
  yield* TestClock.adjust(2000);
  yield* delivery.flush();
  yield* finishObserved(NAV, "completed", yield* now);

  return delivery;
});

const watches = (w: ReturnType<typeof world>) =>
  w.turns.filter((turn) => turn.sessionId === NAV && watchTriggered(turn.trigger));

test.each([{ ownChanges: false }, { ownChanges: true }])(
  "a silent Lead Turn does not start a Watch at the ceiling (own changes: $ownChanges)",
  async ({ ownChanges }) => {
    const w = world();
    await w.run(
      Effect.gen(function* () {
        const delivery = yield* catchUp;
        expect(watches(w)).toHaveLength(1);
        yield* send(LEAD, "Check for updates.");

        if (ownChanges) {
          yield* leadCommand(
            "note",
            C.Note.make({ constellationId: CID, taskId: A, text: "Test planned." })
          );
          yield* leadCommand(
            "plan-edit",
            C.Plan.make({
              constellationId: CID,
              operations: [PlanOperation.cases.Add.make({ task: task(B) })],
            })
          );
        }

        yield* finishObserved(LEAD, "completed", yield* now);
        yield* delivery.flush();
        yield* TestClock.adjust(NAVIGATOR_DIGEST_CEILING_MS);
        yield* delivery.flush();
        expect(watches(w)).toHaveLength(1);
        expect(yield* delivery.pendingTimers).toBe(0);

        yield* tellNavigator("update", "A decision is needed.");
        yield* delivery.flush();
        yield* TestClock.adjust(2000);
        yield* delivery.flush();
        expect(watches(w)).toHaveLength(2);
        expect(watches(w)[1]?.trigger).toMatchObject({ leadTurnIds: [] });
        expect(watches(w)[1]?.prompt).toContain("A decision is needed.");
      })
    );
  }
);

const routineDigest = Effect.gen(function* () {
  const store = yield* EventStore;
  const session = (yield* store.model).sessions.get(LEAD)!.session;

  const turn = newTurn(
    session,
    "Routine digest",
    yield* now,
    "routine",
    TurnTrigger.cases.ConstellationDigest.make({ constellationId: CID })
  );

  yield* signal(LEAD, { type: "turn.send", turn });
  yield* leadSays("Still following the plan.");
  yield* finishObserved(LEAD, "completed", yield* now);

  return turn.id;
});

test("a digest-triggered status reply rides the next real Watch once but does not start one", async () => {
  const w = world();
  await w.run(
    Effect.gen(function* () {
      const delivery = yield* catchUp;
      const routine = yield* routineDigest;
      yield* delivery.flush();
      yield* TestClock.adjust(NAVIGATOR_DIGEST_CEILING_MS);
      yield* delivery.flush();
      expect(watches(w)).toHaveLength(1);
      expect(yield* delivery.pendingTimers).toBe(0);

      yield* tellNavigator("update", "A decision is needed.");
      yield* delivery.flush();
      yield* TestClock.adjust(2000);
      yield* delivery.flush();
      expect(watches(w)).toHaveLength(2);
      expect(watches(w)[1]?.trigger).toMatchObject({ leadTurnIds: [routine] });
      expect(watches(w)[1]?.prompt).toContain("Still following the plan.");
      yield* finishObserved(NAV, "completed", yield* now);

      yield* tellNavigator("later", "The decision has changed.");
      yield* delivery.flush();
      yield* TestClock.adjust(2000);
      yield* delivery.flush();
      expect(watches(w)).toHaveLength(3);
      expect(watches(w)[2]?.trigger).toMatchObject({ leadTurnIds: [] });
      expect(watches(w)[2]?.prompt).not.toContain("Still following the plan.");
    })
  );
});

test("a new user note gives a silent Lead Turn the normal routine ceiling", async () => {
  const w = world();
  await w.run(
    Effect.gen(function* () {
      const delivery = yield* catchUp;
      yield* send(LEAD, "Check for updates.");
      yield* (yield* Constellations).command(
        { kind: "user" },
        commandId("user-note"),
        C.Note.make({ constellationId: CID, taskId: A, text: "Run the migration off-hours." })
      );
      yield* finishObserved(LEAD, "completed", yield* now);
      yield* delivery.flush();
      yield* TestClock.adjust(NAVIGATOR_DIGEST_CEILING_MS - 1);
      yield* delivery.flush();
      expect(watches(w)).toHaveLength(1);
      yield* TestClock.adjust(1);
      yield* delivery.flush();
      expect(watches(w)).toHaveLength(2);
      expect(watches(w)[1]?.prompt).toContain("Run the migration off-hours.");
    })
  );
});

test("reopening the store does not turn an empty end or rider into a wake", async () => {
  const dir = newTempDir("watch-noop-");
  const file = join(dir, "state.sqlite");

  try {
    const before = world(file);

    const { routine, at } = await before.run(
      Effect.gen(function* () {
        yield* catchUp;
        yield* send(LEAD, "Check for updates.");
        yield* finishObserved(LEAD, "completed", yield* now);

        return { routine: yield* routineDigest, at: yield* Clock.currentTimeMillis };
      })
    );

    const restarted = world(file);
    await restarted.run(
      Effect.gen(function* () {
        yield* TestClock.setTime(at + NAVIGATOR_DIGEST_CEILING_MS);
        const delivery = yield* ConstellationDelivery;
        yield* delivery.start();
        yield* awaitDelivery();
        expect(watches(restarted)).toEqual([]);
        expect(yield* delivery.pendingTimers).toBe(0);

        yield* tellNavigator("after-restart", "A decision is needed.");
        yield* delivery.flush();
        yield* TestClock.adjust(2000);
        yield* delivery.flush();
        expect(watches(restarted).map((t) => t.trigger)).toMatchObject([
          { leadTurnIds: [routine] },
        ]);
      })
    );
  } finally {
    removeTempDir(dir);
  }
});
