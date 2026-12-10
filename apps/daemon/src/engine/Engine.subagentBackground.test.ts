import { expect, test } from "bun:test";
import { Command, CommandRejected } from "@polaris/protocol";
import { Effect, Fiber, Result } from "effect";
import { Rpc } from "effect/rpc";
import { HarnessEvent } from "../harness/HarnessDriver.ts";
import { EventStore } from "../store/EventStore.ts";
import { queueOf } from "../store/queuedTurns.ts";
import { Engine } from "./Engine.ts";
import { dispatchForClient } from "./rpc.ts";
import {
  archive,
  child,
  commandTask,
  dispatch,
  end,
  legacyArchive,
  parent,
  setup,
  tighten,
  worker,
} from "./subagentBackground.testing.ts";
import { cid, waitFor, waitUntil } from "./testing.ts";

for (const [name, trigger] of [
  ["archiving", archive],
  ["tightening", tighten],
] as const) {
  test(`${name} a parent stops and confirms native work after the Polaris Subagent's Turn`, async () => {
    const { fake, requests, layer, start } = setup();
    await Effect.runPromise(
      Effect.gen(function* () {
        const harness = yield* start;
        const store = yield* EventStore;
        const dispatching = yield* Effect.forkChild(dispatch(trigger));
        yield* waitUntil(
          () => requests.commands.length > 0 && requests.workers.length > 0,
          600,
          "child-owned native Stop requests"
        );
        expect(requests).toEqual({ commands: [commandTask.id], workers: [worker] });
        expect(harness.closed).toBe(false);
        expect((yield* store.model).sessions.get(child)?.session.backgroundTasks).toEqual([
          commandTask,
        ]);
        expect((yield* store.model).sessions.get(child)?.subagents.has(worker)).toBe(true);

        if (name === "archiving")
          expect((yield* store.model).sessions.get(parent)?.session.state).not.toBe("archived");
        harness.emit(
          HarnessEvent.BackgroundTasksChanged({ tasks: [] }),
          HarnessEvent.SubagentEnded({ subagentId: worker, status: "interrupted" })
        );
        yield* Fiber.join(dispatching);
        const model = yield* waitFor((m) => m.sessions.get(child)?.session.state === "dormant");
        expect(model.sessions.get(child)?.session.backgroundTasks).toEqual([]);
        expect(model.sessions.get(child)?.subagents.has(worker)).toBe(false);
        expect(fake.server.restarts).toBe(0);
      }).pipe(Effect.provide(layer))
    );
  });
}

test("a refused stop and an unconfirmed stop leave shared native work attached and visible", async () => {
  const { fake, requests, layer, start } = setup({ refuse: true });
  await Effect.runPromise(
    Effect.gen(function* () {
      const harness = yield* start;
      const store = yield* EventStore;
      yield* dispatch(tighten);
      yield* waitUntil(() => harness.modes.includes("supervised"));
      const record = (yield* store.model).sessions.get(child);
      expect(record?.session.permissionMode).toBe("supervised");
      expect(record?.session.backgroundTasks).toEqual([commandTask]);
      expect(record?.subagents.has(worker)).toBe(true);
      expect(requests).toEqual({ commands: [commandTask.id], workers: [worker] });
      expect(harness.closed).toBe(false);
      expect(fake.server.restarts).toBe(0);
    }).pipe(Effect.provide(layer))
  );
});

