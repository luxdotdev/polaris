import { describe, expect, test } from "bun:test";
import {
  Actor,
  Command,
  CommandId,
  type PermissionMode,
  type Schedule,
  ScheduleAuthority,
  ScheduleFiringOutcome,
  type ScheduleId,
  ScheduleLimit,
  SchedulePlacement,
  ScheduleRule,
  ScheduleTarget,
  SessionId,
  type WorkspaceId,
} from "@polaris/protocol";
import { Duration, Effect, Exit, Layer, Predicate } from "effect";
import { makeFakeDriver, makeFakes, waitFor, waitUntil } from "../engine/testing.ts";
import { EventStore } from "../store/EventStore.ts";
import {
  cancel,
  create,
  cron,
  daemon,
  dispatch,
  endTurn,
  firedAt,
  handedOffAt,
  NEW_SESSION,
  nextTurn,
  permissivePolicy,
  registerWorkspace,
  run,
  runNow,
  scheduleInput,
  startedBy,
  startSession,
  stateFile,
  testClock,
} from "./live.testing.ts";
import { userActor } from "../transport/actor.ts";
import { runningStartedBySchedule, widenedModeRefusal } from "./authority.ts";
import { ScheduleAuthorityPolicy } from "./policy.ts";
import { Schedules } from "./service.ts";
import { command } from "./testing.ts";

const at = (timestamp: string) => Date.parse(timestamp);

const model = Effect.flatMap(EventStore, (store) => store.model);

const fixture = () => ({
  filename: stateFile(),
  driver: makeFakeDriver("claude"),
  fakes: makeFakes(),
  clock: testClock(),
});

/** Gives the timer a moment on the live clock: room for a firing it should not make. */
const settle = Effect.sleep(Duration.millis(50));

const outcomeOf = (schedule: Schedule) => schedule.lastFiring?.outcome;

/** The Actor a firing's Turn carries, so its caption survives reconnect and history. */
const firedBy = (scheduleId: ScheduleId, scheduledFor: string) =>
  Actor.cases.Schedule.make({ scheduleId, scheduledFor });

/** The session a firing started, or a placeholder that matches none. */
const sessionOf = (schedule: Schedule) => {
  const outcome = outcomeOf(schedule);

  return Predicate.isTagged(outcome, "Fired") ? outcome.sessionId : SessionId.make("none");
};

const failureOf = (schedule: Schedule) => {
  const outcome = outcomeOf(schedule);

  return Predicate.isTagged(outcome, "Failed") ? outcome.reason : null;
};

describe("firing on time", () => {
  test("9:00 New York time fires at 9:00 on the day DST starts, starting a session the Schedule started", async () => {
    const f = fixture();
    // Saturday 7 March 2026, 10:00 EST; DST starts the next morning.
    await Effect.runPromise(f.clock.setTime(at("2026-03-07T15:00:00Z")));
    await run(
      daemon(f),
      Effect.gen(function* () {
        const workspaceId = yield* registerWorkspace;

        const input = scheduleInput(workspaceId, {
          rule: cron("0 9 * * *"),
          zone: "America/New_York",
        });

        const schedule = yield* create(input);
        expect(schedule.nextFiringAt).toBe("2026-03-08T13:00:00.000Z");

        yield* f.clock.setTime(at("2026-03-08T12:59:00Z"));
        yield* settle;
        expect((yield* model).schedules?.schedules.get(input.scheduleId)?.lastFiring).toBeNull();

        yield* f.clock.setTime(at("2026-03-08T13:00:00Z"));
        const fired = yield* firedAt(input.scheduleId, "2026-03-08T13:00:00.000Z");
        expect(fired.lastFiring?.outcome._tag).toBe("Fired");
        expect(fired.nextFiringAt).toBe("2026-03-09T13:00:00.000Z");
        const sessions = yield* startedBy(input.scheduleId);
        expect(sessions).toHaveLength(1);
        const harness = () => f.driver.latest(sessions[0]!.session.id);
        yield* waitUntil(() => harness()?.turns.length === 1);
        expect(harness()?.turns[0]?.prompt).toBe(input.message);
        expect((yield* model).sessions.get(sessions[0]!.session.id)?.turns[0]?.actor).toEqual(
          firedBy(input.scheduleId, "2026-03-08T13:00:00.000Z")
        );
      })
    );
  });

  test("a one-off fires once and is then done", async () => {
    const f = fixture();
    await Effect.runPromise(f.clock.setTime(at("2026-12-10T15:00:00Z")));
    await run(
      daemon(f),
      Effect.gen(function* () {
        const workspaceId = yield* registerWorkspace;

        const input = scheduleInput(workspaceId, {
          rule: ScheduleRule.cases.Once.make({ at: "2026-12-10T17:00:00.000Z" }),
        });

        yield* create(input);
        yield* f.clock.setTime(at("2026-12-10T17:00:00Z"));
        const fired = yield* firedAt(input.scheduleId, "2026-12-10T17:00:00.000Z");
        expect(fired.state).toBe("done");
        expect(fired.nextFiringAt).toBeNull();
        yield* f.clock.setTime(at("2026-12-11T17:00:00Z"));
        yield* settle;
        expect(yield* startedBy(input.scheduleId)).toHaveLength(1);
      })
    );
  });
});

