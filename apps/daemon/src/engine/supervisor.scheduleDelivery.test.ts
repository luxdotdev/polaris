import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  Actor,
  Command,
  ScheduleId,
  SessionId,
  SessionPlacement,
  TurnId,
  TurnTrigger,
} from "@polaris/protocol";
import { Deferred, Effect, Latch } from "effect";
import { HarnessError, HarnessEvent, type TurnInput } from "../harness/HarnessDriver.ts";
import { EventStore } from "../store/EventStore.ts";
import { Engine } from "./Engine.ts";
import { deliveryReceipt } from "./scheduleDelivery.ts";
import {
  cid,
  engineLayer,
  fakeRepo,
  makeFakeDriver,
  makeFakes,
  tempDir,
  waitFor,
} from "./testing.ts";

const sessionId = SessionId.make("scheduled-session");

const actor = Actor.cases.Schedule.make({
  scheduleId: ScheduleId.make("schedule"),
  scheduledFor: "2026-12-10T16:00:00.000Z",
});

const start = Effect.fnUntraced(function* (harness: string) {
  const engine = yield* Engine;

  const dispatch = (command: Command) =>
    engine.dispatch({ commandId: cid(), command, actor, deviceLabel: "Schedule" });

  yield* dispatch(Command.cases.RegisterWorkspace.make({ path: fakeRepo(), name: null }));
  const model = yield* waitFor((m) => m.workspaces.size === 1);
  yield* dispatch(
    Command.cases.StartSession.make({
      sessionId,
      workspaceId: [...model.workspaces.keys()][0]!,
      harness,
      placement: SessionPlacement.cases.InPlace.make({}),
      permissionMode: "supervised",
      model: null,
      effort: null,
      prompt: "Check the build",
      attachments: [],
    })
  );
});

// "typed in the TUI": Codex reports the user's own Turn under the one being sent, then refuses the send.
test.each(["rejected", "reported", "typed in the TUI", "reserved locally"] as const)(
  "durable receipts when a scheduled send is %s",
  async (scenario) => {
    const kind = {
      rejected: "codex",
      reported: "opencode",
      "typed in the TUI": "codex",
      "reserved locally": "claude",
    }[scenario];

    const fake = makeFakeDriver(kind);
    const release = Latch.makeUnsafe(false);
    const submitted = Deferred.makeUnsafe<TurnId>();

    const driver = {
      ...fake,
      driver: {
        ...fake.driver,
        open: (options: Parameters<typeof fake.driver.open>[0]) =>
          fake.driver.open(options).pipe(
            Effect.map((session) => ({
              ...session,
              sendTurn: (input: TurnInput) =>
                session.sendTurn(input).pipe(
                  Effect.tap(() => Deferred.succeed(submitted, input.turnId)),
                  Effect.andThen(release.await),
                  Effect.andThen(
                    new HarnessError({
                      harness: kind,
                      message: "send failed",
                      notSubmitted: scenario === "rejected",
                    })
                  )
                ),
            }))
          ),
      },
    };

    const options = {
      filename: join(tempDir(), "state.sqlite"),
      fakes: makeFakes(),
      drivers: [driver],
    };

    const id = await Effect.runPromise(
      Effect.gen(function* () {
        yield* start(kind);
        const turnId = yield* Deferred.await(submitted);
        const harness = fake.latest(sessionId)!;
        const store = yield* EventStore;

        const has = (stage: "started" | "delivered") =>
          store.hasCommandReceipt(deliveryReceipt(stage, turnId), "any");

        if (scenario === "reported") {
          const other = HarnessEvent.TurnStarted({
            turnId: TurnId.make("native"),
            prompt: null,
            trigger: TurnTrigger.cases.BackgroundTasksReported.make({ tasks: [] }),
          });

          harness.emit(
            other,
            other,
            HarnessEvent.CursorAssigned({ cursor: "foreign-start-handled" })
          );
          yield* waitFor(
            (m) => m.sessions.get(sessionId)?.session.harnessCursor === "foreign-start-handled"
          );
          expect(yield* has("started")).toBe(false);
        }

        if (scenario !== "rejected") {
          harness.emit(
            HarnessEvent.TurnStarted({ turnId, prompt: "Check the build" }),
            HarnessEvent.CursorAssigned({ cursor: "matching-start-handled" })
          );
          yield* waitFor(
            (m) => m.sessions.get(sessionId)?.session.harnessCursor === "matching-start-handled"
          );
          expect(yield* has("started")).toBe(scenario === "reported");
          expect(yield* has("delivered")).toBe(false);
        }

        yield* release.open;
        yield* waitFor(
          (m) =>
            m.sessions
              .get(sessionId)
              ?.turns.some((turn) => turn.id === turnId && turn.status === "failed") === true
        );

        return turnId;
      }).pipe(
        Effect.timeout("20 seconds"),
        Effect.ensuring(release.open),
        Effect.provide(engineLayer(options))
      )
    );

    await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* EventStore;
        expect(yield* store.hasCommandReceipt(deliveryReceipt("started", id), "any")).toBe(
          scenario === "reported"
        );
        expect(yield* store.hasCommandReceipt(deliveryReceipt("delivered", id), "any")).toBe(false);
      }).pipe(Effect.provide(engineLayer(options)))
    );
  },
  60_000
);
