import { expect, test } from "bun:test";
import { Command, DomainEvent } from "@polaris/protocol";
import { Effect, Latch } from "effect";
import { deliveryReceipt } from "../engine/scheduleDelivery.ts";
import { EventStore } from "../store/EventStore.ts";
import { requestReceipt } from "./firing.ts";
import {
  AGENT,
  crashAfter,
  DUE,
  fixture,
  history,
  model,
  ownSchedule,
  sent,
  setTime,
  START,
  withOpen,
} from "./handoff.testing.ts";
import {
  cancel,
  create,
  cron,
  daemon,
  dispatch,
  endTurn,
  firedAt,
  handedOffAt,
  nextTurn,
  registerWorkspace,
  run,
  runNow,
  scheduleInput,
  settledFiring,
  startedBy,
} from "./live.testing.ts";
import { command } from "./testing.ts";

test("cancelling names the admitted firing; a later delivery cannot restore it or stop its session", async () => {
  const f = fixture();
  const release = Latch.makeUnsafe(false);

  const driver = withOpen(f, (options) =>
    f.driver.driver.open(options).pipe(
      Effect.map((session) => ({
        ...session,
        sendTurn: (input) => session.sendTurn(input).pipe(Effect.andThen(release.await)),
      }))
    )
  );

  const { id, pending } = await run(
    daemon(driver),
    Effect.gen(function* () {
      yield* setTime(f, START);
      const input = scheduleInput(yield* registerWorkspace, { rule: cron("0 * * * *") });
      const { id } = yield* create(input);
      yield* setTime(f, DUE);
      const pending = (yield* handedOffAt(id, DUE)).pending[0]!;
      yield* f.driver.submitted(pending.sessionId, pending.turnId);
      yield* cancel(id, command());
      yield* release.open;
      yield* endTurn(f.driver, pending.sessionId);
      // Sending another Turn still works in the session, after its Schedule has gone.
      yield* dispatch(
        Command.cases.SendTurn.make({
          sessionId: pending.sessionId,
          prompt: "Follow up",
          attachments: [],
        })
      );
      const followUp = (yield* model).sessions.get(pending.sessionId)!.turns.at(-1)!;
      expect((yield* f.driver.submitted(pending.sessionId, followUp.id)).prompt).toBe("Follow up");
      const store = yield* EventStore;
      expect(
        yield* store.hasCommandReceipt(deliveryReceipt("delivered", pending.turnId), "success")
      ).toBe(true);
      expect((yield* store.model).schedules?.schedules.has(id)).toBe(false);
      expect(yield* history).toEqual([]);

      return { id, pending };
    }).pipe(Effect.ensuring(release.open))
  );

  await run(
    daemon(f),
    Effect.gen(function* () {
      const store = yield* EventStore;
      const current = yield* store.model;

      const cancelled = yield* store.readEvents({
        after: 0,
        upTo: current.sequence,
        sessionId: null,
        eventTypes: ["ScheduleCancelled"],
      });

      expect(cancelled.map(({ event }) => event)).toMatchObject([
        { scheduleId: id, clearedFiringIds: [pending.firingId] },
      ]);
      expect(current.schedules?.schedules.has(id)).toBe(false);
      expect(yield* history).toEqual([]);
      expect((yield* startedBy(id)).map((s) => s.session.id)).toEqual([pending.sessionId]);
    })
  );
});

const hasHandoff = (events: readonly DomainEvent[], firingId: string) =>
  events.some((e) => DomainEvent.guards.ScheduleHandedOff(e) && e.handoff.firingId === firingId);