describe("the 5-minute floor in elapsed time", () => {
  test("01:59 EST and 03:00 EDT are a minute apart on the DST morning: 03:00 is passed over", async () => {
    const f = fixture();
    await Effect.runPromise(f.clock.setTime(at("2026-03-07T12:00:00Z")));
    await run(
      daemon(f),
      Effect.gen(function* () {
        const input = scheduleInput(yield* registerWorkspace, {
          rule: cron("0,59 1,3 * * *"),
          zone: "America/New_York",
        });

        yield* create(input);

        const fire = (time: string) =>
          Effect.gen(function* () {
            yield* f.clock.setTime(at(time));
            const fired = yield* firedAt(input.scheduleId, new Date(at(time)).toISOString());
            expect(outcomeOf(fired)?._tag).toBe("Fired");
            yield* endTurn(f.driver, sessionOf(fired));

            return fired;
          });

        // 01:00 EST, then 01:59 EST; the rule's 03:00 EDT comes one elapsed minute later.
        yield* fire("2026-03-08T06:00:00Z");
        const late = yield* fire("2026-03-08T06:59:00Z");
        expect(late.nextFiringAt).toBe("2026-03-08T07:59:00.000Z");

        yield* f.clock.setTime(at("2026-03-08T07:00:00Z"));
        yield* settle;
        expect(yield* startedBy(input.scheduleId)).toHaveLength(2);
        yield* fire("2026-03-08T07:59:00Z");
        expect(yield* startedBy(input.scheduleId)).toHaveLength(3);
      })
    );
  });
});

describe("times missed while the Daemon was down", () => {
  const downThroughThreeHours = async (graceSeconds?: number) => {
    const f = fixture();
    await Effect.runPromise(f.clock.setTime(at("2026-12-10T15:00:00Z")));

    const input = await run(
      daemon(f),
      Effect.gen(function* () {
        const workspaceId = yield* registerWorkspace;

        const rule = cron("0 * * * *");

        const hourly = scheduleInput(
          workspaceId,
          graceSeconds === undefined ? { rule } : { rule, graceSeconds }
        );

        yield* create(hourly);

        return hourly;
      })
    );

    // Down through 16:00, 17:00 and 18:00; back at 18:30.
    await Effect.runPromise(f.clock.setTime(at("2026-12-10T18:30:00Z")));

    return { f, input };
  };

  test("inside the grace period: one firing for the latest, the others collapsed into it", async () => {
    const { f, input } = await downThroughThreeHours();
    await run(
      daemon(f),
      Effect.gen(function* () {
        const fired = yield* firedAt(input.scheduleId, "2026-12-10T18:00:00.000Z");
        expect(fired.lastFiring).toMatchObject({ missed: 2, manual: false });
        expect(fired.lastFiring?.outcome._tag).toBe("Fired");
        expect(fired.nextFiringAt).toBe("2026-12-10T19:00:00.000Z");
        yield* settle;
        expect(yield* startedBy(input.scheduleId)).toHaveLength(1);
      })
    );
  });

  test("past the grace period: skipped and reported, nothing started", async () => {
    const { f, input } = await downThroughThreeHours(600);
    await run(
      daemon(f),
      Effect.gen(function* () {
        const skipped = yield* firedAt(input.scheduleId, "2026-12-10T18:00:00.000Z");
        expect(skipped.lastFiring?.missed).toBe(2);
        expect(outcomeOf(skipped)).toEqual(
          ScheduleFiringOutcome.cases.Skipped.make({ reason: "missed" })
        );
        expect(skipped.nextFiringAt).toBe("2026-12-10T19:00:00.000Z");
        expect(yield* startedBy(input.scheduleId)).toHaveLength(0);
      })
    );
  });

  test("a restart before the time re-arms the timer from the log", async () => {
    const f = fixture();
    await Effect.runPromise(f.clock.setTime(at("2026-12-10T15:00:00Z")));

    const input = await run(
      daemon(f),
      Effect.gen(function* () {
        const hourly = scheduleInput(yield* registerWorkspace, { rule: cron("0 * * * *") });
        yield* create(hourly);

        return hourly;
      })
    );

    await run(
      daemon(f),
      Effect.gen(function* () {
        const loaded = (yield* model).schedules?.schedules.get(input.scheduleId);
        expect(loaded?.nextFiringAt).toBe("2026-12-10T16:00:00.000Z");
        yield* f.clock.setTime(at("2026-12-10T16:00:00Z"));
        const fired = yield* firedAt(input.scheduleId, "2026-12-10T16:00:00.000Z");
        expect(fired.lastFiring?.missed).toBe(0);
        expect(outcomeOf(fired)?._tag).toBe("Fired");
      })
    );
  });
});

