import { expect, test } from "bun:test";
import { join } from "node:path";
import { Command, SessionId, SessionPlacement, TurnItem } from "@polaris/protocol";
import { Effect, Predicate } from "effect";
import { HarnessEvent } from "../harness/HarnessDriver.ts";
import { EventStore } from "../store/EventStore.ts";
import { Engine } from "./Engine.ts";
import {
  cid,
  engineLayer,
  fakeRepo,
  makeFakeDriver,
  makeFakes,
  tempDir,
  waitFor,
} from "./testing.ts";

const dispatch = (command: Command) =>
  Effect.flatMap(Engine, (engine) =>
    engine.dispatch({ commandId: cid(), command, deviceLabel: "MacBook" })
  );

/** A failed Turn's Error items, as the log has them. */
const failTurn = (harnessItem: boolean) => {
  const driver = makeFakeDriver("codex");
  const sessionId = SessionId.make(`s-failed-${harnessItem}`);

  return Effect.gen(function* () {
    const repo = fakeRepo();
    yield* dispatch(Command.cases.RegisterWorkspace.make({ path: repo, name: null }));
    const model = yield* waitFor((m) => [...m.workspaces.values()].some((w) => w.path === repo));
    const workspace = [...model.workspaces.values()].find((w) => w.path === repo)!;
    yield* dispatch(
      Command.cases.StartSession.make({
        sessionId,
        workspaceId: workspace.id,
        harness: "codex",
        placement: SessionPlacement.cases.InPlace.make({}),
        permissionMode: "supervised",
        model: null,
        effort: null,
        prompt: "Fix the build",
        attachments: [],
      })
    );
    yield* waitFor((m) => m.sessions.get(sessionId)?.session.state === "working");
    const harness = driver.latest(sessionId)!;
    const turnId = harness.turns[0]!.turnId;

    if (harnessItem)
      harness.emit(
        HarnessEvent.ItemCompleted({
          turnId,
          item: TurnItem.cases.Error.make({ id: "e1", message: "stream disconnected" }),
        })
      );
    harness.emit(HarnessEvent.TurnEnded({ turnId, status: "failed", error: null }));
    yield* waitFor((m) => m.sessions.get(sessionId)?.session.state === "failed");
    const store = yield* EventStore;

    const events = yield* store.readEvents({
      after: 0,
      upTo: (yield* store.model).sequence,
      sessionId,
    });

    return events.flatMap(({ event }) =>
      Predicate.isTagged(event, "TurnItemCompleted") && Predicate.isTagged(event.item, "Error")
        ? [event.item.message]
        : []
    );
  }).pipe(
    Effect.provide(
      engineLayer({
        filename: join(tempDir(), "state.sqlite"),
        fakes: makeFakes(),
        drivers: [driver],
      })
    )
  );
};

test.each([
  { harnessItem: false, expected: ["The Turn failed"] },
  { harnessItem: true, expected: ["stream disconnected"] },
])(
  "a Turn failed with no reason gets one Error item (Harness item: $harnessItem)",
  async ({ harnessItem, expected }) => {
    expect(await Effect.runPromise(failTurn(harnessItem))).toEqual([...expected]);
  }
);
