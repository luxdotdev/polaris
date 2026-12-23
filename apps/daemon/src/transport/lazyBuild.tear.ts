import { choice, expect, host, test } from "@anomaly/tear/mbt";
import { EffectStepScheduler } from "@polaris/protocol/tear-effect";
import { Deferred, Effect, Exit, Fiber, Scope } from "effect";
import { cacheScopedBuild } from "./lazyBuild.ts";

/** `failures` builds fail before one succeeds, by a typed error or a defect. */
type Round = { waiters: number; cancel: boolean; failures: number; defect: boolean };

type Reply = {
  before: number;
  firstWave: number;
  builds: number;
  mostAtOnce: number;
  openAfterFailures: number;
  results: string[];
  later: string;
  closed: number;
};

const run = ({ waiters, cancel, failures, defect }: Round) =>
  Effect.gen(function* () {
    let builds = 0;
    let running = 0;
    let mostAtOnce = 0;
    let open = 0;
    const entered = yield* Deferred.make<void>();
    const unblock = yield* Deferred.make<void>();
    const daemon = yield* Scope.make();

    const load = yield* cacheScopedBuild(daemon, (attempt) =>
      Effect.gen(function* () {
        const build = ++builds;
        mostAtOnce = Math.max(mostAtOnce, ++running);
        open++;
        yield* Scope.addFinalizer(
          attempt,
          Effect.sync(() => open--)
        );
        yield* Deferred.succeed(entered, undefined);
        yield* Deferred.await(unblock);
        yield* Effect.yieldNow;
        running--;

        if (build > failures) return "loaded";

        return yield* defect ? Effect.die("missing") : Effect.fail("missing");
      })
    );

    const before = builds;
    const once = Effect.map(Effect.exit(load), (exit) => (Exit.isSuccess(exit) ? exit.value : ""));

    // Each failure a caller sees is a different build, so it needs at most one try more.
    const retrying = Effect.gen(function* () {
      for (let tries = 0; tries < failures; tries++) if ((yield* once) !== "") return "loaded";

      return yield* once;
    });

    const first = yield* Effect.forkChild(retrying);
    yield* Deferred.await(entered);

    const waiting = yield* Effect.forEach(Array.from({ length: waiters }), () =>
      Effect.forkChild(retrying)
    );

    const firstWave = builds;

    if (cancel) first.interruptUnsafe();
    yield* Deferred.succeed(unblock, undefined);
    const results = yield* Effect.forEach(waiting, Fiber.join);
    yield* Fiber.await(first);
    const later = yield* once;
    const openAfterFailures = open;
    yield* Scope.close(daemon, Exit.void);

    return {
      before,
      firstWave,
      builds,
      mostAtOnce,
      openAfterFailures,
      results,
      later,
      closed: open,
    };
  });

const daemon = host<EffectStepScheduler, Round, Reply, null>({
  open: () => new EffectStepScheduler(),
  scheduler: (s) => s,
  act: (s, round) => s.runNow(run(round)),
  observe: () => null,
});

export default test<Round, null, { daemon: typeof daemon }>({
  id: "daemon-lazy-build",
  maxSteps: 3,
  hosts: { daemon },
  state: () => null,
  choices: () =>
    [1, 3].flatMap((waiters) =>
      [false, true].flatMap((cancel) => [
        choice({ waiters, cancel, failures: 0, defect: false }),
        ...[1, 2].flatMap((failures) =>
          [false, true].map((defect) => choice({ waiters, cancel, failures, defect }))
        ),
      ])
    ),
  act: (w, round) => {
    w.hosts.daemon.send(round);
  },
  reply(_w, sent, raw) {
    // SAFETY: the Daemon host's act resolves with a Reply.
    const reply = raw as Reply;
    const { waiters, failures } = sent.action;

    expect(reply.before, "no-build-before-use").toEqual(0);
    expect(reply.firstWave, "concurrent-callers-share-a-build").toEqual(1);
    expect(reply.mostAtOnce, "one-build-at-a-time").toEqual(1);
    expect(reply.results, "every-caller-loads-once-a-build-succeeds").toEqual(
      Array.from({ length: waiters }, () => "loaded")
    );
    expect(reply.later, "later-call-reuses-the-value").toEqual("loaded");
    expect(reply.builds, "a-failure-is-built-again-and-a-success-is-kept").toEqual(failures + 1);
    expect(reply.openAfterFailures, "a-failed-attempt-releases-its-resources").toEqual(1);
    expect(reply.closed, "the-daemon-scope-closes-the-kept-build").toEqual(0);
  },
});
