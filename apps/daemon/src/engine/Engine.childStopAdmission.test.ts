import { expect, test } from "bun:test";
import { Command, CommandRejected, DomainEvent, SessionId } from "@polaris/protocol";
import { Effect, Fiber, Latch, Result } from "effect";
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
    const { layer, start, requests } = setup();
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
        const [first, concurrent] = yield* Effect.all([attempt, attempt], { concurrency: 2 });
        const reason = refusal(first);
        expect(reason).toContain("not confirm");
        expect(refusal(concurrent)).toBe(reason);
        expect(refusal(yield* attempt)).toBe(reason);
        expect(requests).toEqual({ commands: [commandTask.id], workers: [worker] });
        const model = yield* store.model;
        expect(model.workspaces.size).toBe(1);
        expect(model.sessions.get(child)?.session.state).not.toBe("archived");

        if (target === "parent archive")
          expect(model.sessions.get(parent)?.session.state).not.toBe("archived");
      }).pipe(Effect.provide(layer))
    );
  });
}

test("parent archive refuses an unanswered Turn interrupt even with no native roster", async () => {
  const { fake, layer, start } = setup({ endChildTurn: false });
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
      expect(refusal(yield* Effect.result(dispatch(archive)))).toContain("not confirm");
      expect(harness.interrupts).toBe(1);
      const store = yield* EventStore;
      expect((yield* store.model).sessions.get(parent)?.session.state).not.toBe("archived");
    }).pipe(Effect.provide(layer))
  );
});

test("a successful archive receipt never stops a later Turn's background work", async () => {
  const { fake, layer, requests, start } = setup();
  await Effect.runPromise(
    Effect.gen(function* () {
      const harness = yield* start;
      const attempt = dispatch(archiveChild, cid());
      const first = yield* Effect.forkChild(attempt);
      yield* waitUntil(() => requests.workers.length === 1);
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
    }).pipe(Effect.provide(layer))
  );
});

for (const target of ["parent archive", "workspace removal"] as const) {
  test(`${target} rechecks a second child's new work at commit`, async () => {
    const { layer, requests, start } = setup();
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
        yield* waitUntil(() => requests.workers.length === 1);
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
        expect(refusal(yield* Fiber.join(pending))).toContain("not confirm");
        const model = yield* store.model;
        expect(model.sessions.get(other.id)?.session.backgroundTasks).toEqual([commandTask]);

        if (target === "parent archive")
          expect(model.sessions.get(parent)?.session.state).not.toBe("archived");
      }).pipe(Effect.provide(layer))
    );
  });
}

test("removal fences a child before its busy lane; a fresh dispatch after restart still refuses", async () => {
  const release = Latch.makeUnsafe(false);
  const { layer, start, requests } = setup({ holdWorkerStop: release.await });

  const command = await Effect.runPromise(
    Effect.gen(function* () {
      const harness = yield* start;
      yield* dispatch(Command.cases.StopSubagent.make({ sessionId: child, subagentId: worker }));
      yield* waitUntil(() => requests.workers.length === 1);
      yield* legacyArchive;
      const remove = yield* removal;
      const pending = yield* dispatch(remove).pipe(Effect.result, Effect.forkChild);
      yield* waitFor((m) => m.sessions.get(child)?.session.subagent?.stopPending === true);
      harness.emit(HarnessEvent.Exited({ error: "Shared Harness detached" }));
      yield* waitFor((m) => m.sessions.get(child)?.session.backgroundTasks.length === 0);
      yield* release.open;
      expect(refusal(yield* Fiber.join(pending))).toContain("not confirm");

      return remove;
    }).pipe(Effect.ensuring(release.open), Effect.provide(layer))
  );

  await Effect.runPromise(
    Effect.gen(function* () {
      expect(refusal(yield* Effect.result(dispatch(command)))).toContain("not confirm");
      const store = yield* EventStore;
      expect((yield* store.model).workspaces.has(command.workspaceId)).toBe(true);
    }).pipe(Effect.provide(layer))
  );
});

test("disconnect before any Stop fences Archive until that attachment's owner exits", async () => {
  const { layer, start, ownerExit, requests } = setup();
  await Effect.runPromise(
    Effect.gen(function* () {
      const harness = yield* start;
      harness.emit(HarnessEvent.Exited({ error: "event stream disconnected" }));
      const detached = yield* waitFor((m) => m.sessions.get(child)?.session.state === "failed");
      expect(detached.sessions.get(child)?.session.subagent?.stopPending).toBe(true);
      expect(requests).toEqual({ commands: [], workers: [] });
      expect(refusal(yield* Effect.result(dispatch(archive)))).toContain("not confirm");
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
  const { layer, start, requests } = setup();
  await Effect.runPromise(
    Effect.gen(function* () {
      yield* start;
      expect(refusal(yield* Effect.result(dispatch(yield* removal)))).toContain("archive");
      expect(requests).toEqual({ commands: [], workers: [] });
    }).pipe(Effect.provide(layer))
  );
});