describe("firings that can't run", () => {
  test("the previous firing's session still Working: each occurrence is skipped until it ends", async () => {
    const f = fixture();
    await Effect.runPromise(f.clock.setTime(at("2026-12-10T15:00:00Z")));
    await run(
      daemon(f),
      Effect.gen(function* () {
        const input = scheduleInput(yield* registerWorkspace, { rule: cron("0 * * * *") });
        yield* create(input);
        yield* f.clock.setTime(at("2026-12-10T16:00:00Z"));
        const first = yield* firedAt(input.scheduleId, "2026-12-10T16:00:00.000Z");

        const sessionId = sessionOf(first);

        yield* waitFor((m) => m.sessions.get(sessionId)?.session.state === "working");

        // Two skips in a row: the second still sees the first session Working.
        for (const hour of ["17", "18"]) {
          yield* f.clock.setTime(at(`2026-12-10T${hour}:00:00Z`));
          const skipped = yield* firedAt(input.scheduleId, `2026-12-10T${hour}:00:00.000Z`);
          expect(outcomeOf(skipped)).toEqual(
            ScheduleFiringOutcome.cases.Skipped.make({ reason: "overlap" })
          );
          expect(yield* startedBy(input.scheduleId)).toHaveLength(1);
        }

        yield* endTurn(f.driver, sessionId);
        yield* f.clock.setTime(at("2026-12-10T19:00:00Z"));
        const again = yield* firedAt(input.scheduleId, "2026-12-10T19:00:00.000Z");
        expect(again.lastFiring?.outcome._tag).toBe("Fired");
        expect(yield* startedBy(input.scheduleId)).toHaveLength(2);
      })
    );
  });

  test("three refused firings in a row pause the Schedule", async () => {
    const f = fixture();
    await Effect.runPromise(f.clock.setTime(at("2026-12-10T15:00:00Z")));
    const policy = permissivePolicy(() => ({ reason: "revoked", detail: "schedule was revoked" }));
    await run(
      daemon({ ...f, policy }),
      Effect.gen(function* () {
        const input = scheduleInput(yield* registerWorkspace, { rule: cron("0 * * * *") });
        yield* create(input);

        for (const hour of ["16", "17"]) {
          yield* f.clock.setTime(at(`2026-12-10T${hour}:00:00Z`));
          const failed = yield* firedAt(input.scheduleId, `2026-12-10T${hour}:00:00.000Z`);
          expect(failed.state).toBe("active");
        }

        yield* f.clock.setTime(at("2026-12-10T18:00:00Z"));
        yield* firedAt(input.scheduleId, "2026-12-10T18:00:00.000Z");

        const paused = yield* waitFor(
          (m) => m.schedules?.schedules.get(input.scheduleId)?.state === "paused"
        ).pipe(Effect.map((m) => m.schedules!.schedules.get(input.scheduleId)!));

        expect(paused).toMatchObject({
          pauseReason: "failures",
          consecutiveFailures: 3,
          nextFiringAt: null,
        });
        expect(failureOf(paused)).toBe("revoked");
        expect(yield* startedBy(input.scheduleId)).toHaveLength(0);
      })
    );
  });
});

