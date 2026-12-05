/** What the Stop tests share: an Engine on one fake driver, a working session, and Stop itself. */
import { join } from "node:path";
import { type Capability, Command, Sequence, SessionId, SessionPlacement } from "@polaris/protocol";
import { Duration, Effect, type Layer, Predicate, Stream } from "effect";
import { HarnessEvent } from "../harness/HarnessDriver.ts";
import { EventStore } from "../store/EventStore.ts";
import { Engine } from "./Engine.ts";
import {
  cid,
  engineLayer,
  type FakeDriver,
  type FakeHarnessSession,
  fakeRepo,
  type Fakes,
  tempDir,
  waitFor,
} from "./testing.ts";

type Env = Engine | EventStore;

export const S = SessionId.make("s-stop");

export const GRACE = Duration.millis(60);

export const run = <A, E>(layer: Layer.Layer<Env>, program: Effect.Effect<A, E, Env>) =>
  Effect.runPromise(program.pipe(Effect.provide(layer)));

export const dispatch = (command: Command) =>
  Effect.flatMap(Engine, (engine) =>
    engine.dispatch({ commandId: cid(), command, deviceLabel: "MacBook" })
  );

/** An Engine on `driver` that waits `interruptGrace` for a Stop's Harness. */
export const layerOn = (fakes: Fakes, driver: FakeDriver, interruptGrace: Duration.Input) =>
  engineLayer({
    filename: join(tempDir(), "state.sqlite"),
    fakes,
    drivers: [driver],
    interruptGrace,
  });

/** A session whose first Turn the fake Harness is working on. */
export const working = (driver: FakeDriver, sessionId = S) =>
  Effect.gen(function* () {
    const store = yield* EventStore;

    if ((yield* store.model).workspaces.size === 0)
      yield* dispatch(Command.cases.RegisterWorkspace.make({ path: fakeRepo(), name: null }));
    const model = yield* waitFor((m) => m.workspaces.size === 1);

    yield* dispatch(
      Command.cases.StartSession.make({
        sessionId,
        workspaceId: [...model.workspaces.keys()][0]!,
        harness: driver.driver.kind,
        placement: SessionPlacement.cases.InPlace.make({}),
        permissionMode: "supervised",
        model: null,
        effort: null,
        prompt: "run the whole suite",
        attachments: [],
      })
    );
    yield* waitFor((m) => m.sessions.get(sessionId)?.session.state === "working");

    return driver.latest(sessionId)!;
  });

export const OTHER = SessionId.make("s-beside");

export const force = dispatch(Command.cases.Interrupt.make({ sessionId: S, force: true }));

export const send = (sessionId: SessionId, prompt: string) =>
  dispatch(Command.cases.SendTurn.make({ sessionId, prompt, attachments: [] }));

export const interrupt = dispatch(Command.cases.Interrupt.make({ sessionId: S }));

export const session = Effect.map(
  Effect.flatMap(EventStore, (store) => store.model),
  (model) => model.sessions.get(S)!
);

/** Ends the Turn in flight Interrupted, as a Harness that honours an interrupt does. */
export const confirms = (harness: FakeHarnessSession) => [
  HarnessEvent.TurnEnded({
    turnId: harness.turns.at(-1)!.turnId,
    status: "interrupted",
    error: null,
  }),
];

/** The event tags a Client announcing `capabilities` is sent for the session. */
export const tagsFor = (capabilities: ReadonlyArray<Capability>) =>
  Effect.flatMap(Engine, (engine) =>
    engine
      .subscribeSession({
        sessionId: S,
        afterSequence: Sequence.make(1),
        turnLimit: null,
        capabilities,
      })
      .pipe(
        Stream.takeUntil((item) => Predicate.isTagged(item, "Synchronized")),
        Stream.runCollect,
        Effect.map((items) =>
          items.flatMap((item) =>
            Predicate.isTagged(item, "Event") ? [item.envelope.event._tag] : []
          )
        )
      )
  );
