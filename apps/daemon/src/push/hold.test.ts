/**
 * ENG-495 through the real notifier and `HostPresence`: fakes only at the boundary (the
 * Host stream, read positions and the relay's wake).
 */
import { expect, test } from "bun:test";
import {
  type AgentSession,
  ApprovalDecision,
  AttemptId,
  ConstellationId,
  DomainEvent,
  type HostStreamItem,
  RequestId,
  type UserPresence,
} from "@polaris/protocol";
import type { PushMessage, PushRegistration } from "@polaris/protocol/relay";
import { Deferred, Effect, Layer, PubSub, Stream } from "effect";
import { RelayRoute } from "../linkedDevices/route.ts";
import type { PushTarget } from "../linkedDevices/store.ts";
import { HostPresence } from "../presence/index.ts";
import { OWNER, ShareNotifications } from "../shares/notifications.ts";
import type { StoredPush } from "../shares/store.ts";
import { hold } from "./hold.ts";
import { makePushNotifier, PushHostEvents } from "./notifier.ts";
import { patchSession } from "../store/model.ts";
import {
  type AttemptFailure,
  CONTINUE_BODY,
  emptyPlan,
  planItem,
  planSettled,
  type Push,
  SETTLE_MS,
} from "./plan.ts";
import {
  approvalRequested,
  event,
  notified,
  SESSION_ID,
  session,
  snapshot,
  synchronized,
  turnEnded,
} from "./push.testing.ts";

const unused = Effect.die("not used by the notifier");

// SAFETY: the notifier reads only `registration.automatic`; `wake` below never looks at it.
const target = { device: {}, registration: {} } as PushTarget;

const resolved = (requestId: string) =>
  event(
    DomainEvent.cases.ApprovalResolved.make({
      sessionId: SESSION_ID,
      requestId: RequestId.make(requestId),
      decision: ApprovalDecision.cases.Allow.make({ remember: false }),
      resolvedBy: "MacBook Pro",
    })
  );

const noop = () =>
  event(DomainEvent.cases.SessionPinned.make({ sessionId: SESSION_ID, pinnedAt: null }));

/** Controllable `HostPresence` for testing lease expiry without wall-clock sleeps. */
const controllablePresence = (leaseMs: number) => {
  const listeners = new Set<(present: boolean) => void>();
  let isPresent = false;

  const setPresent = (next: boolean) => {
    if (isPresent === next) return;
    isPresent = next;

    for (const listener of listeners) listener(isPresent);
  };

  const service = HostPresence.of({
    report: (_id: number, p: UserPresence) => {
      setPresent(p === "present");

      return p === "present" ? leaseMs : 0;
    },
    disconnect: () => setPresent(false),
    present: () => isPresent,
    lastPresentAt: () => null,
    watch: (listener) => {
      listeners.add(listener);

      return () => listeners.delete(listener);
    },
  });

  return { service, lapse: () => setPresent(false) };
};