describe("checks inside the firing's commit", () => {
  test("two runs at once with one free slot start one session; the other is refused", async () => {
    const f = fixture();
    await Effect.runPromise(f.clock.setTime(at("2026-12-10T15:00:00Z")));

    const policy = permissivePolicy((schedule, current) =>
      runningStartedBySchedule(current, schedule.id) >= 1
        ? { reason: "limit", detail: "This Schedule already has 1 running session." }
        : null
    );

    await run(
      daemon({ ...f, policy }),
      Effect.gen(function* () {
        const input = scheduleInput(yield* registerWorkspace, { rule: cron("0 9 * * *") });
        yield* create(input);

        yield* Effect.all(
          [runNow(input.scheduleId, command()), runNow(input.scheduleId, command())],
          {
            concurrency: "unbounded",
          }
        );

        expect(yield* startedBy(input.scheduleId)).toHaveLength(1);
        const after = (yield* model).schedules!.schedules.get(input.scheduleId)!;
        expect(after.consecutiveFailures).toBe(1);
      })
    );
  });
});

describe("a done Schedule", () => {
  test("three refused manual runs leave it done, not paused", async () => {
    const f = fixture();
    let refusing = false;
    await Effect.runPromise(f.clock.setTime(at("2026-12-10T15:00:00Z")));

    const policy = permissivePolicy(() =>
      refusing ? { reason: "revoked", detail: "schedule was revoked" } : null
    );

    await run(
      daemon({ ...f, policy }),
      Effect.gen(function* () {
        const input = scheduleInput(yield* registerWorkspace, {
          rule: ScheduleRule.cases.Once.make({ at: "2026-12-10T16:00:00.000Z" }),
        });

        yield* create(input);
        yield* f.clock.setTime(at("2026-12-10T16:00:00Z"));
        yield* firedAt(input.scheduleId, "2026-12-10T16:00:00.000Z");
        refusing = true;

        for (const _ of [1, 2, 3]) yield* runNow(input.scheduleId, command());
        const after = (yield* model).schedules!.schedules.get(input.scheduleId)!;
        expect(after).toMatchObject({ state: "done", consecutiveFailures: 3 });
      })
    );
  });
});

// Found by the spec's pausedAtLimit: a reopened Schedule kept its failures and paused after one more.
test("an edit that reopens a done Schedule starts its failures over, as a resume does", async () => {
  const f = fixture();
  let refusing = false;
  await Effect.runPromise(f.clock.setTime(at("2026-12-10T15:00:00Z")));

  const policy = permissivePolicy(() =>
    refusing ? { reason: "revoked", detail: "schedule was revoked" } : null
  );

  await run(
    daemon({ ...f, policy }),
    Effect.gen(function* () {
      const schedules = yield* Schedules;

      const input = scheduleInput(yield* registerWorkspace, {
        rule: ScheduleRule.cases.Once.make({ at: "2026-12-10T16:00:00.000Z" }),
      });

      yield* create(input);
      yield* f.clock.setTime(at("2026-12-10T16:00:00Z"));
      yield* firedAt(input.scheduleId, "2026-12-10T16:00:00.000Z");
      refusing = true;

      for (const _ of [1, 2, 3]) yield* runNow(input.scheduleId, command());

      yield* schedules.change(
        input.scheduleId,
        { rule: ScheduleRule.cases.Once.make({ at: "2026-12-11T16:00:00.000Z" }) },
        userActor,
        command()
      );

      const reopened = (yield* model).schedules!.schedules.get(input.scheduleId)!;
      expect(reopened).toMatchObject({ state: "active", consecutiveFailures: 0 });
    })
  );
});

