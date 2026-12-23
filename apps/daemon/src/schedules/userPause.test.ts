/** V-328, V-508: the user's pause holds against an agent, which can't replace the Schedule unasked. */
import { expect, test } from "bun:test";
import {
  ApprovalDecision,
  Command,
  type RequestId,
  type ScheduleCreateInput,
  type ScheduleId,
  ScheduleTarget,
  SessionId,
  SessionPlacement,
} from "@polaris/protocol";
import { Effect, Fiber, Layer } from "effect";
import { Engine } from "../engine/Engine.ts";
import { EventStore } from "../store/EventStore.ts";
import { userActor } from "../transport/actor.ts";
import { waitForModel } from "./events.testing.ts";
import { AGENT, DUE, fixture, history, ownSchedule, setTime, START } from "./handoff.testing.ts";
import {
  cron,
  daemon,
  dispatch,
  endTurn,
  type Env,
  NEW_SESSION,
  run,
  scheduleInput,
} from "./live.testing.ts";
import { ScheduleAuthorityPolicy } from "./policy.ts";
import { type ScheduleChange, Schedules } from "./service.ts";
import { command } from "./testing.ts";

const agent = { kind: "agentSession", sessionId: AGENT } as const;

const REFUSED = "The user paused this Schedule: only the user can resume or run it.";

const answered = new Set<RequestId>();

/** The Grant Approval the agent's session waits on, once per request. */
const asked = Effect.gen(function* () {
  const model = yield* waitForModel((m) =>
    [...(m.sessions.get(AGENT)?.pending.keys() ?? [])].some((id) => !answered.has(id))
  );

  const id = [...model.sessions.get(AGENT)!.pending.keys()].find((r) => !answered.has(r))!;
  answered.add(id);

  return id;
});

const answer = (requestId: RequestId, decision: ApprovalDecision) =>
  dispatch(Command.cases.RespondToApproval.make({ sessionId: AGENT, requestId, decision }));

const ONCE = ApprovalDecision.cases.Allow.make({ remember: false });

const ALWAYS = ApprovalDecision.cases.Allow.make({ remember: true, grantScope: "session" });

const DENY = ApprovalDecision.cases.Deny.make({ reason: null });

const allow = (requestId: RequestId) => answer(requestId, ONCE);

const stored = (id: ScheduleId) =>
  Effect.map(
    Effect.flatMap(EventStore, (store) => store.model),
    (m) => m.schedules!.schedules.get(id)
  );

/** The agent's own Schedule under the Daemon's real policy; its create is answered `first`. */
const withSchedule = (
  program: (id: ScheduleId) => Effect.Effect<void, unknown, Env>,
  first: ApprovalDecision = ONCE,
  policy: Parameters<typeof daemon>[0]["policy"] = ScheduleAuthorityPolicy.layer,
  f = fixture()
) => {
  return run(
    daemon({ ...f, policy }),
    Effect.gen(function* () {
      yield* setTime(f, START);
      const making = yield* Effect.forkChild(ownSchedule());
      yield* answer(yield* asked, first);
      yield* program((yield* Fiber.join(making)).scheduleId);
    })
  );
};

test("the user's pause takes over one an agent paused, so the agent can't resume it", () =>
  withSchedule((id) =>
    Effect.gen(function* () {
      const schedules = yield* Schedules;
      yield* schedules.pause(id, agent, command());
      expect((yield* schedules.pause(id, userActor, command())).pauseReason).toBe("user");
      // An agent's own pause after it doesn't take it back.
      expect((yield* schedules.pause(id, agent, command())).pauseReason).toBe("user");

      expect(yield* Effect.flip(schedules.resume(id, agent, command()))).toMatchObject({
        reason: REFUSED,
      });
      expect((yield* schedules.resume(id, userActor, command())).state).toBe("active");
    })
  ));

for (const action of ["resume", "runNow"] as const)
  test(`an agent's ${action} waiting on its Approval is refused once the user pauses`, () =>
    withSchedule((id) =>
      Effect.gen(function* () {
        const schedules = yield* Schedules;

        if (action === "resume") yield* schedules.pause(id, agent, command());

        const acting = yield* Effect.forkChild(
          Effect.flip(schedules[action](id, agent, command()))
        );

        const request = yield* asked;
        yield* schedules.pause(id, userActor, command());
        yield* allow(request);

        expect(yield* Fiber.join(acting)).toMatchObject({ reason: REFUSED });
        expect(yield* stored(id)).toMatchObject({
          state: "paused",
          pauseReason: "user",
          pending: [],
        });
        expect(yield* history).toEqual([]);
      })
    ));

/** What the agent's other Schedule says until a change makes it the paused one. */
const OTHER = "Water the plants";

const PAUSED = "Check the nightly build";

/** Another Schedule of the agent's own, made while nothing is paused by the user. */
const another = (id: ScheduleId, overrides: Partial<ScheduleCreateInput> = {}) =>
  Effect.gen(function* () {
    const { workspaceId } = (yield* stored(id))!;
    const schedules = yield* Schedules;

    return yield* schedules.create(
      scheduleInput(workspaceId, {
        message: OTHER,
        rule: cron("30 9 * * *"),
        target: ScheduleTarget.cases.OwnSession.make({ sessionId: AGENT }),
        ...overrides,
      }),
      agent,
      command()
    );
  });