/** Runs `body` with a notifier on a fake Host stream; `woken` lists what reached the relay. */
const withNotifier = (
  leaseMs: number,
  body: (input: {
    readonly feed: (item: HostStreamItem) => void;
    readonly drain: () => Effect.Effect<void>;
    readonly presence: HostPresence["Service"];
    readonly woken: ReadonlyArray<PushMessage>;
  }) => Effect.Effect<void>,
  options: {
    readonly listed?: AgentSession;
    readonly registration?: Partial<PushRegistration>;
    readonly failure?: AttemptFailure;
    readonly shared?: ShareNotifications["Service"];
    readonly presence?: HostPresence["Service"];
  } = {}
) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const events = yield* PubSub.unbounded<HostStreamItem>();
        const woken: Array<PushMessage> = [];
        const presence = options.presence ?? HostPresence.make({ leaseMs });
        let seen = 0;
        let pendingWakes = 0;

        const itemWaiters: Array<{
          readonly target: number;
          readonly done: Deferred.Deferred<void>;
        }> = [];

        const idleWaiters: Array<Deferred.Deferred<void>> = [];

        const notifySeen = () => {
          seen += 1;

          for (let i = itemWaiters.length - 1; i >= 0; i--) {
            if (seen >= itemWaiters[i]!.target) {
              Deferred.doneUnsafe(itemWaiters[i]!.done, Effect.void);
              itemWaiters.splice(i, 1);
            }
          }
        };

        const onPending = (next: number) => {
          pendingWakes = next;

          if (pendingWakes === 0) {
            for (const waiter of idleWaiters.splice(0)) Deferred.doneUnsafe(waiter, Effect.void);
          }
        };

        const route = RelayRoute.of({
          status: unused,
          linkInfo: unused,
          enable: () => unused,
          setUrl: () => unused,
          disable: unused,
          startLink: unused,
          awaitLink: () => unused,
          cancelLink: () => unused,
          add: () => unused,
          list: unused,
          watch: Stream.empty,
          unlink: () => unused,
          unlinkSelf: () => unused,
          registerPush: () => unused,
          unregisterPush: () => unused,
          pushTargets: () => [
            // SAFETY: as `target`; the notifier reads only the switches set here.
            { ...target, registration: options.registration ?? {} } as PushTarget,
          ],
          watchPush: () => () => {},
          registerLiveActivity: () => unused,
          unregisterLiveActivity: () => unused,
          liveTargets: () => [],
          watchLive: () => () => {},
          sendLive: () => false,
          host: { hostId: "host-1", hostName: "studio" },
          wake: (_, message) => Effect.sync(() => (woken.push(message), "sent" as const)),
          checkPush: () => Effect.die("not used by the notifier"),
          wakePeer: () => Effect.die("not used by the notifier"),
        });

        const subscribed = yield* Deferred.make<void>();

        yield* Layer.build(
          makePushNotifier({ onPending }).pipe(
            Layer.provide(
              Layer.mergeAll(
                Layer.succeed(PushHostEvents)({
                  subscribe: () =>
                    Stream.unwrap(
                      Effect.gen(function* () {
                        const sub = yield* PubSub.subscribe(events);
                        yield* Deferred.succeed(subscribed, undefined);

                        return Stream.concat(
                          Stream.make(snapshot(options.listed), synchronized()),
                          Stream.fromSubscription(sub)
                        ).pipe(Stream.tap(() => Effect.sync(notifySeen)));
                      })
                    ),
                  isDigestTurn: () => Effect.succeed(false),
                  attemptFailure: () => Effect.succeed(options.failure ?? null),
                }),
                Layer.succeed(RelayRoute)(route),
                Layer.succeed(HostPresence)(presence),
                options.shared === undefined
                  ? Layer.empty
                  : Layer.succeed(ShareNotifications)(options.shared)
              )
            )
          )
        );

        yield* Deferred.await(subscribed);

        const feed = (item: HostStreamItem) => Effect.runSync(PubSub.publish(events, item));

        // Pulls two no-ops through the ordered stream so every prior onItem has finished,
        // then waits until every forked wakeOwner / fanOut / route.wake fiber completes.
        const drain = () =>
          Effect.gen(function* () {
            const done = yield* Deferred.make<void>();
            itemWaiters.push({ target: seen + 2, done });
            feed(noop());
            feed(noop());
            yield* Deferred.await(done);

            while (pendingWakes > 0) {
              const idle = yield* Deferred.make<void>();
              idleWaiters.push(idle);

              if (pendingWakes === 0) break;
              yield* Deferred.await(idle);
            }
          });

        // Ensure snapshot + synchronized have both been folded before the test body starts.
        yield* drain();

        yield* body({ feed, drain, presence, woken });
      })
    )
  );

const requestIds = (woken: ReadonlyArray<PushMessage>) => woken.map((m) => m.requestId);

test("while the user is present a Needs You is held, and goes out when they are away", () =>
  withNotifier(60_000, ({ feed, drain, presence, woken }) =>
    Effect.gen(function* () {
      presence.report(1, "present");
      feed(approvalRequested("r1"));
      yield* drain();
      expect(woken).toEqual([]);

      presence.report(1, "away");
      yield* drain();
      expect(requestIds(woken)).toEqual(["r1"]);
    })
  ));

