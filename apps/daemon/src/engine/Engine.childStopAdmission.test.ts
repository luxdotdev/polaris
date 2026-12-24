import { expect, test } from "bun:test";
import { Command, CommandRejected, DomainEvent, SessionId } from "@polaris/protocol";
import { Clock, Deferred, Duration, Effect, Fiber, Latch, Layer, Result } from "effect";
import { HarnessEvent } from "../harness/HarnessDriver.ts";
import { EventStore } from "../store/EventStore.ts";
import { patchSession } from "../store/patch.ts";
import {
  archive,
  child,
  commandTask,
  dispatch,
  end,
  legacyArchive,
  parent,
  setup,
  worker,
} from "./subagentBackground.testing.ts";
import { cid, waitFor, waitUntil } from "./testing.ts";

/** Hold the fixture's confirmation grace until the test supplies evidence or expires it. */
const confirmationClock = () => {
  const live = Effect.runSync(Clock.Clock);
  const waiting = Latch.makeUnsafe(false);
  const expire = Latch.makeUnsafe(false);

  const clock: Clock.Clock = {
    currentTimeMillisUnsafe: () => live.currentTimeMillisUnsafe(),
    currentTimeMillis: live.currentTimeMillis,
    currentTimeNanosUnsafe: () => live.currentTimeNanosUnsafe(),
    currentTimeNanos: live.currentTimeNanos,
    monotonicTimeNanosUnsafe: () => live.monotonicTimeNanosUnsafe(),
    monotonicTimeNanos: live.monotonicTimeNanos,
    sleep: (duration) =>
      Duration.toMillis(duration) === 200
        ? waiting.open.pipe(Effect.andThen(expire.await))
        : live.sleep(duration),
  };

  return { clock, waiting, expire };
};

const stopFixture = (options?: Parameters<typeof setup>[0]) => {
  const timer = confirmationClock();
  const fixture = setup(options);

  return {
    ...fixture,
    timer,
    layer: fixture.layer.pipe(Layer.provide(Layer.succeed(Clock.Clock)(timer.clock))),
  };
};

const useClock =
  (timer: ReturnType<typeof confirmationClock>) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provideService(effect, Clock.Clock, timer.clock);

const archiveChild = Command.cases.ArchiveSession.make({
  sessionId: child,
  deleteMergedBranch: false,
});

const removal = Effect.gen(function* () {
  const store = yield* EventStore;
  const workspaceId = (yield* store.model).sessions.get(parent)!.session.workspaceId;

  return Command.cases.RemoveWorkspace.make({ workspaceId });
});

const refusal = (result: Result.Result<unknown, unknown>) => {
  if (Result.isSuccess(result) || !(result.failure instanceof CommandRejected))
    throw new Error("Expected a destructive command to be rejected");

  return result.failure.reason;
};

for (const target of ["parent archive", "child archive", "workspace removal"] as const) {
  test(`${target} issues Stops once for a concurrent duplicate and replays its rejection`, async () => {
    const workerEntered = Latch.makeUnsafe(false);
    const resumeWorker = Latch.makeUnsafe(false);
    const duplicateEntered = Latch.makeUnsafe(false);

    const { layer, start, requests, timer } = stopFixture({
      holdWorkerStop: workerEntered.open.pipe(Effect.andThen(resumeWorker.await)),
    });

    await Effect.runPromise(
      Effect.gen(function* () {
        yield* start;
        const store = yield* EventStore;
        let command: Command = target === "child archive" ? archiveChild : archive;

        if (target === "workspace removal") {
          yield* legacyArchive;
          command = yield* removal;
        }

        const attempt = dispatch(command, cid()).pipe(Effect.result);
        const first = yield* Effect.forkChild(attempt);
        yield* workerEntered.await;

        const concurrent = yield* Effect.forkChild(
          duplicateEntered.open.pipe(Effect.andThen(attempt))
        );

        yield* duplicateEntered.await;
        yield* waitUntil(() => requests.commands.includes(commandTask.id));
        yield* timer.waiting.await;
        yield* resumeWorker.open;
        yield* timer.expire.open;
        const reason = refusal(yield* Fiber.join(first));
        expect(reason).toContain("not confirm");
        expect(refusal(yield* Fiber.join(concurrent))).toBe(reason);
        expect(refusal(yield* attempt)).toBe(reason);
        expect(requests).toEqual({ commands: [commandTask.id], workers: [worker] });
        const model = yield* store.model;
        expect(model.workspaces.size).toBe(1);
        expect(model.sessions.get(child)?.session.state).not.toBe("archived");

        if (target === "parent archive")
          expect(model.sessions.get(parent)?.session.state).not.toBe("archived");
      }).pipe(Effect.provide(layer), useClock(timer))
    );
  });
}