/** The paused Schedule's own message and rule again, as a new one. */
const recreate = (id: ScheduleId) =>
  Effect.gen(function* () {
    const { workspaceId } = (yield* stored(id))!;
    const schedules = yield* Schedules;

    return yield* schedules.create(
      scheduleInput(workspaceId, {
        rule: cron("0 * * * *"),
        target: ScheduleTarget.cases.OwnSession.make({ sessionId: AGENT }),
      }),
      agent,
      command()
    );
  });

const pendingRequest = (id: RequestId) =>
  Effect.map(
    Effect.flatMap(EventStore, (store) => store.model),
    (m) => m.sessions.get(AGENT)!.pending.get(id)!
  );

const held = Effect.map(
  Effect.flatMap(EventStore, (store) => store.model),
  (m) => m.schedules!.schedules.size
);

test("a remembered Grant doesn't cancel what the user paused: each try asks", () =>
  withSchedule(
    (id) =>
      Effect.gen(function* () {
        const schedules = yield* Schedules;
        yield* schedules.pause(id, userActor, command());

        const denied = yield* Effect.forkChild(Effect.flip(schedules.cancel(id, agent, command())));

        const request = yield* asked;
        const shown = yield* pendingRequest(request);
        expect(shown.title).toBe("Allow this session to cancel a schedule you paused?");
        expect(shown.detail).toContain("Cancels s1");
        expect(shown.detail).toContain("Check the nightly build");
        expect(shown.grant?.rememberable).toBe(false);
        yield* answer(request, DENY);
        expect((yield* Fiber.join(denied))._tag).toBe("NotGranted");
        expect(yield* stored(id)).toMatchObject({ state: "paused", pauseReason: "user" });

        const allowed = yield* Effect.forkChild(schedules.cancel(id, agent, command()));
        yield* allow(yield* asked);
        yield* Fiber.join(allowed);
        expect(yield* stored(id)).toBeUndefined();
      }),
    ALWAYS
  ));

test("while the user's pause stands, a remembered Grant makes no new Schedule unasked", () =>
  withSchedule(
    (id) =>
      Effect.gen(function* () {
        const schedules = yield* Schedules;
        yield* schedules.pause(id, userActor, command());
        const denied = yield* Effect.forkChild(Effect.flip(recreate(id)));
        const request = yield* asked;
        const shown = yield* pendingRequest(request);
        expect(shown.detail).toStartWith("You paused s1,");
        expect(shown.grant?.rememberable).toBe(false);
        yield* answer(request, DENY);
        expect((yield* Fiber.join(denied))._tag).toBe("NotGranted");
        expect(yield* held).toBe(1);

        const allowed = yield* Effect.forkChild(recreate(id));
        yield* allow(yield* asked);
        expect((yield* Fiber.join(allowed)).state).toBe("active");

        // Once the user lifts the pause, the remembered Grant is enough again.
        yield* schedules.resume(id, userActor, command());
        expect((yield* recreate(id)).state).toBe("active");
      }),
    ALWAYS
  ));

test("an agent's own pause adds no Approval to its creates and cancels", () =>
  withSchedule(
    (id) =>
      Effect.gen(function* () {
        const schedules = yield* Schedules;
        yield* schedules.pause(id, agent, command());
        yield* recreate(id);
        yield* schedules.cancel(id, agent, command());
        expect(yield* stored(id)).toBeUndefined();
      }),
    ALWAYS
  ));

/** The agent holds the start Grant, which a new-session target needs. */
const holdsStart = Effect.gen(function* () {
  const engine = yield* Engine;
  const model = yield* Effect.flatMap(EventStore, (store) => store.model);

  const starting = yield* Effect.forkChild(
    engine.authorizeSessionAction(AGENT, {
      rpc: "dispatch",
      command: Command.cases.StartSession.make({
        sessionId: SessionId.make("s-child"),
        workspaceId: model.sessions.get(AGENT)!.session.workspaceId,
        harness: "claude",
        placement: SessionPlacement.cases.InPlace.make({}),
        permissionMode: "supervised",
        model: null,
        effort: null,
        prompt: "Look at the build",
        attachments: [],
      }),
    })
  );

  yield* answer(yield* asked, ALWAYS);
  yield* Fiber.join(starting);
});

const EDITS = {
  message: { message: PAUSED },
  rule: { rule: cron("0 * * * *") },
  zone: { zone: "Asia/Tokyo" },
  target: { target: NEW_SESSION },
} satisfies Record<string, ScheduleChange>;