test("a request answered at the Mac while held never pushes", () =>
  withNotifier(60_000, ({ feed, drain, presence, woken }) =>
    Effect.gen(function* () {
      presence.report(1, "present");
      feed(approvalRequested("r1"));
      feed(approvalRequested("r2"));
      feed(resolved("r1"));
      yield* drain();
      presence.report(1, "away");
      yield* drain();
      expect(requestIds(woken)).toEqual(["r2"]);
    })
  ));

test("a lapsed lease sends what was held, with no away report", () => {
  const controlled = controllablePresence(150);

  return withNotifier(
    150,
    ({ feed, drain, presence, woken }) =>
      Effect.gen(function* () {
        presence.report(1, "present");
        feed(approvalRequested("r1"));
        yield* drain();
        expect(woken).toEqual([]);
        controlled.lapse();
        yield* drain();
        expect(requestIds(woken)).toEqual(["r1"]);
      }),
    { presence: controlled.service }
  );
});

test("a notification while present reaches the phone neither then nor once the user is away", () =>
  withNotifier(60_000, ({ feed, drain, presence, woken }) =>
    Effect.gen(function* () {
      presence.report(1, "present");
      feed(notified("n1", false));
      yield* drain();
      presence.report(1, "away");
      feed(notified("n2", false));
      yield* drain();
      // Only n2, sent once away; n1 isn't held for later.
      expect(woken.map((m) => m.kind)).toEqual(["notify"]);
    })
  ));

test("with two Desktop Apps the Host stays quiet until both are away", () =>
  withNotifier(60_000, ({ feed, drain, presence, woken }) =>
    Effect.gen(function* () {
      presence.report(1, "present");
      presence.report(2, "present");
      feed(approvalRequested("r1"));
      yield* drain();
      presence.report(1, "away");
      yield* drain();
      expect(woken).toEqual([]);
      presence.disconnect(2);
      yield* drain();
      expect(requestIds(woken)).toEqual(["r1"]);
    })
  ));

// ENG-500: recovery withdrew the request; what still needs the user is Continue.
const waiting = patchSession(session, { state: "needs-you" });

const stateChanged = (state: AgentSession["state"]) =>
  event(DomainEvent.cases.SessionStateChanged.make({ sessionId: SESSION_ID, state, reason: null }));

test("after a restart, a session waiting on Continue is held and goes out when the user leaves", () =>
  withNotifier(
    60_000,
    ({ drain, presence, woken }) =>
      Effect.gen(function* () {
        presence.report(1, "present");
        presence.report(1, "away");
        yield* drain();
        expect(woken.map(({ kind, requestId, body }) => ({ kind, requestId, body }))).toEqual([
          { kind: "needs-you", requestId: null, body: CONTINUE_BODY },
        ]);
      }),
    { listed: waiting }
  ));

test("a held Continue never pushes once the session leaves Needs You at the Mac", () =>
  withNotifier(
    60_000,
    ({ feed, drain, presence, woken }) =>
      Effect.gen(function* () {
        presence.report(1, "present");
        feed(stateChanged("starting"));
        yield* drain();
        presence.report(1, "away");
        yield* drain();
        expect(woken).toEqual([]);
      }),
    { listed: waiting }
  ));

const failure: AttemptFailure = {
  constellationId: "c1",
  constellation: "Push burn-down",
  leadSessionId: SESSION_ID,
  taskId: "X21",
  reason: "The Harness exited",
};

const settledFailed = event(
  DomainEvent.cases.AttemptSettled.make({
    constellationId: ConstellationId.make("c1"),
    revision: 3,
    attemptId: AttemptId.make("a1"),
    attemptRevision: 2,
    outcome: "failed",
    reason: "The Harness exited",
  })
);