test("parent archive refuses an unanswered Turn interrupt even with no native roster", async () => {
  const { fake, layer, start, timer } = stopFixture({ endChildTurn: false });
  await Effect.runPromise(
    Effect.gen(function* () {
      const harness = yield* start;
      harness.emit(
        HarnessEvent.BackgroundTasksChanged({ tasks: [] }),
        HarnessEvent.SubagentEnded({ subagentId: worker, status: "interrupted" })
      );
      const lead = fake.latest(parent)!;
      lead.emit(end(lead.turns[0]!.turnId));
      yield* waitFor(
        (model) =>
          model.sessions.get(parent)?.session.state === "idle" &&
          model.sessions.get(child)?.subagents.size === 0 &&
          model.sessions.get(child)?.session.backgroundTasks.length === 0
      );
      const pending = yield* dispatch(archive).pipe(Effect.result, Effect.forkChild);
      yield* waitUntil(() => harness.interrupts === 1, undefined, "child Harness was interrupted");
      yield* timer.waiting.await;
      yield* timer.expire.open;
      expect(refusal(yield* Fiber.join(pending))).toContain("not confirm");
      expect(harness.interrupts).toBe(1);
      const store = yield* EventStore;
      expect((yield* store.model).sessions.get(parent)?.session.state).not.toBe("archived");
    }).pipe(Effect.provide(layer), useClock(timer))
  );
});

test("a successful archive receipt never stops a later Turn's background work", async () => {
  const workerEntered = Latch.makeUnsafe(false);

  const { fake, layer, requests, start, timer } = stopFixture({
    holdWorkerStop: workerEntered.open,
  });

  await Effect.runPromise(
    Effect.gen(function* () {
      const harness = yield* start;
      const attempt = dispatch(archiveChild, cid());
      const first = yield* Effect.forkChild(attempt);
      yield* workerEntered.await;
      harness.emit(
        HarnessEvent.BackgroundTasksChanged({ tasks: [] }),
        HarnessEvent.SubagentEnded({ subagentId: worker, status: "interrupted" })
      );
      const ack = yield* Fiber.join(first);
      yield* waitUntil(() => harness.closed);
      yield* dispatch(Command.cases.UnarchiveSession.make({ sessionId: child }));
      yield* dispatch(
        Command.cases.SendTurn.make({ sessionId: child, prompt: "Run again", attachments: [] })
      );
      yield* waitUntil(() => fake.latest(child)?.turns[0]?.prompt === "Run again");
      const next = fake.latest(child)!;
      next.emit(
        HarnessEvent.BackgroundTasksChanged({ tasks: [commandTask] }),
        end(next.turns[0]!.turnId)
      );
      yield* waitFor((m) => m.sessions.get(child)?.session.state === "idle");
      expect(yield* attempt).toEqual(ack);
      expect(requests.commands).toEqual([commandTask.id]);
      expect(next.closed).toBe(false);
    }).pipe(Effect.provide(layer), useClock(timer))
  );
});

for (const target of ["parent archive", "workspace removal"] as const) {
  test(`${target} rechecks a second child's new work at commit`, async () => {
    const workerEntered = Latch.makeUnsafe(false);
    const resumeWorker = Latch.makeUnsafe(false);

    const { layer, start, timer } = stopFixture({
      holdWorkerStop: workerEntered.open.pipe(Effect.andThen(resumeWorker.await)),
    });

    await Effect.runPromise(
      Effect.gen(function* () {
        const harness = yield* start;
        const store = yield* EventStore;
        const first = (yield* store.model).sessions.get(child)!.session;

        const other = patchSession(first, {
          id: SessionId.make("other-child"),
          backgroundTasks: [],
        });

        yield* store.commit({
          commandId: null,
          decide: () => Effect.succeed([DomainEvent.cases.SessionCreated.make({ session: other })]),
        });

        if (target === "workspace removal") yield* legacyArchive;
        const command = target === "workspace removal" ? yield* removal : archive;
        const pending = yield* dispatch(command).pipe(Effect.result, Effect.forkChild);
        yield* workerEntered.await;
        yield* store.commit({
          commandId: null,
          decide: () =>
            Effect.succeed([
              DomainEvent.cases.SessionBackgroundTasksChanged.make({
                sessionId: other.id,
                tasks: [commandTask],
                reportsPending: false,
              }),
            ]),
        });
        harness.emit(
          HarnessEvent.BackgroundTasksChanged({ tasks: [] }),
          HarnessEvent.SubagentEnded({ subagentId: worker, status: "interrupted" })
        );
        yield* waitFor((m) => m.sessions.get(child)?.session.subagent?.stopPending === false);
        yield* resumeWorker.open;
        expect(refusal(yield* Fiber.join(pending))).toContain("not confirm");
        const model = yield* store.model;
        expect(model.sessions.get(child)?.session.backgroundTasks).toEqual([]);
        expect(model.sessions.get(child)?.subagents.size).toBe(0);
        expect(model.sessions.get(other.id)?.session.backgroundTasks).toEqual([commandTask]);
        expect(model.workspaces.has(first.workspaceId)).toBe(true);

        if (target === "parent archive")
          expect(model.sessions.get(parent)?.session.state).not.toBe("archived");
      }).pipe(Effect.provide(layer), useClock(timer))
    );
  });
}

