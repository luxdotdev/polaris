import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  Actor,
  ApprovalDecision,
  Command,
  ScheduleId,
  SessionId,
  SessionPlacement,
  Starter,
} from "@polaris/protocol";
import { Effect, Fiber, Result } from "effect";
import type { TurnInput } from "../harness/HarnessDriver.ts";
import { EventStore } from "../store/EventStore.ts";
import { Engine } from "./Engine.ts";
import {
  cid,
  completesTurns,
  engineLayer,
  fakeRepo,
  makeFakeDriver,
  makeFakes,
  tempDir,
  waitFor,
} from "./testing.ts";

const root = SessionId.make("maker");

const scheduleId = ScheduleId.make("schedule-1");

const program = Effect.gen(function* () {
  const engine = yield* Engine;
  const store = yield* EventStore;
  yield* engine.dispatch({
    commandId: cid(),
    deviceLabel: "test",
    command: Command.cases.RegisterWorkspace.make({ path: fakeRepo(), name: null }),
  });
  const workspace = [...(yield* store.model).workspaces.values()][0]!;

  const startCommand = (sessionId: SessionId, prompt = "Work") =>
    Command.cases.StartSession.make({
      sessionId,
      workspaceId: workspace.id,
      harness: "codex",
      placement: SessionPlacement.cases.InPlace.make({}),
      permissionMode: "supervised",
      model: null,
      effort: null,
      prompt,
      attachments: [],
    });

  yield* engine.dispatch({
    commandId: cid(),
    deviceLabel: "test",
    command: startCommand(root, "Lead"),
  });
  const fired = Array.from({ length: 6 }, (_, i) => SessionId.make(`fired-${i}`));

  // Each firing starts a session that ends its Turn and goes idle, as firing.ts sends it.
  for (const sessionId of fired) {
    yield* engine.dispatch({
      commandId: cid(),
      deviceLabel: "Schedule",
      actor: Actor.cases.Schedule.make({ scheduleId, scheduledFor: "2026-12-11T12:00:00.000Z" }),
      starter: Starter.cases.Schedule.make({ scheduleId, chain: [root] }),
      command: startCommand(sessionId),
    });
    yield* waitFor((m) => m.sessions.get(sessionId)?.session.state === "idle");
  }

  const wake = (sessionId: SessionId) =>
    Effect.result(
      engine.dispatch({
        commandId: cid(),
        deviceLabel: "test",
        agentSessionId: root,
        command: Command.cases.SendTurn.make({
          sessionId,
          prompt: "Wake",
          attachments: [],
          queue: false,
        }),
      })
    );

  // The user allows the maker's Turns into its chain always, as a lead setup does.
  const first = yield* Effect.forkChild(wake(fired[0]!));
  const asked = yield* waitFor((m) => (m.sessions.get(root)?.pending.size ?? 0) > 0);
  yield* engine.dispatch({
    commandId: cid(),
    deviceLabel: "test",
    command: Command.cases.RespondToApproval.make({
      sessionId: root,
      requestId: [...asked.sessions.get(root)!.pending.values()][0]!.id,
      decision: ApprovalDecision.cases.Allow.make({ remember: true, grantScope: "session" }),
    }),
  });
  const wakes: Array<string> = [];

  for (const [i, sessionId] of fired.entries()) {
    const woke = i === 0 ? yield* Fiber.join(first) : yield* wake(sessionId);
    wakes.push(
      Result.isSuccess(woke)
        ? "allowed"
        : "reason" in woke.failure
          ? String(woke.failure.reason)
          : woke.failure.message
    );
  }

  const running = [...(yield* store.model).sessions.values()].filter(
    ({ session }) => fired.includes(session.id) && session.state === "working"
  );

  return { wakes, running: running.length };
});

// V-336: a wake of a Schedule-started session spent no budget; 8 ran under a limit of 5.
test("the maker chain wakes its Schedule-started sessions only within the start limit", async () => {
  // Only the first prompt ends; a wake stays working, so it holds its slot.
  const driver = makeFakeDriver("codex", {
    onTurn: (input: TurnInput) => (input.prompt === "Work" ? completesTurns()(input) : []),
  });

  const { wakes, running } = await Effect.runPromise(
    program.pipe(
      Effect.provide(
        engineLayer({
          filename: join(tempDir(), "state.sqlite"),
          fakes: makeFakes(),
          drivers: [driver],
        })
      )
    )
  );

  expect(wakes.slice(0, 5)).toEqual(["allowed", "allowed", "allowed", "allowed", "allowed"]);
  expect(wakes[5]).toContain("already have 5 running sessions");
  expect(running).toBe(5);
});
