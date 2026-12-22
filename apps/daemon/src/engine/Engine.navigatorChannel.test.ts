import { expect, test } from "bun:test";
import {
  Command,
  DomainEvent,
  finalWatchTriggered,
  HostStreamItem,
  SessionStreamItem,
  SetConstellationStateAction,
  TurnItem,
  type TurnId,
} from "@polaris/protocol";
import { Effect, Stream } from "effect";
import { TestClock } from "effect/testing";
import { inputQueueWorld } from "../constellation/composition/inputQueue.testing.ts";
import { finish, wait, world } from "../constellation/delivery/testing.ts";
import { commandId, LEAD, NAV, navigated } from "../constellation/delivery/watch.testing.ts";
import { deliverWatch } from "../constellation/delivery/watchTurn.ts";
import { ConstellationOwner } from "../constellation/runtime.ts";
import { Constellations } from "../constellation/service.ts";
import { HarnessEvent } from "../harness/HarnessDriver.ts";
import { notifier } from "../mcp/sessions/notify.ts";
import { emptyPlan, planItem, planSettled, SETTLE_MS } from "../push/plan.ts";
import { snapshot, synchronized } from "../push/push.testing.ts";
import { EventStore } from "../store/EventStore.ts";
import { C, CID, HOST } from "./constellation.testing.ts";
import { Engine } from "./Engine.ts";
import { type FakeHarnessSession, makeFakeDriver, makeFakes } from "./testing.ts";

const releaseNavigator = Effect.gen(function* () {
  yield* navigated;
  yield* finish(LEAD);
  const graphs = yield* Constellations;

  for (const action of [
    SetConstellationStateAction.cases.Resume.make({}),
    SetConstellationStateAction.cases.Complete.make({}),
  ])
    yield* graphs.command(
      { kind: "user" },
      commandId(),
      C.SetState.make({ constellationId: CID, action })
    );
});

const liveSession = Effect.gen(function* () {
  const engine = yield* Engine;
  const seen: Array<SessionStreamItem> = [];
  yield* engine
    .subscribeSession({ sessionId: NAV, afterSequence: null, turnLimit: null, liveItems: true })
    .pipe(
      Stream.runForEach((item) => Effect.sync(() => void seen.push(item))),
      Effect.forkScoped
    );
  yield* wait(() => Effect.succeed(seen.some(SessionStreamItem.guards.Synchronized)));

  return seen;
});

const reply = Effect.fnUntraced(function* (
  harness: FakeHarnessSession,
  turnId: TurnId,
  item: typeof TurnItem.cases.AssistantMessage.Type,
  seen: ReadonlyArray<SessionStreamItem>
) {
  harness.emit(
    HarnessEvent.ItemDelta({ turnId, itemId: item.id, field: "text", text: item.text }),
    HarnessEvent.ItemUpdated({ turnId, item }),
    HarnessEvent.ItemCompleted({ turnId, item }),
    HarnessEvent.TurnEnded({ turnId, status: "completed", error: null })
  );
  yield* wait(() =>
    Effect.succeed(
      seen.some(
        (i) =>
          SessionStreamItem.guards.Event(i) &&
          DomainEvent.guards.TurnEnded(i.envelope.event) &&
          i.envelope.event.turn.id === turnId
      )
    )
  );
  const store = yield* EventStore;
  const model = yield* store.model;
  const record = model.sessions.get(NAV)!;
  const items = yield* store.readTurnItems({ turnIds: [turnId], upTo: model.sequence });

  return {
    deltas: seen.filter(SessionStreamItem.guards.Delta).filter((i) => i.turnId === turnId),
    progress: seen.filter(SessionStreamItem.guards.ItemProgress).filter((i) => i.turnId === turnId),
    saved: items.get(turnId),
    preview: record.turns.find((turn) => turn.id === turnId)?.replyPreview,
    lastPreview: record.session.lastReplyPreview,
  };
});

const finalNotice = { title: "Build complete", body: "The work is done." };

const watchPushes = Effect.fnUntraced(function* (after: number) {
  const store = yield* EventStore;
  const model = yield* store.model;
  const events = yield* store.readEvents({ after, upTo: model.sequence, sessionId: NAV });
  const context = { hostId: HOST, hostName: "Test Host", now: 0 };
  let state = emptyPlan;
  const sent = [];

  for (const item of [
    snapshot(model.sessions.get(NAV)!.session),
    synchronized(),
    ...events.map((envelope) => HostStreamItem.cases.Event.make({ envelope })),
  ]) {
    const result = planItem(state, item, context);
    state = result.state;
    sent.push(...result.send);
  }

  sent.push(...planSettled(state, { ...context, now: SETTLE_MS }).send);

  return sent.map(({ message }) => message);
});

test("released final Watch folds its reply, but the next ordinary Turn is visible", async () => {
  const { driver, layer } = inputQueueWorld(makeFakes(), makeFakeDriver("codex"));
  await world().run(
    Effect.gen(function* () {
      const store = yield* EventStore;
      yield* releaseNavigator;
      const released = yield* store.model;
      expect(released.constellations.get(CID)?.graph.navigatorSessionId).toBeNull();
      const seen = yield* liveSession;
      yield* deliverWatch(CID, undefined);
      const final = (yield* store.model).sessions.get(NAV)!.turns.at(-1)!;
      expect(finalWatchTriggered(final.trigger)).toBe(true);
      const harness = driver.latest(NAV)!;
      expect(harness.turns.at(-1)?.turnId).toBe(final.id);

      yield* notifier(store).notify(NAV, finalNotice, commandId());

      const watchItem = TurnItem.cases.AssistantMessage.make({
        id: "watch-reply",
        text: "A) Cedar\nB) Birch",
      });

      const watch = yield* reply(harness, final.id, watchItem, seen);
      expect(yield* watchPushes(released.sequence)).toMatchObject([
        { kind: "notify", ...finalNotice },
      ]);

      yield* (yield* Engine).dispatch({
        commandId: commandId(),
        deviceLabel: "test",
        command: Command.cases.SendTurn.make({ sessionId: NAV, prompt: "Hello", attachments: [] }),
      });
      yield* wait(() => Effect.succeed(driver.latest(NAV)?.turns.at(-1)?.prompt === "Hello"));
      const ordinaryHarness = driver.latest(NAV)!;
      const ordinary = ordinaryHarness.turns.at(-1)!;

      const ordinaryReply = "Hello from the ordinary Turn.";

      const visibleItem = TurnItem.cases.AssistantMessage.make({
        id: "ordinary-reply",
        text: `${ordinaryReply}\n`,
      });

      const visible = yield* reply(ordinaryHarness, ordinary.turnId, visibleItem, seen);
      expect(visible.deltas).toMatchObject([{ itemId: visibleItem.id, text: visibleItem.text }]);
      expect(visible.progress).toMatchObject([{ item: visibleItem }]);
      expect(visible.saved).toEqual([visibleItem]);
      expect(visible.preview).toBe(ordinaryReply);
      expect(visible.lastPreview).toBe(ordinaryReply);

      expect(watch).toMatchObject({
        deltas: [],
        progress: [{ item: { ...watchItem, folded: true } }],
        saved: [{ ...watchItem, folded: true }],
        preview: null,
        lastPreview: null,
      });
    }).pipe(
      Effect.provide(layer),
      Effect.provideService(ConstellationOwner, HOST),
      // Prime the clock before the Engine schedules recurring sleeps.
      (run) => Effect.andThen(TestClock.setTime(Date.now()), run)
    )
  );
});
