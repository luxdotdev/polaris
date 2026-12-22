import { choice, expect, host, test } from "@anomaly/tear/mbt";
import { EffectStepScheduler } from "@polaris/protocol/tear-effect";
import { Deferred, Effect, Fiber } from "effect";
import { cacheDaemonBuild } from "./lazyBuild.ts";

type Round = { waiters: number; cancel: boolean; reject: boolean };

type Reply = { before: number; builds: number; results: string[]; later: string };

const run = ({ waiters, cancel, reject }: Round) =>
  Effect.gen(function* () {
    let builds = 0;
    const entered = yield* Deferred.make<void>();
    const unblock = yield* Deferred.make<void>();

    const load = yield* cacheDaemonBuild(
      Effect.gen(function* () {
        builds++;
        yield* Deferred.succeed(entered, undefined);
        yield* Deferred.await(unblock);

        return reject ? yield* Effect.fail("missing") : "loaded";
      })
    );

    const before = builds;

    const request = Effect.match(load, {
      onFailure: (error) => error,
      onSuccess: (value) => value,
    });

    const first = yield* Effect.forkChild(request);
    yield* Deferred.await(entered);

    const waiting = yield* Effect.forEach(Array.from({ length: waiters }), () =>
      Effect.forkChild(request)
    );

    if (cancel) first.interruptUnsafe();
    yield* Deferred.succeed(unblock, undefined);
    const results = yield* Effect.forEach(waiting, Fiber.join);
    const later = yield* request;

    return { before, builds, results, later };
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
      [false, true].flatMap((cancel) =>
        [false, true].map((reject) => choice({ waiters, cancel, reject }))
      )
    ),
  act: (w, round) => {
    w.hosts.daemon.send(round);
  },
  reply(_w, sent, raw) {
    // SAFETY: the Daemon host's act resolves with a Reply.
    const reply = raw as Reply;
    const expected = sent.action.reject ? "missing" : "loaded";

    expect(reply.before, "no-build-before-use").toEqual(0);
    expect(reply.builds, "one-build-even-if-first-call-cancels").toEqual(1);
    expect(reply.results, "all-waiters-receive-the-exit").toEqual(
      Array.from({ length: sent.action.waiters }, () => expected)
    );
    expect(reply.later, "later-call-reuses-the-exit").toEqual(expected);
  },
});
