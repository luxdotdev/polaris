import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  DomainEvent,
  MessageTarget,
  SetConstellationStateAction,
  type TurnId,
  WorkerPlacement,
} from "@polaris/protocol";
import { Clock, Effect } from "effect";
import { TestClock } from "effect/testing";
import { A, C, CID } from "../../engine/constellation.testing.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { commandId, LEAD, NAV, navigator, seed, start } from "../navigator/navigator.testing.ts";
import { Constellations } from "../service.ts";
import { ConstellationDelivery } from "./index.ts";
import {
  awaitDelivery,
  finish,
  finishObserved,
  send,
  session,
  wait,
  world,
  WORKER,
} from "./testing.ts";
import { NAVIGATOR_DIGEST_CEILING_MS, watchWindow } from "./watch.ts";
import {
  advance,
  kickoff,
  lead,
  leadSays,
  message,
  now,
  plan,
  user,
  watches,
} from "./watchReview.testing.ts";

test.each([
  ["Lead", lead],
  ["user", user],
] as const)("a kickoff dispatch by the %s follows its own Watch policy", async (_, by) => {
  const w = world();
  await w.run(
    Effect.gen(function* () {
      yield* kickoff;
      yield* plan(user);
      const graphs = yield* Constellations;
      yield* graphs.command(
        user,
        commandId("resume"),
        C.SetState.make({
          constellationId: CID,
          action: SetConstellationStateAction.cases.Resume.make({}),
        })
      );
      const store = yield* EventStore;
      yield* store.commit({
        commandId: null,
        decide: () =>
          Effect.succeed([DomainEvent.cases.SessionCreated.make({ session: session(WORKER) })]),
      });
      yield* (yield* ConstellationDelivery).start();
      yield* graphs.command(
        lead,
        commandId("question"),
        C.LeadAsk.make({
          constellationId: CID,
          text: "Which environment should we check?",
          blocking: true,
        })
      );
      yield* advance(2000);
      expect(watches(w)).toHaveLength(1);
      yield* finish(NAV, "completed", yield* now);
      yield* graphs.command(
        by,
        commandId("dispatch"),
        C.Dispatch.make({
          constellationId: CID,
          tasks: [
            { taskId: A, worker: WorkerPlacement.cases.Existing.make({ sessionId: WORKER }) },
          ],
        })
      );
      const record = (yield* store.model).constellations.get(CID)!;
      expect(record.graph.attempts).toHaveLength(1);

      const ownDispatch = by.kind === "session";
      expect(record.watch!.coveredNewsRevision >= record.watch!.newsRevision).toBe(ownDispatch);

      const turnId = ownDispatch
        ? yield* leadSays("I dispatched the worker.")
        : record.watch!.kickoff?.turnId;

      yield* finish(LEAD, "completed", yield* now);
      yield* advance(NAVIGATOR_DIGEST_CEILING_MS);
      expect(watches(w)).toHaveLength(ownDispatch ? 1 : 2);

      if (ownDispatch) {
        yield* message(lead, MessageTarget.cases.Navigator.make({}), "Review the dispatch.");
        yield* advance(2000);
      }

      expect(watches(w)[1]?.trigger).toMatchObject({ leadTurnIds: [turnId] });
    })
  );
});

const diagnosis = "The profile shows that the response is decoded twice.";

const longReply = `[log]: https://example.test/${"x".repeat(4000)}\n\n${diagnosis}`;

const setupConversation = Effect.gen(function* () {
  yield* TestClock.setTime(Date.now());
  yield* seed;
  yield* (yield* Constellations).command(
    navigator,
    commandId("start"),
    start({ brief: "Tell me what caused the slowdown." })
  );
});

const endConversation = Effect.gen(function* () {
  const turnId = yield* leadSays(longReply);
  yield* finish(LEAD, "completed", yield* now);
  const store = yield* EventStore;
  expect((yield* store.model).sessions.get(LEAD)?.turns[0]?.replyPreview).toBeNull();

  return { turnId, endedAt: yield* Clock.currentTimeMillis };
});

const expectRoutineReply = Effect.fnUntraced(function* (
  w: ReturnType<typeof world>,
  turnId: TurnId,
  deadline: number
) {
  const store = yield* EventStore;
  yield* wait(() =>
    Effect.map(
      store.model,
      (model) => model.constellations.get(CID)?.watch?.pending.has(turnId) === true
    )
  );
  yield* advance(deadline - (yield* Clock.currentTimeMillis) - 1);
  expect(watches(w)).toHaveLength(0);
  yield* advance(1);
  expect(watches(w).map((t) => t.trigger)).toMatchObject([{ leadTurnIds: [turnId] }]);
  expect(watches(w)[0]?.prompt).toContain(diagnosis);
});

