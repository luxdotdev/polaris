import {
  CommandId,
  ConstellationSettings,
  DomainEvent,
  SessionId,
  type TurnId,
  TurnItem,
  Workspace,
} from "@polaris/protocol";
import { Clock, Duration, Effect, Fiber, Queue } from "effect";
import { TestClock } from "effect/testing";
import { AT, C, CID, WS } from "../../engine/constellation.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { navigatorLeadId } from "../navigator/index.ts";
import { Constellations } from "../service.ts";
import { awaitDelivery, finish, finishObserved, send, session, WORKER, world } from "./testing.ts";
import { NAVIGATOR_DIGEST_CEILING_MS } from "./watch.ts";

/** Capture the routine Watch timer fiber only after its clock sleep is registered. */
export const watchCeilingWorld = (file = ":memory:", canSteer = true) => {
  const timers = Effect.runSync(
    Queue.unbounded<{ at: number; timer: Fiber.Fiber<unknown, unknown> }>()
  );

  const w = world(file, {
    canSteer,
    wrapClock: (clock) => ({
      ...clock,
      sleep: (duration) =>
        Effect.withFiber((timer) =>
          Effect.gen(function* () {
            const delay = Duration.toMillis(duration);

            if (delay < 60_000 || delay > NAVIGATOR_DIGEST_CEILING_MS)
              return yield* clock.sleep(duration);

            const at = clock.currentTimeMillisUnsafe() + delay;

            const sleeper = yield* clock
              .sleep(duration)
              .pipe(Effect.forkChild({ startImmediately: true }));

            yield* Queue.offer(timers, { at, timer });
            yield* Fiber.join(sleeper);
          })
        ),
    }),
  });

  return { ...w, scheduled: Queue.take(timers) };
};

export const NAV = SessionId.make("navigator");

export const LEAD = navigatorLeadId(CID);

export const commandId = () => CommandId.make(crypto.randomUUID());

/** The Clock's time, as the graph's commands read it. */
export const clock = Effect.map(Clock.currentTimeMillis, (ms) => new Date(ms).toISOString());

/** A Constellation the Navigator started: its Lead is working on the brief. */
export const navigated = Effect.gen(function* () {
  // Session commits read the wall clock; start the Clock the graph reads beside it.
  yield* TestClock.setTime(Date.now());
  const store = yield* EventStore;
  yield* store.commit({
    commandId: null,
    decide: () =>
      Effect.succeed([
        DomainEvent.cases.WorkspaceRegistered.make({
          workspace: new Workspace({
            id: WS,
            path: "/tmp",
            name: "test",
            isGitRepo: true,
            worktreeRoot: "/tmp/trees",
            hidden: false,
            registeredAt: AT,
          }),
        }),
        ...[NAV, WORKER].map((id) =>
          DomainEvent.cases.SessionCreated.make({ session: session(id) })
        ),
      ]),
  });
  yield* (yield* Constellations).command(
    { kind: "session", sessionId: NAV },
    commandId(),
    C.Plan.make({
      constellationId: CID,
      start: {
        workspaceId: WS,
        name: "Build",
        leadSessionId: NAV,
        settings: new ConstellationSettings({ navigator: true }),
      },
      operations: [],
    })
  );
});

export const user = { kind: "user" as const };

export const leadSays = Effect.fnUntraced(function* (text: string) {
  const store = yield* EventStore;
  const turn = (yield* store.model).sessions.get(LEAD)!.turns.find((t) => t.status === "working")!;
  yield* store.commit({
    commandId: null,
    decide: () =>
      Effect.succeed([
        DomainEvent.cases.TurnItemCompleted.make({
          sessionId: LEAD,
          turnId: turn.id,
          subagentId: null,
          item: TurnItem.cases.AssistantMessage.make({ id: crypto.randomUUID(), text }),
        }),
      ]),
  });

  return turn.id;
});

/** The Lead's working Turn says `text` and ends. */
export const leadEnds = Effect.fnUntraced(function* (text: string) {
  const id = yield* leadSays(text);
  yield* finish(LEAD, "completed", yield* clock);

  return id;
});

export const leadTurn = Effect.fnUntraced(function* (text: string) {
  yield* send(LEAD, "Continue");

  return yield* leadEnds(text);
});

export const leadEndsObserved = Effect.fnUntraced(function* (text: string) {
  const id = yield* leadSays(text);
  yield* finishObserved(LEAD, "completed", yield* clock);

  return id;
});

export const watchReceipts = Effect.gen(function* () {
  const store = yield* EventStore;

  const entries = yield* store.readConstellationEvents({
    constellationId: CID,
    after: 0,
    upTo: (yield* store.model).sequence,
  });

  return entries.flatMap(({ event, sequence }) =>
    DomainEvent.guards.NavigatorWatched(event) ? [{ event, sequence }] : []
  );
});

export const observeWatch = Effect.fnUntraced(function* (id: TurnId) {
  const receipt = (yield* watchReceipts).find(({ event }) => !event.steered && event.turnId === id);

  if (receipt === undefined) throw new Error(`No committed NavigatorWatched for ${id}`);
  yield* awaitDelivery(receipt.sequence);
});

export const record = Effect.gen(function* () {
  return (yield* (yield* EventStore).model).constellations.get(CID)!;
});
