import { expect, test } from "bun:test";
import {
  Command,
  DomainEvent,
  ScheduleTarget,
  type SessionId,
  type TurnId,
} from "@polaris/protocol";
import { Deferred, Effect, Latch } from "effect";
import { deliveryReceipt } from "../engine/scheduleDelivery.ts";
import { waitForModel } from "./events.testing.ts";
import { HarnessError, HarnessEvent } from "../harness/HarnessDriver.ts";
import { CommitResult, EventStore } from "../store/EventStore.ts";
import {
  crashAfter,
  DUE,
  fixture,
  type Fixture,
  history,
  NEXT,
  sent,
  setTime,
  START,
  withOpen,
} from "./handoff.testing.ts";
import {
  create,
  cron,
  daemon,
  dispatch,
  firedAt,
  registerWorkspace,
  NEW_SESSION,
  run,
  scheduleInput,
  startedBy,
} from "./live.testing.ts";

const rejected = (f: Fixture) =>
  withOpen(f, (options) =>
    f.driver.driver.open(options).pipe(
      Effect.map((session) => ({
        ...session,
        sendTurn: () =>
          new HarnessError({
            harness: "claude",
            message: "Input rejected before submission",
            notSubmitted: true,
          }),
      }))
    )
  );

const failedTurn = (events: readonly DomainEvent[]) =>
  events.some((event) => DomainEvent.guards.TurnEnded(event) && event.turn.status === "failed");

const due = Effect.fnUntraced(function* (f: Fixture) {
  yield* setTime(f, START);

  const input = scheduleInput(yield* registerWorkspace, {
    rule: cron("0 * * * *"),
    target: ScheduleTarget.cases.NewSession.make({
      start: { ...NEW_SESSION.start, harness: f.driver.driver.kind },
    }),
  });

  yield* create(input);
  yield* setTime(f, DUE);

  return input.scheduleId;
});

const receipt = (stage: "opening" | "delivered", turnId: TurnId) =>
  Effect.flatMap(EventStore, (store) =>
    store.hasCommandReceipt(deliveryReceipt(stage, turnId), "success")
  );

for (const first of ["settlement", "send result"] as const) {
  test(`a real notSubmitted send never writes delivered or settles Fired (${first} first)`, async () => {
    const f = fixture();
    const release = Latch.makeUnsafe(false);
    const archived = Deferred.makeUnsafe<SessionId>();

    const wrapStore = (store: EventStore["Service"]): EventStore["Service"] => ({
      ...store,
      commit: (options) =>
        store
          .commit(options)
          .pipe(
            Effect.tap((result) =>
              first === "settlement" &&
              CommitResult.$is("Committed")(result) &&
              failedTurn(result.envelopes.map((e) => e.event))
                ? release.await
                : Effect.void
            )
          ),
      hasCommandReceipt: (id, outcome) =>
        first === "send result" && id.startsWith("schedule:delivery:")
          ? release.await.pipe(Effect.andThen(store.hasCommandReceipt(id, outcome)))
          : store.hasCommandReceipt(id, outcome),
    });

    await run(
      daemon({
        ...rejected(f),
        fakes: {
          ...f.fakes,
          onArchived: (id) => Deferred.succeed(archived, id).pipe(Effect.asVoid),
        },
        wrapStore,
      }),
      Effect.gen(function* () {
        const id = yield* due(f);
        yield* waitForModel((m) =>
          [...m.sessions.values()].some((s) => s.turns[0]?.status === "failed")
        );
        const { session, turns } = (yield* startedBy(id))[0]!;
        const turnId = turns[0]!.id;

        if (first === "settlement") {
          yield* firedAt(id, DUE);
          yield* release.open;
        }

        // Archive's reactor runs on the same Engine lane, after sendPrompt and any receipt write.
        yield* dispatch(
          Command.cases.ArchiveSession.make({ sessionId: session.id, deleteMergedBranch: false })
        );
        expect(yield* Deferred.await(archived)).toBe(session.id);
        yield* release.open;
        const settled = yield* firedAt(id, DUE);
        expect(yield* receipt("opening", turnId)).toBe(true);
        expect(yield* receipt("delivered", turnId)).toBe(false);
        expect(settled).toMatchObject({
          pending: [],
          consecutiveFailures: 1,
          lastFiring: { outcome: { reason: "start" } },
        });
      }).pipe(Effect.ensuring(release.open))
    );
  });
}

