import { expect, test } from "bun:test";
import { ApprovalRequest, RequestId } from "@polaris/protocol";
import { Effect, Fiber, Latch } from "effect";
import { newTurn } from "../constellation/delivery/turns.ts";
import { EventStore } from "../store/EventStore.ts";
import { CID } from "./constellation.testing.ts";
import { recoveryCandidates, recoverSession } from "./recovery.constellation.ts";
import { setup, world, WORKER, send, signal } from "../constellation/delivery/testing.ts";

test("an owner replaced while recovery waits to commit leaves the Turn and Attempt untouched", async () => {
  const w = world();
  await w.run(
    Effect.gen(function* () {
      yield* setup();
      yield* send(WORKER);
      const store = yield* EventStore;
      const submitted = Latch.makeUnsafe(false);
      const resume = Latch.makeUnsafe(false);

      const paused = {
        ...store,
        commit: ((options) =>
          submitted.open.pipe(
            Effect.andThen(resume.await),
            Effect.andThen(store.commit(options))
          )) satisfies typeof store.commit,
      };

      const stopped = {};
      let owner = stopped;

      const recovery = yield* recoverSession(
        { store: paused },
        WORKER,
        "restart",
        new Date().toISOString(),
        "harness-restart",
        () => owner === stopped
      ).pipe(Effect.forkChild);

      yield* submitted.await;
      owner = {};
      yield* resume.open;
      yield* Fiber.join(recovery);
      const model = yield* store.model;
      expect(model.sessions.get(WORKER)?.turns.at(-1)?.status).toBe("working");
      expect(model.constellations.get(CID)?.interruptions.size).toBe(0);
    })
  );
});

/** Ahead of the real clock that `setup` starts the attempt on. */
const secondsAhead = (seconds: number) => new Date(Date.now() + seconds * 1000).toISOString();

const TURN_AT = secondsAhead(3601);

const APPROVAL_AT = secondsAhead(3602);

const END_AT = secondsAhead(3603);

const begin = Effect.gen(function* () {
  yield* setup();
  const store = yield* EventStore;
  const model = yield* store.model;
  const attempt = model.constellations.get(CID)!.graph.attempts[0]!;
  expect(attempt.startedAt < TURN_AT).toBe(true);
  const turn = newTurn(model.sessions.get(WORKER)!.session, "Work", TURN_AT, "worker-turn");
  yield* signal(WORKER, { type: "turn.send", turn });
  yield* signal(WORKER, { type: "harness.opened" });
  expect((yield* store.model).sessions.get(WORKER)?.turns.at(-1)).toMatchObject({
    id: turn.id,
    status: "working",
  });

  return { store, turn, attempt };
});

test("approval eligibility is recorded before daemon recovery withdraws approvals; user interruption is not proof", async () => {
  await world().run(
    Effect.gen(function* () {
      const { store, turn, attempt } = yield* begin;

      const approval = new ApprovalRequest({
        id: RequestId.make("approval"),
        sessionId: WORKER,
        turnId: turn.id,
        kind: "file-change",
        title: "Edit",
        detail: null,
        options: [],
        openedAt: APPROVAL_AT,
      });

      yield* signal(WORKER, { type: "harness.approvalRequested", request: approval });
      expect((yield* store.model).sessions.get(WORKER)?.pending.get(approval.id)?.turnId).toBe(
        turn.id
      );

      yield* recoverSession({ store }, WORKER, "upgrade", END_AT);
      const model = yield* store.model;
      expect(model.sessions.get(WORKER)!.pending.size).toBe(0);
      expect(model.sessions.get(WORKER)?.turns.at(-1)).toMatchObject({
        id: turn.id,
        status: "interrupted",
        endedAt: END_AT,
      });
      expect([...model.constellations.get(CID)!.interruptions.values()]).toMatchObject([
        { attemptId: attempt.id, turnId: turn.id, eligible: false, at: END_AT },
      ]);
      expect(recoveryCandidates(model)).toEqual([]);
    })
  );

  await world().run(
    Effect.gen(function* () {
      const { store, turn } = yield* begin;
      yield* signal(WORKER, { type: "turn.interrupt", force: false, at: APPROVAL_AT });
      yield* signal(WORKER, {
        type: "harness.turnEnded",
        turnId: turn.id,
        status: "interrupted",
        error: null,
        checkpoint: null,
        at: END_AT,
      });
      const model = yield* store.model;
      expect(model.sessions.get(WORKER)?.turns.at(-1)).toMatchObject({
        id: turn.id,
        status: "interrupted",
        endedAt: END_AT,
        interruptRequestedAt: APPROVAL_AT,
      });
      expect(model.constellations.get(CID)!.interruptions.size).toBe(0);
      expect(recoveryCandidates(model)).toEqual([]);
    })
  );
});