describe("a Turn into the agent's own session", () => {
  const AGENT = SessionId.make("s-agent");

  test("Working: it queues as a follow-up; Archived: the Schedule pauses", async () => {
    const f = fixture();
    await Effect.runPromise(f.clock.setTime(at("2026-12-10T15:00:00Z")));
    await run(
      daemon(f),
      Effect.gen(function* () {
        const workspaceId = yield* registerWorkspace;
        yield* startSession(workspaceId, AGENT);

        const input = scheduleInput(workspaceId, {
          rule: cron("0 * * * *"),
          target: ScheduleTarget.cases.OwnSession.make({ sessionId: AGENT }),
        });

        yield* create(input, { kind: "agentSession", sessionId: AGENT });

        yield* f.clock.setTime(at("2026-12-10T16:00:00Z"));
        // Queued, it is handed off but not yet fired: nothing has reached the agent.
        const queued = yield* handedOffAt(input.scheduleId, "2026-12-10T16:00:00.000Z");
        expect(queued.lastFiring).toBeNull();
        const turnId = queued.pending[0]!.turnId;
        const origin = firedBy(input.scheduleId, "2026-12-10T16:00:00.000Z");
        const waiting = (yield* model).sessions.get(AGENT)?.queue;
        expect(waiting?.map((t) => [t.id, t.prompt, t.actor])).toEqual([
          [turnId, input.message, origin],
        ]);

        // Its Turn ends and the queued message starts as the next one, still the Schedule's.
        yield* nextTurn(f.driver, AGENT);
        expect(f.driver.latest(AGENT)?.turns.at(-1)?.prompt).toBe(input.message);
        const started = yield* waitFor((m) => (m.sessions.get(AGENT)?.turns.length ?? 0) === 2);
        expect(started.sessions.get(AGENT)?.turns.at(-1)?.actor).toEqual(origin);
        const fired = yield* firedAt(input.scheduleId, "2026-12-10T16:00:00.000Z");
        expect(outcomeOf(fired)).toEqual(
          ScheduleFiringOutcome.cases.Fired.make({ sessionId: AGENT, turnId })
        );
        expect(fired.pending).toEqual([]);
        yield* endTurn(f.driver, AGENT);
        yield* dispatch(
          Command.cases.ArchiveSession.make({ sessionId: AGENT, deleteMergedBranch: false })
        );
        yield* waitFor((m) => m.sessions.get(AGENT)?.session.state === "archived");

        yield* f.clock.setTime(at("2026-12-10T17:00:00Z"));
        yield* firedAt(input.scheduleId, "2026-12-10T17:00:00.000Z");
        const paused = (yield* model).schedules!.schedules.get(input.scheduleId)!;
        expect(paused).toMatchObject({ state: "paused", pauseReason: "target" });
        expect(failureOf(paused)).toBe("target");
      })
    );
  });
});

