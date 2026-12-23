import { expect, test } from "bun:test";
import { Command, DomainEvent, SchedulePlacement, ScheduleTarget } from "@polaris/protocol";
import { Effect, Predicate } from "effect";
import { HarnessError, HarnessEvent } from "../harness/HarnessDriver.ts";
import { userActor } from "../transport/actor.ts";
import {
  create,
  cron,
  daemon,
  dispatch,
  firedAt,
  handedOffAt,
  registerWorkspace,
  run,
  scheduleInput,
  startedBy,
} from "./live.testing.ts";
import {
  AGENT,
  crashAfter,
  DUE,
  fixture,
  history,
  model,
  NEXT,
  ownSchedule,
  sent,
  setTime,
  START,
  withOpen,
} from "./handoff.testing.ts";
import { Schedules } from "./service.ts";
import { command } from "./testing.ts";
import { makeFakeDriver } from "../engine/testing.ts";
import { observeSends } from "./driver.testing.ts";
import { waitForEvent } from "./events.testing.ts";

test("resuming a queue paused before restart drops its interrupted Schedule firing", async () => {
  const f = {
    ...fixture(),
    driver: observeSends(
      makeFakeDriver("claude", {
        onInterrupt: (session) => [
          HarnessEvent.TurnEnded({
            turnId: session.turns.at(-1)!.turnId,
            status: "interrupted",
            error: null,
          }),
        ],
      })
    ),
  };

  const { id, turnId } = await run(
    daemon(f),
    Effect.gen(function* () {
      yield* setTime(f, START);
      const { scheduleId: id } = yield* ownSchedule();
      yield* setTime(f, DUE);
      const turnId = (yield* handedOffAt(id, DUE)).pending[0]!.turnId;
      const original = (yield* model).sessions.get(AGENT)!.turns.at(-1)!;
      yield* f.driver.submitted(AGENT, original.id);
      yield* dispatch(Command.cases.Interrupt.make({ sessionId: AGENT }));
      yield* waitForEvent(
        DomainEvent.guards.TurnEnded,
        (e) => e.turn.id === original.id && e.turn.status === "interrupted",
        { sessionId: AGENT, types: ["TurnEnded"] }
      );

      return { id, turnId };
    })
  );

  await run(
    daemon(f),
    Effect.gen(function* () {
      const settled = yield* firedAt(id, DUE);
      expect(settled).toMatchObject({
        pending: [],
        consecutiveFailures: 0,
        lastFiring: { outcome: { reason: "interrupted" } },
      });
      expect((yield* model).sessions.get(AGENT)?.queue?.map((q) => q.id)).toEqual([turnId]);
      yield* dispatch(Command.cases.ResumeQueue.make({ sessionId: AGENT }));
      const resumed = (yield* model).sessions.get(AGENT)!;
      expect(resumed.queue ?? []).toEqual([]);
      expect(resumed.turns.map((t) => t.id)).not.toContain(turnId);
      expect(sent(f, "Check the nightly build")).toBe(0);
      expect(yield* history).toHaveLength(1);
    })
  );
});

for (const change of ["cancel Turn", "edit message"] as const) {
  test(`a restart after ${change} settles the admitted Turn without sending either message`, async () => {
    const f = fixture();

    const crash = crashAfter(f, (events) =>
      events.some(
        change === "cancel Turn"
          ? DomainEvent.guards.QueuedTurnCancelled
          : DomainEvent.guards.ScheduleChanged
      )
    );

    const edited = "A different instruction";

    const input = await run(
      daemon({ ...f, wrapStore: crash.wrapStore }),
      Effect.gen(function* () {
        yield* setTime(f, START);
        const input = yield* ownSchedule();
        yield* setTime(f, DUE);
        const queued = yield* handedOffAt(input.scheduleId, DUE);

        if (change === "cancel Turn") {
          yield* dispatch(
            Command.cases.CancelQueuedTurn.make({
              sessionId: AGENT,
              turnId: queued.pending[0]!.turnId,
            })
          );
        } else {
          yield* (yield* Schedules).change(
            input.scheduleId,
            { message: edited },
            userActor,
            command()
          );
        }

        yield* crash.copied;

        return input;
      })
    );

    const back = crash.restart();
    await run(
      daemon(back),
      Effect.gen(function* () {
        const after = yield* firedAt(input.scheduleId, DUE);
        expect(after.lastFiring?.outcome).toMatchObject({ reason: "start" });
        expect(after.consecutiveFailures).toBe(1);
        expect(after.pending).toEqual([]);
        expect(sent(back, input.message)).toBe(0);
        expect(sent(back, edited)).toBe(0);
        expect(yield* history).toHaveLength(1);
      })
    );
  });
}

