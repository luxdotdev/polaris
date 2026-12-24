/** The user-only relays over a Host that allows this Desktop App after it connected (ENG-1032). */
import { test } from "bun:test";
import {
  ClientSettingsRpcs,
  decideUserAccess,
  gateUserRpcs,
  INSPECTION_CAPABILITY,
  InspectionRpcs,
  UserAccessGate,
  UserAccessRpcs,
  type UserAccessStanding,
  UserAccessState,
} from "@polaris/protocol";
import { Deferred, Effect, Fiber, Layer, Stream, SubscriptionRef } from "effect";
import { RpcTest } from "effect/rpc";
import { TestClock } from "effect/testing";
import { createClientSettingsBridge } from "./clientSettings.ts";
import { inspectionRelay } from "./inspectionRelay.ts";

const Rpcs = gateUserRpcs(
  UserAccessRpcs.omit("userAccess.allow", "userAccess.deny", "userAccess.revoke")
    .merge(
      ClientSettingsRpcs.omit(
        "clientSettings.list",
        "clientSettings.describe",
        "clientSettings.get",
        "clientSettings.set"
      )
    )
    .merge(InspectionRpcs)
);

/** A connection to a Host that refuses user-only RPCs until `standing` is held, counting open relays. */
const connect = Effect.fnUntraced(function* (
  first: UserAccessStanding,
  capabilities: ReadonlyArray<string>,
  /** How many times the access watch fails before it answers, the connection staying up. */
  failures: number
) {
  let failing = failures;

  const standing = yield* SubscriptionRef.make(first);
  const open = yield* SubscriptionRef.make(0);
  const asked = yield* Deferred.make<void>();

  const registration = Stream.callback<never>(() =>
    Effect.acquireRelease(
      SubscriptionRef.update(open, (n) => n + 1),
      () => SubscriptionRef.update(open, (n) => n - 1)
    )
  );

  const handlers = Rpcs.toLayer({
    "userAccess.watch": () =>
      Stream.suspend(() =>
        failing-- > 0
          ? Stream.fromEffectDrain(
              Effect.andThen(Deferred.succeed(asked, undefined), Effect.die("watch broke"))
            )
          : SubscriptionRef.changes(standing)
      ).pipe(
        Stream.tap(() => Deferred.succeed(asked, undefined)),
        Stream.map(
          (now) => new UserAccessState({ standing: now, code: null, enrolled: [], requests: [] })
        )
      ),
    "clientSettings.connect": () => registration,
    "clientSettings.publish": () => Effect.void,
    "clientSettings.complete": () => Effect.void,
    "inspection.watch": () => registration,
    "inspection.respond": () => Effect.void,
  });

  const gate = UserAccessGate.of((effect, { rpc }) =>
    Effect.gen(function* () {
      const held = (yield* SubscriptionRef.get(standing)) === "held";
      const refusal = decideUserAccess(rpc._tag, null, held);

      if (refusal === null) return yield* effect;
      yield* Deferred.succeed(asked, undefined);

      return yield* Effect.fail(refusal);
    })
  );

  const client = yield* RpcTest.makeClient(Rpcs).pipe(
    Effect.provide(Layer.merge(handlers, Layer.succeed(UserAccessGate, gate)))
  );

  return {
    sessions: Stream.concat(Stream.succeed({ capabilities, client }), Stream.never),
    standing: (next: UserAccessStanding) => SubscriptionRef.set(standing, next),
    registered: (n: number) =>
      SubscriptionRef.changes(open).pipe(
        Stream.filter((now) => now === n),
        Stream.runHead,
        Effect.timeout("4 seconds")
      ),
    /** The relay was refused, or asked for this connection's standing. */
    asked: Deferred.await(asked),
  };
});

type Sessions = Effect.Success<ReturnType<typeof connect>>["sessions"];

const settings = createClientSettingsBridge({
  get: () => ({}),
  apply: () => undefined,
  publish: () => undefined,
});

const inspection = inspectionRelay(() => Effect.succeed({ capturedAt: 0, windows: [] }));

const RELAYS = [
  ["clientSettings.connect", (sessions: Sessions) => settings.watch("pi", sessions)],
  ["inspection.watch", (sessions: Sessions) => inspection(sessions)],
] as const;

const CAPABILITIES = ["client-settings", INSPECTION_CAPABILITY];

test.each(RELAYS)(
  "%s registers on the same connection once the user allows this app, and again after a revoke",
  (_, serve) =>
    Effect.gen(function* () {
      const host = yield* connect("waiting", [...CAPABILITIES, "user-access.enrolment"], 0);
      yield* Effect.forkScoped(serve(host.sessions));
      yield* host.asked;
      yield* host.standing("held");
      yield* host.registered(1);
      yield* host.standing("none");
      yield* host.registered(0);
      yield* host.standing("held");
      yield* host.registered(1);
    }).pipe(Effect.scoped, Effect.runPromise)
);

test.each(RELAYS)("%s registers at once on a Daemon that enrols no apps", (_, serve) =>
  Effect.gen(function* () {
    const host = yield* connect("held", CAPABILITIES, 0);
    yield* Effect.forkScoped(serve(host.sessions));
    yield* host.registered(1);
  }).pipe(Effect.scoped, Effect.runPromise)
);

test.each(RELAYS)(
  "%s registers after the access watch fails on a connection that stays up",
  (_, serve) =>
    Effect.gen(function* () {
      const host = yield* connect("held", [...CAPABILITIES, "user-access.enrolment"], 2);
      yield* Effect.forkScoped(serve(host.sessions));
      yield* host.asked;
      const registered = yield* Effect.forkScoped(host.registered(1));
      // The first two waits of the backoff.
      yield* TestClock.adjust("1 second");
      yield* TestClock.adjust("2 seconds");
      yield* Fiber.join(registered);
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer()), Effect.runPromise)
);