// ENG-1578: the Turn's end was settled as a failed start while the send's receipt was being written.
test("a Turn that ends between its send and the receipt settles Fired, not as a failed start", async () => {
  const f = fixture();
  const sending = Deferred.makeUnsafe<void>();
  const looked = Latch.makeUnsafe(false);
  let ended = false;

  const wrapStore = (store: EventStore["Service"]): EventStore["Service"] => ({
    ...store,
    commit: (options) =>
      (options.commandId?.startsWith("schedule:delivery:delivered:") === true
        ? Deferred.succeed(sending, undefined).pipe(Effect.andThen(looked.await))
        : Effect.void
      ).pipe(
        Effect.andThen(store.commit(options)),
        Effect.tap((result) =>
          Effect.sync(() => {
            if (
              CommitResult.$is("Committed")(result) &&
              result.envelopes.some((e) => DomainEvent.guards.TurnEnded(e.event))
            )
              ended = true;
          })
        )
      ),
    // The settler looks up the started receipt last, so by then it has found no evidence.
    hasCommandReceipt: (id, outcome) =>
      store
        .hasCommandReceipt(id, outcome)
        .pipe(
          Effect.tap(() =>
            ended && id.startsWith("schedule:delivery:started:") ? looked.open : Effect.void
          )
        ),
  });

  await run(
    daemon({ ...f, wrapStore }),
    Effect.gen(function* () {
      const id = yield* due(f);
      yield* Deferred.await(sending);
      const { session, turns } = (yield* startedBy(id))[0]!;
      const turnId = turns[0]!.id;
      f.driver
        .latest(session.id)!
        .emit(HarnessEvent.TurnEnded({ turnId, status: "interrupted", error: null }));

      expect(yield* firedAt(id, DUE)).toMatchObject({
        pending: [],
        consecutiveFailures: 0,
        lastFiring: { outcome: { sessionId: session.id, turnId } },
      });
      expect(yield* history).toHaveLength(1);
    }).pipe(Effect.ensuring(looked.open))
  );
});

test("a restart after a committed terminal failure, before settlement, counts a failed start, not an interruption", async () => {
  const f = fixture();
  const crash = crashAfter(f, failedTurn);

  const id = await run(
    daemon({ ...rejected(f), wrapStore: crash.wrapStore }),
    Effect.gen(function* () {
      const id = yield* due(f);
      yield* crash.copied;

      return id;
    })
  );

  const back = crash.restart();
  await run(
    daemon(back),
    Effect.gen(function* () {
      const after = yield* firedAt(id, DUE);
      const [s] = yield* startedBy(id);
      expect(yield* receipt("opening", s!.turns[0]!.id)).toBe(true);
      expect(yield* receipt("delivered", s!.turns[0]!.id)).toBe(false);
      expect(after).toMatchObject({
        pending: [],
        consecutiveFailures: 1,
        lastFiring: { outcome: { reason: "start" } },
      });
      expect(back.driver.sessions).toEqual([]);
    })
  );
});

for (const reported of ["started", "completed"] as const) {
  test(`a ${reported} Turn with a lost send acknowledgement settles Fired on boot`, async () => {
    const f = fixture("opencode");

    const driver = withOpen(f, (options) =>
      f.driver.driver.open(options).pipe(
        Effect.map((session) => ({
          ...session,
          sendTurn: (input) =>
            session.sendTurn(input).pipe(
              Effect.andThen(
                Effect.sync(() => {
                  f.driver.latest(options.sessionId)!.emit(
                    reported === "started"
                      ? HarnessEvent.TurnStarted({ turnId: input.turnId, prompt: input.prompt })
                      : HarnessEvent.TurnEnded({
                          turnId: input.turnId,
                          status: "completed",
                          error: null,
                        })
                  );
                })
              ),
              Effect.andThen(Effect.never)
            ),
        }))
      )
    );

    const crash = crashAfter(f, (events, commandId) =>
      reported === "started"
        ? commandId?.startsWith("schedule:delivery:started:") === true
        : events.some((e) => DomainEvent.guards.TurnEnded(e) && e.turn.status === "completed")
    );

    const id = await run(
      daemon({ ...driver, wrapStore: crash.wrapStore }),
      Effect.gen(function* () {
        const id = yield* due(f);
        yield* crash.copied;

        return id;
      })
    );

    const back = crash.restart();
    await run(
      daemon(back),
      Effect.gen(function* () {
        const settled = yield* firedAt(id, DUE);
        const session = (yield* startedBy(id))[0]!;
        const turnId = session.turns[0]!.id;
        expect(yield* receipt("delivered", turnId)).toBe(false);
        expect(settled.lastFiring?.outcome).toMatchObject({
          sessionId: session.session.id,
          turnId,
        });
        expect(back.driver.sessions).toEqual([]);
        expect(yield* history).toHaveLength(1);
      })
    );
  });
}

for (const stage of ["opening", "delivered"] as const) {
  test(`a restart at the real ${stage} receipt settles once without opening the Harness again`, async () => {
    const f = fixture();

    const crash = crashAfter(
      f,
      (_events, commandId) => commandId?.startsWith(`schedule:delivery:${stage}:`) === true
    );

    const id = await run(
      daemon({ ...f, wrapStore: crash.wrapStore }),
      Effect.gen(function* () {
        const id = yield* due(f);
        yield* crash.copied;

        return id;
      })
    );

    const back = crash.restart();
    await run(
      daemon(back),
      Effect.gen(function* () {
        const after = yield* firedAt(id, DUE);
        const [s] = yield* startedBy(id);
        const turnId = s!.turns[0]!.id;
        expect(yield* receipt("opening", turnId)).toBe(true);
        expect(yield* receipt("delivered", turnId)).toBe(stage === "delivered");
        expect(after).toMatchObject({ pending: [], nextFiringAt: NEXT, consecutiveFailures: 0 });
        expect(after.lastFiring?.outcome).toMatchObject(
          stage === "delivered" ? { sessionId: s!.session.id, turnId } : { reason: "interrupted" }
        );
        expect(sent(back, "Check the nightly build")).toBe(0);
        expect(yield* history).toHaveLength(1);
      })
    );
  });
}
