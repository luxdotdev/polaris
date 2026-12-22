/** Steering a working Turn with attachments (ENG-662). */
import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  Attachment,
  AttachmentId,
  Command,
  DomainEvent,
  SessionId,
  SessionPlacement,
  TurnItem,
} from "@polaris/protocol";
import { Deferred, Effect, Predicate } from "effect";
import { HarnessError, HarnessEvent } from "../harness/HarnessDriver.ts";
import { EventStore } from "../store/EventStore.ts";
import { Engine } from "./Engine.ts";
import {
  cid,
  engineLayer,
  fakeRepo,
  type FakeDriver,
  makeFakeDriver,
  makeFakes,
  tempDir,
  waitFor,
  waitUntil,
} from "./testing.ts";

const dispatch = (command: Command) =>
  Effect.flatMap(Engine, (engine) =>
    engine.dispatch({ commandId: cid(), command, deviceLabel: "test" })
  );

const screenshot = new Attachment({
  id: AttachmentId.make("att-shot"),
  name: "shot.png",
  mimeType: "image/png",
  size: 10,
  hostPath: "/staging/s/shot.png",
  width: 4,
  height: 3,
});

/** A session whose first Turn is still working, and a staged screenshot. */
const run = <A, E>(
  driver: FakeDriver,
  program: (sessionId: SessionId) => Effect.Effect<A, E, Engine | EventStore>
) => {
  const fakes = makeFakes();
  fakes.attachments.set(screenshot.id, screenshot);
  const sessionId = SessionId.make(`s-steer-${driver.driver.kind}`);

  const layer = engineLayer({
    filename: join(tempDir(), "state.sqlite"),
    fakes,
    drivers: [driver],
  });

  return Effect.runPromise(
    Effect.gen(function* () {
      yield* dispatch(Command.cases.RegisterWorkspace.make({ path: fakeRepo(), name: null }));
      const model = yield* waitFor((m) => m.workspaces.size > 0);
      const workspace = [...model.workspaces.values()][0]!;

      yield* dispatch(
        Command.cases.StartSession.make({
          sessionId,
          workspaceId: workspace.id,
          harness: driver.driver.kind,
          placement: SessionPlacement.cases.InPlace.make({}),
          permissionMode: "supervised",
          model: null,
          effort: null,
          prompt: "go",
          attachments: [],
        })
      );
      yield* waitUntil(() => driver.latest(sessionId)?.turns.length === 1);

      return yield* program(sessionId);
    }).pipe(Effect.provide(layer))
  );
};

const refusal = (sessionId: SessionId, attachments: ReadonlyArray<AttachmentId>) =>
  Effect.flip(
    dispatch(
      Command.cases.Steer.make({ sessionId, text: "like this", attachments: [...attachments] })
    )
  ).pipe(
    Effect.map((rejected) =>
      Predicate.isTagged(rejected, "CommandRejected") ? rejected.reason : rejected._tag
    )
  );

test("a steer's attachments reach the Harness with the text, resolved from staging", async () => {
  const driver = makeFakeDriver("claude", { steer: true });

  await run(driver, (sessionId) =>
    Effect.gen(function* () {
      yield* dispatch(
        Command.cases.Steer.make({ sessionId, text: "like this", attachments: [screenshot.id] })
      );
      const harness = driver.latest(sessionId)!;
      yield* waitUntil(() => harness.steers.length === 1);

      expect(harness.steers).toEqual(["like this"]);
      expect(harness.steerAttachments).toEqual([[screenshot]]);
    })
  );
});

test.each<[string, () => FakeDriver, AttachmentId, string]>([
  [
    "attachments, where the Harness can't take them mid-Turn",
    () => makeFakeDriver("codex", { steer: true, steerAttachments: false }),
    screenshot.id,
    "codex can't take attachments in a steer",
  ],
  [
    "an attachment that isn't staged",
    () => makeFakeDriver("claude", { steer: true }),
    AttachmentId.make("att-gone"),
    "unknown attachments: att-gone",
  ],
])("a steer with %s is refused", async (_, driver, attachment, expected) => {
  const fake = driver();

  const reason = await run(fake, (sessionId) =>
    refusal(sessionId, [attachment]).pipe(
      Effect.tap(() => Effect.sync(() => expect(fake.latest(sessionId)?.steers).toEqual([])))
    )
  );

  expect(reason).toBe(expected);
});

const recordedItems = (sessionId: SessionId) =>
  Effect.gen(function* () {
    const store = yield* EventStore;
    const model = yield* store.model;

    return (yield* store.readEvents({ after: 0, upTo: model.sequence, sessionId }))
      .map(({ event }) => event)
      .filter(DomainEvent.guards.TurnItemCompleted);
  });

// ENG-797: a refusal the driver recorded itself (Claude's input preparation) isn't recorded twice.
test.each<readonly [string, boolean]>([
  ["records the steer and why", false],
  ["leaves it to a driver that recorded it", true],
])("a steer the Harness refuses %s", async (_, recorded) => {
  const interrupted = Deferred.makeUnsafe<void>();

  const fake = makeFakeDriver("claude", {
    steer: true,
    refuseSteer: new HarnessError({
      harness: "claude",
      message: "No Turn is in progress to steer",
      recorded,
    }),
  });

  const driver = {
    ...fake,
    driver: {
      ...fake.driver,
      open: (options: Parameters<typeof fake.driver.open>[0]) =>
        Effect.map(fake.driver.open(options), (port) => ({
          ...port,
          steer: (text: string) =>
            Effect.suspend(() => {
              if (recorded) {
                const harness = fake.latest(options.sessionId)!;
                const turnId = harness.turns[0]!.turnId;
                harness.emit(
                  HarnessEvent.ItemCompleted({
                    turnId,
                    item: TurnItem.cases.UserMessage.make({
                      id: "driver-user",
                      text,
                      startedAt: null,
                    }),
                  }),
                  HarnessEvent.ItemCompleted({
                    turnId,
                    item: TurnItem.cases.Error.make({
                      id: "driver-error",
                      message:
                        "This message didn't reach the agent: No Turn is in progress to steer",
                    }),
                  })
                );
              }

              return port.steer(text);
            }),
          interrupt: port.interrupt.pipe(
            Effect.andThen(
              Effect.sync(() => {
                fake
                  .latest(options.sessionId)!
                  .emit(HarnessEvent.TitleSuggested({ title: "After refusal" }));
              })
            ),
            Effect.andThen(Deferred.succeed(interrupted, undefined)),
            Effect.asVoid
          ),
        })),
    },
  };

  const items = await run(driver, (sessionId) =>
    Effect.gen(function* () {
      yield* dispatch(Command.cases.Steer.make({ sessionId, text: "like this", attachments: [] }));
      // The reaction runs after the ack; a later command's reaction queues behind it.
      yield* dispatch(Command.cases.Interrupt.make({ sessionId }));
      yield* Deferred.await(interrupted);
      yield* waitFor((model) => model.sessions.get(sessionId)?.session.title === "After refusal");
      const turnId = driver.latest(sessionId)!.turns[0]!.turnId;
      const events = yield* recordedItems(sessionId);
      expect(events.map((event) => event.turnId)).toEqual([turnId, turnId]);

      return events.map(({ item }) => item);
    })
  );

  expect(items.map((item) => item._tag)).toEqual(["UserMessage", "Error"]);
  expect(items).toMatchObject([
    { text: "like this" },
    {
      message: "This message didn't reach the agent: No Turn is in progress to steer",
    },
  ]);

  if (recorded) expect(items.map(({ id }) => id)).toEqual(["driver-user", "driver-error"]);
});