test("a Constellation's failed Attempt pushes, opening the Constellation", () =>
  withNotifier(
    60_000,
    ({ feed, drain, woken }) =>
      Effect.gen(function* () {
        feed(settledFailed);
        yield* drain();
        expect(
          woken.map(({ kind, title, body, constellationId }) => ({
            kind,
            title,
            body,
            constellationId,
          }))
        ).toEqual([
          {
            kind: "notify",
            title: "X21 failed",
            body: "The Harness exited",
            constellationId: "c1",
          },
        ]);
      }),
    { failure }
  ));

test("a device that turned this Host off gets no pushes from it: Needs You, finished Turns or failures", () =>
  withNotifier(
    60_000,
    ({ feed, drain, woken }) =>
      Effect.gen(function* () {
        feed(approvalRequested("r1"));
        feed(notified("n1", false));
        feed(settledFailed);
        yield* drain();
        expect(woken).toEqual([]);
      }),
    { failure, registration: { notifications: false } }
  ));

const host = { hostId: "host-1", hostName: "studio" };

/** A finished Turn, an agent's notification and a Needs You, as the plan pushes them. */
const planned = (): ReadonlyArray<Push> => {
  let state = emptyPlan;
  const pushes: Array<Push> = [];

  for (const item of [
    snapshot(),
    synchronized(),
    notified("n1", false),
    turnEnded("t1", "All green"),
    approvalRequested("r1"),
  ]) {
    const next = planItem(state, item, { ...host, now: 1_000 });
    state = next.state;
    pushes.push(...next.send);
  }

  return [...pushes, ...planSettled(state, { ...host, now: 1_000 + SETTLE_MS }).send];
};

// ENG-524: the Desktop App showed these as banners; on away they'd arrive as a burst.
test("only a Needs You is held: finished Turns and notifications at the Mac never reach the phone", () => {
  expect(planned().map(({ message }) => message.kind)).toEqual([
    "notify",
    "needs-you",
    "turn-ended",
  ]);
  expect(hold([], planned()).map(({ message }) => message.requestId)).toEqual(["r1"]);
});

/** One Contributor's phone on the session; `mutedBy` muted it. `teammate` lists what reached it. */
const sharedWith = (mutedBy: ReadonlyArray<string>) => {
  const teammate: Array<PushMessage> = [];
  // SAFETY: the notifier passes the target back to `wake`, which only records the message.
  const phone = {} as StoredPush;

  const shared = ShareNotifications.of({
    register: () => unused,
    unregister: () => unused,
    setMuted: () => unused,
    touchOf: (sessionId) => Effect.succeed({ sessionId, constellationId: null }),
    muted: (person) => mutedBy.includes(person),
    teammatesFor: () => [phone],
    wake: (_, message) => Effect.sync(() => (teammate.push(message), "sent" as const)),
    registered: () => 1,
    watch: () => () => {},
  });

  return { teammate, shared };
};

test("a Contributor's phone hears of a Needs You at once while the owner sits at the Mac, and of nothing else", async () => {
  const { teammate, shared } = sharedWith([]);

  await withNotifier(
    60_000,
    ({ feed, drain, presence, woken }) =>
      Effect.gen(function* () {
        presence.report(1, "present");
        feed(notified("n1", false));
        // A Secret Request is the owner's: the Teammate never hears of it.
        feed(approvalRequested("secret1", "secret"));
        feed(approvalRequested("r1"));
        yield* drain();
        expect(requestIds(teammate)).toEqual(["r1"]);
        expect(woken).toEqual([]);

        presence.report(1, "away");
        yield* drain();
        expect(requestIds(woken)).toEqual(["secret1", "r1"]);
        expect(requestIds(teammate)).toEqual(["r1"]);
      }),
    { shared }
  );
});

test("the owner's mute keeps the session's pushes off the owner's devices, not the Teammate's", async () => {
  const { teammate, shared } = sharedWith([OWNER]);

  await withNotifier(
    60_000,
    ({ feed, drain, woken }) =>
      Effect.gen(function* () {
        feed(notified("n1", false));
        feed(approvalRequested("r1"));
        yield* drain();
        expect(woken).toEqual([]);
        expect(requestIds(teammate)).toEqual(["r1"]);
      }),
    { shared }
  );
});