test("a queued Turn waits for native stop reports even if the interrupted Turn completes", async () => {
  const { fake, layer, start, requests } = setup({ endChildTurn: false });
  await Effect.runPromise(
    Effect.gen(function* () {
      const harness = yield* start;
      const engine = yield* Engine;

      const command = Command.cases.SendTurn.make({
        sessionId: child,
        prompt: "Follow up",
        attachments: [],
      });

      yield* dispatchForClient(
        engine,
        new Rpc.ServerClient(1),
        { command, commandId: cid() },
        true
      );
      const store = yield* EventStore;
      expect(
        queueOf((yield* store.model).sessions.get(child)!).map(({ prompt }) => prompt)
      ).toEqual(["Follow up"]);
      yield* dispatch(tighten);
      yield* waitUntil(() => requests.commands.length > 0 && requests.workers.length > 0);
      harness.emit(end(harness.turns[0]!.turnId));
      yield* waitUntil(() => harness.modes.includes("supervised")); // The grace expired.
      expect(harness.turns.map(({ prompt }) => prompt)).toEqual(["Check fixtures"]);
      const resume = Command.cases.ResumeQueue.make({ sessionId: child });
      const blocked = yield* dispatch(resume).pipe(Effect.result);

      if (!Result.isFailure(blocked) || !(blocked.failure instanceof CommandRejected))
        throw new Error("Expected the pending native Stop to fence the queue");
      expect(blocked.failure.reason).toContain("not confirmed");
      harness.emit(
        HarnessEvent.BackgroundTasksChanged({ tasks: [] }),
        HarnessEvent.SubagentEnded({ subagentId: worker, status: "interrupted" })
      );
      yield* waitFor((m) => m.sessions.get(child)?.subagents.size === 0);
      yield* dispatch(resume);
      yield* waitUntil(() => fake.latest(child)?.turns.at(-1)?.prompt === "Follow up");
      expect(harness.modes.at(-1)).toBe("supervised");
    }).pipe(Effect.provide(layer))
  );
});

test("an owning Harness can confirm an idle Polaris Subagent's work stopped by closing", async () => {
  const { layer, start } = setup({ refuse: true, shared: false });
  await Effect.runPromise(
    Effect.gen(function* () {
      const harness = yield* start;
      yield* dispatch(tighten);
      yield* waitUntil(() => harness.closed);
      const model = yield* waitFor((m) => m.sessions.get(child)?.session.state === "dormant");
      expect(model.sessions.get(child)?.session.backgroundTasks).toEqual([]);
      expect(model.sessions.get(child)?.subagents.has(worker)).toBe(false);
    }).pipe(Effect.provide(layer))
  );
});

for (const [outcome, behavior] of [
  ["confirmed", "waits for native Stop confirmation"],
  ["unanswered", "refuses without native Stop confirmation"],
  ["detached", "refuses when the shared Harness detaches instead of confirming Stop"],
] as const) {
  test(`Workspace removal ${behavior}`, async () => {
    const { layer, start, requests } = setup();
    await Effect.runPromise(
      Effect.gen(function* () {
        const harness = yield* start;
        const store = yield* EventStore;
        const workspaceId = (yield* store.model).sessions.get(parent)!.session.workspaceId;
        yield* legacyArchive;
        const remove = Command.cases.RemoveWorkspace.make({ workspaceId });
        const pending = yield* dispatch(remove).pipe(Effect.result, Effect.forkChild);

        yield* waitUntil(
          () => requests.commands.length === 1 && requests.workers.length === 1,
          1200,
          "Workspace removal's native Stop requests"
        );
        expect((yield* store.model).workspaces.has(workspaceId)).toBe(true);
        expect(harness.closed).toBe(false);

        if (outcome === "confirmed") {
          harness.emit(
            HarnessEvent.BackgroundTasksChanged({ tasks: [] }),
            HarnessEvent.SubagentEnded({ subagentId: worker, status: "interrupted" })
          );
          expect(Result.isSuccess(yield* Fiber.join(pending))).toBe(true);
          expect((yield* store.model).workspaces.has(workspaceId)).toBe(false);

          return;
        }

        if (outcome === "detached") {
          harness.emit(HarnessEvent.Exited({ error: "Shared Harness subscription closed" }));
        }

        const refused = yield* Fiber.join(pending);

        if (!Result.isFailure(refused) || !(refused.failure instanceof CommandRejected))
          throw new Error("expected Workspace removal to be refused");
        expect(refused.failure.reason).toContain("not confirm");
        expect((yield* store.model).workspaces.has(workspaceId)).toBe(true);

        if (outcome === "detached") {
          const retry = yield* dispatch(remove).pipe(Effect.result);
          expect(Result.isFailure(retry)).toBe(true);
          expect((yield* store.model).workspaces.has(workspaceId)).toBe(true);
        } else {
          expect((yield* store.model).sessions.get(child)?.session.backgroundTasks).toEqual([
            commandTask,
          ]);
          expect(harness.closed).toBe(false);
        }
      }).pipe(Effect.provide(layer))
    );
  });
}
