/** A Harness slow to open or submit holds back only its own Session's deliveries (ENG-1322). */
import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  CommandId,
  MessageTarget,
  type SessionId,
  SetConstellationStateAction,
  type Turn,
} from "@polaris/protocol";
import { Deferred, Effect } from "effect";
import { TestClock } from "effect/testing";
import { C, CID } from "../../engine/constellation.testing.ts";
import { recoverSession } from "../../engine/recovery.constellation.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { LEAD, NAV } from "../navigator/navigator.testing.ts";
import { Constellations } from "../service.ts";
import { ConstellationDelivery } from "./index.ts";
import { finish, wait, world } from "./testing.ts";
import { kickoff, lead, message, now, user, watches } from "./watchReview.testing.ts";

const { Lead, Navigator } = MessageTarget.cases;

const tellLead = (text: string) =>
  Effect.flatMap(Constellations, (graphs) =>
    graphs.command(
      user,
      CommandId.make(text),
      C.Message.make({ constellationId: CID, target: Lead.make({}), text })
    )
  );

const setState = (action: SetConstellationStateAction) =>
  Effect.flatMap(Constellations, (graphs) =>
    graphs.command(
      user,
      CommandId.make(action._tag),
      C.SetState.make({ constellationId: CID, action })
    )
  );

/** `slow`'s Harness opens only once `opened` is resolved. */
const slowWorld = (file: string, slow: SessionId) => {
  const opened = Deferred.makeUnsafe<void>();
  const onRun = (turn: Turn) => (turn.sessionId === slow ? Deferred.await(opened) : Effect.void);

  return { ...world(file, { canSteer: false, onRun }), opened };
};

const turnsOf = (w: ReturnType<typeof slowWorld>, id: SessionId) =>
  w.turns.filter(({ sessionId }) => sessionId === id);

test("a Watch Turn stuck launching does not hold a message to the Lead, and hears the next signal once", async () => {
  const w = slowWorld(":memory:", NAV);

  await w.run(
    Effect.gen(function* () {
      yield* kickoff;
      yield* finish(LEAD, "completed", yield* now);
      const delivery = yield* ConstellationDelivery;
      yield* delivery.start();
      yield* message(lead, Navigator.make({}), "First signal.");
      yield* wait(() => Effect.map(delivery.pendingTimers, (timers) => timers > 0));
      yield* TestClock.adjust(2000);
      yield* wait(() => Effect.succeed(watches(w).length === 1));

      yield* tellLead("Use the staging bucket.");
      yield* wait(() =>
        Effect.succeed(
          turnsOf(w, LEAD).some(({ prompt }) => prompt.includes("Use the staging bucket."))
        )
      );

      yield* message(lead, Navigator.make({}), "Second signal.");
      yield* Deferred.succeed(w.opened, undefined);
      yield* finish(NAV, "completed", yield* now);
      yield* delivery.flush();
      yield* TestClock.adjust(2000);
      yield* delivery.flush();
      expect(watches(w)).toHaveLength(2);
      expect(watches(w)[1]!.prompt).toContain("Second signal.");
      expect(watches(w)[1]!.prompt).not.toContain("First signal.");
    })
  );
});

test("a Watch Turn stuck resuming after a restart does not hold a message to the Lead", async () => {
  const dir = newTempDir("slow-harness-");
  const file = join(dir, "state.sqlite");

  try {
    await world(file, { canSteer: false }).run(
      Effect.gen(function* () {
        yield* kickoff;
        const delivery = yield* ConstellationDelivery;
        yield* delivery.start();
        yield* tellLead("Use the staging bucket.");
        yield* setState(SetConstellationStateAction.cases.Resume.make({}));
        yield* setState(SetConstellationStateAction.cases.Complete.make({}));
        yield* delivery.flush();
      })
    );

    const w = slowWorld(file, NAV);
    await w.run(
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.now());
        const store = yield* EventStore;
        yield* recoverSession({ store }, NAV, "restart", yield* now);
        yield* finish(LEAD, "completed", yield* now);
        yield* (yield* ConstellationDelivery).start();
        yield* wait(() => Effect.succeed(turnsOf(w, LEAD).length === 1));
        expect(watches(w)).toHaveLength(1);
        yield* Deferred.succeed(w.opened, undefined);
        yield* (yield* ConstellationDelivery).flush();
        expect(w.turns).toHaveLength(2);
      })
    );
  } finally {
    removeTempDir(dir);
  }
});