describe("an own-session Schedule after its session's permission mode is widened", () => {
  const AGENT = SessionId.make("s-agent-mode");

  /** The fire-time check of the Grant policy's own-session rule. */
  const modePolicy = permissivePolicy((schedule, current) => {
    const { authority, target } = schedule;

    if (!ScheduleAuthority.guards.Agent(authority) || !Predicate.isTagged(target, "OwnSession"))
      return null;
    const detail = widenedModeRefusal(current, target.sessionId, authority.permissionMode);

    return detail === null ? null : { reason: "revoked", detail };
  });

  const setMode = (permissionMode: PermissionMode) =>
    Effect.gen(function* () {
      yield* dispatch(Command.cases.SetPermissionMode.make({ sessionId: AGENT, permissionMode }));
      yield* waitFor((m) => m.sessions.get(AGENT)?.session.permissionMode === permissionMode);
    });

  const ownSchedule = (workspaceId: WorkspaceId) =>
    scheduleInput(workspaceId, {
      rule: cron("0 * * * *"),
      target: ScheduleTarget.cases.OwnSession.make({ sessionId: AGENT }),
    });

  test("widened before the firing: refused as revoked; a stricter mode fires again", async () => {
    const f = fixture();
    await Effect.runPromise(f.clock.setTime(at("2026-12-10T15:00:00Z")));
    await run(
      daemon({ ...f, policy: modePolicy }),
      Effect.gen(function* () {
        const workspaceId = yield* registerWorkspace;
        yield* startSession(workspaceId, AGENT);
        const input = ownSchedule(workspaceId);
        yield* create(input, { kind: "agentSession", sessionId: AGENT });
        yield* endTurn(f.driver, AGENT);
        yield* setMode("full-access");

        yield* f.clock.setTime(at("2026-12-10T16:00:00Z"));
        const refused = yield* firedAt(input.scheduleId, "2026-12-10T16:00:00.000Z");
        expect(outcomeOf(refused)).toEqual(
          ScheduleFiringOutcome.cases.Failed.make({
            reason: "revoked",
            detail:
              "This session's permission mode was widened to full-access since the Schedule was made in supervised.",
          })
        );
        expect((yield* model).sessions.get(AGENT)?.turns).toHaveLength(1);

        yield* setMode("plan");
        yield* f.clock.setTime(at("2026-12-10T17:00:00Z"));
        const fired = yield* firedAt(input.scheduleId, "2026-12-10T17:00:00.000Z");
        expect(outcomeOf(fired)?._tag).toBe("Fired");
        yield* waitFor((m) => m.sessions.get(AGENT)?.turns.length === 2);
      })
    );
  });

  test("widened while its Turn waits queued: the Turn never starts", async () => {
    const f = fixture();
    await Effect.runPromise(f.clock.setTime(at("2026-12-10T15:00:00Z")));
    await run(
      daemon({ ...f, policy: modePolicy }),
      Effect.gen(function* () {
        const workspaceId = yield* registerWorkspace;
        yield* startSession(workspaceId, AGENT);
        const input = ownSchedule(workspaceId);
        yield* create(input, { kind: "agentSession", sessionId: AGENT });

        yield* f.clock.setTime(at("2026-12-10T16:00:00Z"));
        yield* handedOffAt(input.scheduleId, "2026-12-10T16:00:00.000Z");
        expect((yield* model).sessions.get(AGENT)?.queue).toHaveLength(1);

        yield* setMode("full-access");
        yield* endTurn(f.driver, AGENT);
        const after = yield* waitFor((m) => m.sessions.get(AGENT)?.queue?.length === 0);
        expect(after.sessions.get(AGENT)?.turns).toHaveLength(1);
        expect(f.driver.latest(AGENT)?.turns).toHaveLength(1);
        const refused = yield* firedAt(input.scheduleId, "2026-12-10T16:00:00.000Z");
        expect(failureOf(refused)).toBe("revoked");
      })
    );
  });

  test("cancelled while its Turn waits queued: the Turn never starts", async () => {
    const f = fixture();
    await Effect.runPromise(f.clock.setTime(at("2026-12-10T15:00:00Z")));
    await run(
      daemon({ ...f, policy: modePolicy }),
      Effect.gen(function* () {
        const workspaceId = yield* registerWorkspace;
        yield* startSession(workspaceId, AGENT);
        const input = ownSchedule(workspaceId);
        yield* create(input, { kind: "agentSession", sessionId: AGENT });

        yield* f.clock.setTime(at("2026-12-10T16:00:00Z"));
        yield* handedOffAt(input.scheduleId, "2026-12-10T16:00:00.000Z");
        yield* cancel(input.scheduleId, command());
        yield* endTurn(f.driver, AGENT);
        const after = yield* waitFor((m) => m.sessions.get(AGENT)?.queue?.length === 0);
        expect(after.sessions.get(AGENT)?.turns).toHaveLength(1);
        expect(f.driver.latest(AGENT)?.turns).toHaveLength(1);
      })
    );
  });
});

describe("the default policy", () => {
  test("refuses an agent: it can't make Schedules and sees none", async () => {
    const f = fixture();
    await Effect.runPromise(f.clock.setTime(at("2026-12-10T15:00:00Z")));
    await run(
      daemon({ ...f, policy: ScheduleAuthorityPolicy.layerDefault }),
      Effect.gen(function* () {
        const workspaceId = yield* registerWorkspace;
        const agent = { kind: "agentSession", sessionId: SessionId.make("s-agent") } as const;
        yield* create(scheduleInput(workspaceId, { rule: cron("0 * * * *") }));

        const refused = yield* create(
          scheduleInput(workspaceId, { rule: cron("0 * * * *") }),
          agent
        ).pipe(Effect.exit);

        expect(Exit.isFailure(refused) && refused.cause.toString()).toContain("NotGranted");
        const listed = yield* Effect.flatMap(Schedules, (s) => s.list({}, agent));
        expect(listed.schedules).toHaveLength(0);
      })
    );
  });
});