test("an admission right before Worktree creation never opens the Harness in its missing cwd on restart", async () => {
  const f = fixture();
  const crash = crashAfter(f, (events) => events.some(DomainEvent.guards.ScheduleHandedOff));

  const input = await run(
    daemon({ ...f, wrapStore: crash.wrapStore }),
    Effect.gen(function* () {
      yield* setTime(f, START);

      const input = scheduleInput(yield* registerWorkspace, {
        rule: cron("0 * * * *"),
        target: ScheduleTarget.cases.NewSession.make({
          start: {
            harness: "claude",
            model: null,
            effort: null,
            permissionMode: "supervised",
            placement: SchedulePlacement.cases.NewWorktree.make({ baseRef: "main" }),
          },
        }),
      });

      yield* create(input);
      yield* setTime(f, DUE);
      yield* crash.copied;

      return input;
    })
  );

  const back = crash.restart();
  await run(
    daemon(back),
    Effect.gen(function* () {
      const after = yield* firedAt(input.scheduleId, DUE);
      expect(after.pending).toEqual([]);
      expect(after.lastFiring?.outcome).toMatchObject({ reason: "interrupted" });
      expect(yield* startedBy(input.scheduleId)).toHaveLength(1);
      expect(back.driver.sessions).toEqual([]);
      expect(back.fakes.worktreeCalls).toEqual([]);
    })
  );
});

for (const action of ["edit", "resume"] as const) {
  test(`the floor after a pending 16:00 firing rejects a 16:02 ${action} with a 16:30 end`, async () => {
    const f = fixture();

    const id = await run(
      daemon(withOpen(f, () => Effect.never)),
      Effect.gen(function* () {
        yield* setTime(f, START);
        const input = scheduleInput(yield* registerWorkspace, { rule: cron("0 * * * *") });
        const id = (yield* create(input)).id;
        yield* setTime(f, DUE);
        yield* handedOffAt(id, DUE);
        yield* setTime(f, "2026-12-10T16:01:00Z");
        const schedules = yield* Schedules;
        const edit = { rule: cron("2 16 * * *"), endsAt: "2026-12-10T16:30:00.000Z" };

        if (action === "resume") {
          yield* schedules.pause(id, userActor, command());
          yield* schedules.change(id, edit, userActor, command());
        }

        const refused =
          action === "edit"
            ? yield* Effect.flip(schedules.change(id, edit, userActor, command()))
            : yield* Effect.flip(schedules.resume(id, userActor, command()));

        expect(Predicate.isTagged(refused, "ScheduleTimeInvalid") && refused.field).toBe("end");

        return id;
      })
    );

    await run(
      daemon(f),
      Effect.gen(function* () {
        const after = yield* firedAt(id, DUE);
        expect(after).toMatchObject(
          action === "edit"
            ? { state: "active", nextFiringAt: NEXT, pending: [] }
            : { state: "paused", nextFiringAt: null, pending: [] }
        );
      })
    );
  });
}

test("a Harness that fails to open three times in a row pauses the Schedule", async () => {
  const f = fixture();
  await run(
    daemon(withOpen(f, () => new HarnessError({ harness: "claude", message: "not signed in" }))),
    Effect.gen(function* () {
      yield* setTime(f, START);

      const id = (yield* create(
        scheduleInput(yield* registerWorkspace, { rule: cron("0 * * * *") })
      )).id;

      for (const hour of ["16", "17", "18"]) {
        const time = `2026-12-10T${hour}:00:00.000Z`;
        yield* setTime(f, time);
        expect((yield* firedAt(id, time)).lastFiring?.outcome).toMatchObject({
          reason: "start",
        });
      }

      expect((yield* model).schedules?.schedules.get(id)).toMatchObject({
        state: "paused",
        pauseReason: "failures",
        consecutiveFailures: 3,
        pending: [],
      });
    })
  );
});