test("two run-now requests in one millisecond settle their own Turns, including one after a restart", async () => {
  const f = fixture();
  const first = command();
  const second = command();

  const { id, a, b } = await run(
    daemon(f),
    Effect.gen(function* () {
      yield* setTime(f, START);
      const { scheduleId: id } = yield* ownSchedule();
      yield* runNow(id, first);
      const both = yield* runNow(id, second);
      const [a, b] = both.pending;

      if (a?.firingId === undefined || b?.firingId === undefined) {
        throw new Error("both admitted firings must have ids");
      }

      expect(both.pending.map((p) => p.scheduledFor)).toEqual([START, START]);
      expect(a.firingId).not.toBe(b.firingId);
      expect(a.turnId).not.toBe(b.turnId);
      yield* nextTurn(f.driver, AGENT, a.turnId);
      yield* settledFiring(id, a.firingId);
      expect((yield* model).schedules?.schedules.get(id)?.pending).toEqual([b]);

      return { id, a, b: { ...b, firingId: b.firingId } };
    })
  );

  await run(
    daemon(f),
    Effect.gen(function* () {
      yield* settledFiring(id, b.firingId);
      expect((yield* model).schedules?.schedules.get(id)?.pending).toEqual([]);
      expect((yield* history).map((e) => [e.firingId, e._tag])).toEqual([
        [a.firingId, "ScheduleFired"],
        [b.firingId, "ScheduleFailed"],
      ]);
      expect(sent(f, "Check the nightly build")).toBe(1);
    })
  );
});

test("replaying the request after its admission commit cannot manufacture Fired or enqueue another Turn", async () => {
  const f = fixture();
  const request = command();
  const receipt = requestReceipt(request);
  const crash = crashAfter(f, (events) => hasHandoff(events, receipt));

  const id = await run(
    daemon({ ...f, wrapStore: crash.wrapStore }),
    Effect.gen(function* () {
      yield* setTime(f, START);
      const { scheduleId: id } = yield* ownSchedule();
      yield* runNow(id, request);
      yield* crash.copied;

      return id;
    })
  );

  const back = crash.restart();
  await run(
    daemon(back),
    Effect.gen(function* () {
      yield* settledFiring(id, receipt);
      const failed = (yield* model).schedules!.schedules.get(id)!;
      expect(yield* (yield* EventStore).hasCommandReceipt(requestReceipt(request), "success")).toBe(
        true
      );
      expect(failed.lastFiring?.outcome._tag).toBe("Failed");
      const replay = yield* runNow(id, request);
      expect(replay.lastFiring).toEqual(failed.lastFiring);
      expect((yield* history).map((e) => e._tag)).toEqual(["ScheduleFailed"]);
      expect(back.driver.sessions).toEqual([]);
    })
  );
});

test("an expired manual admission clears on boot and does not move or block the automatic occurrence", async () => {
  const f = fixture();
  const request = command();
  const receipt = requestReceipt(request);
  const crash = crashAfter(f, (events) => hasHandoff(events, receipt));

  const input = await run(
    daemon({ ...withOpen(f, () => Effect.never), wrapStore: crash.wrapStore }),
    Effect.scoped(
      Effect.gen(function* () {
        yield* setTime(f, START);

        const input = scheduleInput(yield* registerWorkspace, {
          rule: cron("0 * * * *"),
          graceSeconds: 60,
        });

        yield* create(input);
        yield* Effect.forkScoped(runNow(input.scheduleId, request));
        yield* crash.copied;

        return input;
      })
    )
  );

  const back = crash.restart();
  await Effect.runPromise(setTime(back, "2026-12-10T15:10:00Z"));
  await run(
    daemon(back),
    Effect.gen(function* () {
      yield* settledFiring(input.scheduleId, receipt);
      const manual = (yield* model).schedules!.schedules.get(input.scheduleId)!;
      expect(manual).toMatchObject({
        lastFiring: { manual: true, outcome: { reason: "interrupted" } },
        pending: [],
        nextFiringAt: DUE,
      });
      expect(sent(back, input.message)).toBe(0);
      yield* setTime(back, DUE);
      const automatic = yield* firedAt(input.scheduleId, DUE);
      expect(automatic.lastFiring?.outcome._tag).toBe("Fired");
      expect(automatic.lastFiring?.manual).toBe(false);
      expect(yield* startedBy(input.scheduleId)).toHaveLength(2);
      expect(sent(back, input.message)).toBe(1);
    })
  );
});