describe("a caller's command id", () => {
  test("a Client can't take a firing's receipt ahead of it", async () => {
    const f = fixture();
    await Effect.runPromise(f.clock.setTime(at("2026-12-10T15:00:00Z")));
    await run(
      daemon(f),
      Effect.gen(function* () {
        const workspaceId = yield* registerWorkspace;
        const input = scheduleInput(workspaceId, { rule: cron("0 * * * *") });
        yield* create(input);

        const squat = yield* dispatch(
          Command.cases.RegisterWorkspace.make({ path: "/tmp/elsewhere", name: null }),
          CommandId.make(`schedule:${input.scheduleId}:2026-12-10T16:00:00.000Z`)
        ).pipe(Effect.exit);

        expect(Exit.isFailure(squat)).toBe(true);
        yield* f.clock.setTime(at("2026-12-10T16:00:00Z"));
        const fired = yield* firedAt(input.scheduleId, "2026-12-10T16:00:00.000Z");
        expect(outcomeOf(fired)?._tag).toBe("Fired");
        expect(yield* startedBy(input.scheduleId)).toHaveLength(1);
      })
    );
  });

  test("two runs in one minute into new Worktrees each get their own branch", async () => {
    const f = fixture();
    await Effect.runPromise(f.clock.setTime(at("2026-12-10T15:00:00Z")));
    await run(
      daemon(f),
      Effect.gen(function* () {
        const input = scheduleInput(yield* registerWorkspace, {
          rule: cron("0 9 * * *"),
          target: ScheduleTarget.cases.NewSession.make({
            start: {
              ...NEW_SESSION.start,
              placement: SchedulePlacement.cases.NewWorktree.make({ baseRef: null }),
            },
          }),
        });

        yield* create(input);
        const first = yield* runNow(input.scheduleId, command());
        const second = yield* runNow(input.scheduleId, command());
        expect([outcomeOf(first)?._tag, outcomeOf(second)?._tag]).toEqual(["Fired", "Fired"]);
        const sessions = yield* startedBy(input.scheduleId);
        const branches = new Set(sessions.map(({ session }) => session.cwd));
        expect(branches.size).toBe(2);
      })
    );
  });

  test("run now with the same id after a restart replays it: no second firing", async () => {
    const f = fixture();
    const once = command();
    await Effect.runPromise(f.clock.setTime(at("2026-12-10T15:00:00Z")));

    const first = await run(
      daemon(f),
      Effect.gen(function* () {
        const input = scheduleInput(yield* registerWorkspace, { rule: cron("0 9 * * *") });
        yield* create(input);

        return yield* runNow(input.scheduleId, once);
      })
    );

    expect(outcomeOf(first)?._tag).toBe("Fired");
    await Effect.runPromise(f.clock.setTime(at("2026-12-10T15:10:00Z")));
    await run(
      daemon(f),
      Effect.gen(function* () {
        const again = yield* runNow(first.id, once);
        expect(again.lastFiring).toEqual(first.lastFiring);
        expect(yield* startedBy(first.id)).toHaveLength(1);

        const other = yield* runNow(first.id, command());
        expect(other.lastFiring?.scheduledFor).toBe("2026-12-10T15:10:00.000Z");
        expect(yield* startedBy(first.id)).toHaveLength(2);
      })
    );
  });

  test("a cancel retried after a restart succeeds again instead of finding nothing", async () => {
    const f = fixture();
    const once = command();
    await Effect.runPromise(f.clock.setTime(at("2026-12-10T15:00:00Z")));

    const id = await run(
      daemon(f),
      Effect.gen(function* () {
        const input = scheduleInput(yield* registerWorkspace, { rule: cron("0 9 * * *") });
        yield* create(input);
        yield* cancel(input.scheduleId, once);

        return input.scheduleId;
      })
    );

    await run(
      daemon(f),
      Effect.gen(function* () {
        yield* cancel(id, once);
        expect(yield* Effect.flip(cancel(id, command()))).toMatchObject({ id });
      })
    );
  });
});