test("a previewless conversational reply keeps the original routine ceiling", async () => {
  const w = world();
  await w.run(
    Effect.gen(function* () {
      yield* setupConversation;
      yield* (yield* ConstellationDelivery).start();
      const { turnId, endedAt } = yield* endConversation;
      yield* expectRoutineReply(w, turnId, endedAt + NAVIGATOR_DIGEST_CEILING_MS);
    })
  );
});

test("startup checking a conversational reply keeps the original end time", async () => {
  const dir = newTempDir("watch-reply-");
  const db = join(dir, "state.sqlite");

  try {
    const { turnId, endedAt } = await world(db).run(
      setupConversation.pipe(Effect.andThen(endConversation))
    );

    const w = world(db);
    await w.run(
      Effect.gen(function* () {
        yield* TestClock.setTime(endedAt + 25 * 60_000);
        yield* (yield* ConstellationDelivery).start();
        yield* expectRoutineReply(w, turnId, endedAt + NAVIGATOR_DIGEST_CEILING_MS);
      })
    );
  } finally {
    removeTempDir(dir);
  }
});

const proseChecks = Effect.gen(function* () {
  const store = yield* EventStore;

  const entries = yield* store.readConstellationEvents({
    constellationId: CID,
    after: 0,
    upTo: (yield* store.model).sequence,
  });

  return entries.flatMap(({ event }) =>
    DomainEvent.guards.LeadProseChecked(event) ? event.ends : []
  );
});

test("negative prose checks stay retired after a real Watch and after reopening SQLite", async () => {
  const dir = newTempDir("watch-negative-");
  const db = join(dir, "state.sqlite");
  const w = world(db);

  try {
    const live = await w.run(
      Effect.gen(function* () {
        yield* kickoff;
        yield* (yield* ConstellationDelivery).start();

        const negatives: TurnId[] = [];

        for (let i = 0; i < 3; i++) {
          if (i > 0) yield* send(LEAD, "Continue.");
          negatives.push(yield* leadSays("---"));
          yield* finishObserved(LEAD, "completed", yield* now);
        }

        expect(yield* proseChecks).toMatchObject(
          negatives.map((turnId) => ({ turnId, readableWithoutPreview: false }))
        );
        yield* message(
          lead,
          MessageTarget.cases.Navigator.make({}),
          "A separate decision is needed."
        );
        yield* advance(2000);
        expect(watches(w).map((t) => t.trigger)).toMatchObject([{ leadTurnIds: [] }]);
        const record = (yield* (yield* EventStore).model).constellations.get(CID)!;
        expect(watchWindow(record)).toBeNull();

        return { count: record.watch?.proseCandidates.size, at: yield* Clock.currentTimeMillis };
      })
    );

    const reopened = await world(db).run(
      Effect.gen(function* () {
        yield* TestClock.setTime(live.at);
        const store = yield* EventStore;
        const read = yield* store.model;
        yield* (yield* ConstellationDelivery).start();
        yield* awaitDelivery();

        return [read, yield* store.model].map(
          (model) => model.constellations.get(CID)?.watch?.proseCandidates.size
        );
      })
    );

    expect([live.count, ...reopened]).toEqual([0, 0, 0]);
  } finally {
    removeTempDir(dir);
  }
});

test("startup retires multiple batches of negative checks without dropping a later question", async () => {
  const dir = newTempDir("watch-batched-");
  const db = join(dir, "state.sqlite");
  const question = "Which option do you want?";

  try {
    const { at, negatives, questionTurn } = await world(db).run(
      Effect.gen(function* () {
        yield* kickoff;
        const negatives: TurnId[] = [];

        for (let i = 0; i < 32; i++) {
          if (i > 0) yield* send(LEAD, "Continue.");
          negatives.push(yield* leadSays("---"));
          yield* finish(LEAD, "completed", yield* now);
        }

        yield* send(LEAD, "Continue.");
        const questionTurn = yield* leadSays(question);
        yield* finish(LEAD, "completed", yield* now);

        return { at: yield* Clock.currentTimeMillis, negatives, questionTurn };
      })
    );

    const w = world(db);
    await w.run(
      Effect.gen(function* () {
        yield* TestClock.setTime(at);
        const store = yield* EventStore;
        const before = (yield* store.model).constellations.get(CID)?.watch;
        expect([...(before?.proseCandidates.keys() ?? [])]).toEqual([...negatives, questionTurn]);
        yield* (yield* ConstellationDelivery).start();
        yield* awaitDelivery();
        expect((yield* store.model).constellations.get(CID)?.watch?.proseCandidates.size).toBe(0);
        expect(yield* proseChecks).toMatchObject(
          negatives.map((turnId) => ({ turnId, readableWithoutPreview: false }))
        );
        yield* advance(2000);
        expect(watches(w)).toHaveLength(1);
        expect(watches(w)[0]?.prompt).toContain(question);
      })
    );
  } finally {
    removeTempDir(dir);
  }
});