test("removal fences a child before its busy lane; a fresh dispatch after restart still refuses", async () => {
  const release = Latch.makeUnsafe(false);
  const entered = Latch.makeUnsafe(false);

  const { layer, start, timer } = stopFixture({
    holdWorkerStop: entered.open.pipe(Effect.andThen(release.await)),
  });

  const command = await Effect.runPromise(
    Effect.gen(function* () {
      const harness = yield* start;
      yield* dispatch(Command.cases.StopSubagent.make({ sessionId: child, subagentId: worker }));
      yield* entered.await;
      yield* legacyArchive;
      const remove = yield* removal;
      const pending = yield* dispatch(remove).pipe(Effect.result, Effect.forkChild);
      yield* waitFor((m) => m.sessions.get(child)?.session.subagent?.stopPending === true);
      harness.emit(HarnessEvent.Exited({ error: "Shared Harness detached" }));
      yield* waitFor((m) => m.sessions.get(child)?.session.backgroundTasks.length === 0);
      yield* release.open;
      expect(refusal(yield* Fiber.join(pending))).toContain("not confirm");

      return remove;
    }).pipe(Effect.ensuring(release.open), Effect.provide(layer), useClock(timer))
  );

  await Effect.runPromise(
    Effect.gen(function* () {
      expect(refusal(yield* Effect.result(dispatch(command)))).toContain("not confirm");
      const store = yield* EventStore;
      expect((yield* store.model).workspaces.has(command.workspaceId)).toBe(true);
    }).pipe(Effect.provide(layer), useClock(timer))
  );
});

test("disconnect before any Stop fences Archive until that attachment's owner exits", async () => {
  const { layer, start, ownerExit, requests } = setup();
  await Effect.runPromise(
    Effect.gen(function* () {
      const harness = yield* start;
      harness.emit(HarnessEvent.Exited({ error: "event stream disconnected" }));

      // A crash while Idle leaves the child Dormant, which alone would let it be archived.
      const detached = yield* waitFor((m) => m.sessions.get(child)?.session.state === "dormant");
      expect(detached.sessions.get(child)?.session.subagent?.stopPending).toBe(true);
      expect(detached.sessions.get(child)?.session.backgroundTasks).toEqual([]);
      expect(requests).toEqual({ commands: [], workers: [] });

      for (const command of [archive, archiveChild])
        expect(refusal(yield* Effect.result(dispatch(command)))).toContain("not confirm");

      const fenced = yield* (yield* EventStore).model;
      expect(fenced.sessions.get(child)?.session.subagent?.stopPending).toBe(true);
      expect(fenced.sessions.get(child)?.session.state).toBe("dormant");
      expect(fenced.sessions.get(parent)?.session.state).toBe("idle");
      yield* ownerExit.open;
      yield* waitFor((m) => m.sessions.get(child)?.session.subagent?.stopPending === false);
      yield* dispatch(archive);
      expect((yield* (yield* EventStore).model).sessions.get(parent)?.session.state).toBe(
        "archived"
      );
    }).pipe(Effect.provide(layer))
  );
});

test("an invalid removal does not send Stops", async () => {
  const observed = Deferred.makeUnsafe<void>();

  const { layer, start, requests } = setup({
    holdWorkerStop: Deferred.succeed(observed, undefined),
  });

  await Effect.runPromise(
    Effect.gen(function* () {
      yield* start;
      expect(refusal(yield* Effect.result(dispatch(yield* removal)))).toContain("archive");
      expect(requests).toEqual({ commands: [], workers: [] });
      yield* dispatch(Command.cases.StopSubagent.make({ sessionId: child, subagentId: worker }));
      yield* Deferred.await(observed);
      expect(requests).toEqual({ commands: [], workers: [worker] });
    }).pipe(Effect.provide(layer))
  );
});