describe("Schedules with nothing left to fire", () => {
  test("removing a Workspace cancels its Schedules and leaves the others", async () => {
    const f = fixture();
    await Effect.runPromise(f.clock.setTime(at("2026-12-10T15:00:00Z")));
    await run(
      daemon(f),
      Effect.gen(function* () {
        const removed = yield* registerWorkspace;
        const kept = yield* registerWorkspace;
        const gone = scheduleInput(removed, { rule: cron("0 * * * *") });
        const stays = scheduleInput(kept, { rule: cron("0 * * * *") });
        yield* create(gone);
        yield* create(stays);

        yield* dispatch(Command.cases.RemoveWorkspace.make({ workspaceId: removed }));
        const after = yield* waitFor((m) => !m.schedules!.schedules.has(gone.scheduleId));
        expect([...after.schedules!.schedules.keys()]).toEqual([stays.scheduleId]);

        yield* f.clock.setTime(at("2026-12-10T16:00:00Z"));
        yield* firedAt(stays.scheduleId, "2026-12-10T16:00:00.000Z");
        expect(yield* startedBy(gone.scheduleId)).toEqual([]);
      })
    );
  });

  test("resuming a rule past its end is refused and the Schedule stays paused", async () => {
    const f = fixture();
    await Effect.runPromise(f.clock.setTime(at("2026-12-10T15:00:00Z")));
    await run(
      daemon(f),
      Effect.gen(function* () {
        const schedules = yield* Schedules;

        const input = scheduleInput(yield* registerWorkspace, {
          rule: cron("0 * * * *"),
          endsAt: "2026-12-10T18:00:00.000Z",
        });

        yield* create(input);
        yield* schedules.pause(input.scheduleId, userActor, command());

        yield* f.clock.setTime(at("2026-12-10T19:00:00Z"));

        const refused = yield* Effect.flip(
          schedules.resume(input.scheduleId, userActor, command())
        );

        expect(refused).toMatchObject({ field: "end" });
        expect(Predicate.isTagged(refused, "ScheduleTimeInvalid")).toBe(true);
        expect((yield* model).schedules?.schedules.get(input.scheduleId)?.state).toBe("paused");
      })
    );
  });
});

describe("an edit keeps an active Schedule's invariants", () => {
  test("a new time with nothing past the floor after its last firing is refused", async () => {
    const f = fixture();
    await Effect.runPromise(f.clock.setTime(at("2026-12-10T15:00:00Z")));
    await run(
      daemon(f),
      Effect.gen(function* () {
        const schedules = yield* Schedules;
        const input = scheduleInput(yield* registerWorkspace, { rule: cron("0 * * * *") });
        yield* create(input);
        yield* f.clock.setTime(at("2026-12-10T16:00:00Z"));
        yield* firedAt(input.scheduleId, "2026-12-10T16:00:00.000Z");
        yield* f.clock.setTime(at("2026-12-10T16:01:00Z"));

        // 16:02 is still to come, but inside the 5 minutes after the 16:00 firing.
        const refused = yield* Effect.flip(
          schedules.change(
            input.scheduleId,
            { rule: cron("2 16 * * *"), endsAt: "2026-12-10T16:30:00.000Z" },
            userActor,
            command()
          )
        );

        expect(Predicate.isTagged(refused, "ScheduleTimeInvalid")).toBe(true);
        expect(refused).toMatchObject({ field: "end" });
        const kept = (yield* model).schedules!.schedules.get(input.scheduleId)!;
        expect(kept).toMatchObject({ state: "active", nextFiringAt: "2026-12-10T17:00:00.000Z" });
      })
    );
  });

  test("a new time that reopens a done Schedule is held to the agent limit", async () => {
    const f = fixture();
    await Effect.runPromise(f.clock.setTime(at("2026-12-10T15:00:00Z")));

    const policy = Layer.effect(
      ScheduleAuthorityPolicy,
      Effect.map(ScheduleAuthorityPolicy, (open) =>
        ScheduleAuthorityPolicy.of({
          ...open,
          limitAtCommit: (_model, _owner, action) =>
            action === "resume" ? new ScheduleLimit({ limit: 1 }) : null,
        })
      )
    ).pipe(Layer.provide(permissivePolicy()));

    await run(
      daemon({ ...f, policy }),
      Effect.gen(function* () {
        const schedules = yield* Schedules;

        const input = scheduleInput(yield* registerWorkspace, {
          rule: ScheduleRule.cases.Once.make({ at: "2026-12-10T16:00:00.000Z" }),
        });

        yield* create(input);
        yield* f.clock.setTime(at("2026-12-10T16:00:00Z"));
        yield* firedAt(input.scheduleId, "2026-12-10T16:00:00.000Z");

        const refused = yield* Effect.flip(
          schedules.change(
            input.scheduleId,
            { rule: ScheduleRule.cases.Once.make({ at: "2026-12-11T16:00:00.000Z" }) },
            userActor,
            command()
          )
        );

        expect(Predicate.isTagged(refused, "NotGranted")).toBe(true);
        expect(refused.message).toContain("1 active or paused Schedules");
        const kept = (yield* model).schedules!.schedules.get(input.scheduleId)!;
        expect(kept).toMatchObject({ state: "done", nextFiringAt: null });
      })
    );
  });
});