for (const [field, change] of Object.entries(EDITS))
  test(`while the user's pause stands, an agent's change of another Schedule's ${field} asks each time`, () =>
    withSchedule(
      (id) =>
        Effect.gen(function* () {
          const schedules = yield* Schedules;
          const other = yield* another(id);

          if (field === "target") yield* holdsStart;
          yield* schedules.pause(id, userActor, command());

          const denied = yield* Effect.forkChild(
            Effect.flip(schedules.change(other.id, change, agent, command()))
          );

          const request = yield* asked;
          const shown = yield* pendingRequest(request);
          expect(shown.detail).toStartWith("You paused s1,");
          expect(shown.detail).toContain("so changing s2 asks you first.");
          expect(shown.grant?.rememberable).toBe(false);
          yield* answer(request, DENY);
          expect((yield* Fiber.join(denied))._tag).toBe("NotGranted");
          expect(yield* stored(other.id)).toEqual(other);

          const allowed = yield* Effect.forkChild(
            schedules.change(other.id, change, agent, command())
          );

          yield* allow(yield* asked);
          expect(yield* Fiber.join(allowed)).toMatchObject(change);
        }),
      ALWAYS
    ));

test("while the user's pause stands, an agent can't reopen a done Schedule unasked", () => {
  const f = fixture();

  return withSchedule(
    (id) =>
      Effect.gen(function* () {
        const schedules = yield* Schedules;

        const other = yield* another(id, {
          rule: cron("0 * * * *"),
          endsAt: "2026-12-10T16:30:00.000Z",
        });

        yield* schedules.pause(id, userActor, command());
        yield* endTurn(f.driver, AGENT);
        // Its only firing is the Turn the agent then asks from.
        yield* setTime(f, DUE);
        yield* waitForModel((m) => m.schedules?.schedules.get(other.id)?.state === "done");

        const reopening = yield* Effect.forkChild(
          Effect.flip(schedules.change(other.id, { endsAt: null }, agent, command()))
        );

        yield* answer(yield* asked, DENY);
        expect((yield* Fiber.join(reopening))._tag).toBe("NotGranted");
        expect((yield* stored(other.id))?.state).toBe("done");

        const allowed = yield* Effect.forkChild(
          schedules.change(other.id, { endsAt: null }, agent, command())
        );

        yield* allow(yield* asked);
        expect((yield* Fiber.join(allowed)).state).toBe("active");
      }),
    ALWAYS,
    ScheduleAuthorityPolicy.layer,
    f
  );
});

test("the user's pause adds no Approval to changes and actions that can't replace the Schedule", () =>
  withSchedule(
    (id) =>
      Effect.gen(function* () {
        const schedules = yield* Schedules;
        const other = yield* another(id);
        yield* schedules.pause(id, userActor, command());
        const act = (edit: ScheduleChange) => schedules.change(other.id, edit, agent, command());

        yield* act({ message: OTHER, rule: other.rule, zone: other.zone, target: other.target });
        yield* act({ graceSeconds: 60, endsAt: "2027-01-01T00:00:00.000Z" });
        yield* schedules.pause(other.id, agent, command());
        yield* schedules.resume(other.id, agent, command());
        yield* schedules.runNow(other.id, agent, command());
        yield* schedules.change(other.id, { message: "From the user" }, userActor, command());

        // The paused one itself stays paused, whatever an agent makes of it.
        const own = yield* schedules.change(id, { message: OTHER }, agent, command());
        expect(own).toMatchObject({ state: "paused", pauseReason: "user", message: OTHER });

        yield* schedules.resume(id, userActor, command());
        expect((yield* act({ message: PAUSED })).message).toBe(PAUSED);
      }),
    ALWAYS
  ));

for (const action of ["create", "cancel", "change"] as const)
  test(`the user's pause between an agent's admitted ${action} and its commit still asks`, () => {
    let admitted: Effect.Effect<void> = Effect.void;

    const once = Effect.suspend(() => {
      const next = admitted;
      admitted = Effect.void;

      return next;
    });

    const policy = Layer.effect(
      ScheduleAuthorityPolicy,
      Effect.map(ScheduleAuthorityPolicy, (inner) =>
        ScheduleAuthorityPolicy.of({
          ...inner,
          admit: (...args) => Effect.tap(inner.admit(...args), () => once),
          authorize: (schedule, asking, by, options) =>
            Effect.tap(inner.authorize(schedule, asking, by, options), () =>
              by.kind === "user" ? Effect.void : once
            ),
        })
      )
    ).pipe(Layer.provide(ScheduleAuthorityPolicy.layer));

    return withSchedule(
      (id) =>
        Effect.gen(function* () {
          const schedules = yield* Schedules;
          const other = action === "change" ? yield* another(id) : null;
          const before = yield* held;
          admitted = Effect.orDie(schedules.pause(id, userActor, command()));

          const acting = yield* Effect.forkChild(
            other !== null
              ? Effect.flip(schedules.change(other.id, { message: PAUSED }, agent, command()))
              : action === "create"
                ? Effect.flip(recreate(id))
                : Effect.flip(schedules.cancel(id, agent, command()))
          );

          yield* answer(yield* asked, DENY);
          expect((yield* Fiber.join(acting))._tag).toBe("NotGranted");
          expect(yield* held).toBe(before);
          expect(yield* stored(id)).toMatchObject({ state: "paused", pauseReason: "user" });

          if (other !== null) expect((yield* stored(other.id))?.message).toBe(OTHER);
        }),
      ALWAYS,
      policy
    );
  });
