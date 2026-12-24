import { choice, expect, host, test } from "@anomaly/tear/mbt";
import { EffectStepScheduler } from "@polaris/protocol/tear-effect";
import { Deferred, Effect, Scope } from "effect";
import { createProbeRuns, type ProbeReach } from "./Availability.ts";

/** Asks made at once, or each once the last one's probe is over, all within one interval. */
type Round = { asks: ReadonlyArray<ProbeReach>; wait: "first" | "done"; apart: boolean };

/** A report says which probe made it, and whether that probe's usage checks had run by then. */
type Report = { probe: number; usage: boolean };

type Reply = {
  mostAtOnce: number;
  probes: number;
  usageChecks: number;
  answers: ReadonlyArray<Report>;
  dueAfter: boolean;
};

const run = ({ asks, wait, apart }: Round) =>
  Effect.gen(function* () {
    let probes = 0;
    let running = 0;
    let mostAtOnce = 0;
    let usageChecks = 0;
    const settled: Array<Deferred.Deferred<void>> = [];
    let latest: Report = { probe: 0, usage: false };

    const runs = createProbeRuns<Report>({
      scope: yield* Scope.make(),
      intervalNs: 3_600_000_000_000n,
      cached: () => latest,
      probe: (own) =>
        Effect.gen(function* () {
          const probe = ++probes;
          const over = Deferred.makeUnsafe<void>();
          settled.push(over);
          mostAtOnce = Math.max(mostAtOnce, ++running);
          yield* Effect.yieldNow;
          latest = { probe, usage: false };
          yield* own.answer(latest);
          yield* Effect.yieldNow;

          if (!own.wantsUsage()) {
            running--;
            yield* Deferred.succeed(over, undefined);

            return latest;
          }

          usageChecks++;
          yield* Effect.yieldNow;
          latest = { probe, usage: true };
          running--;
          yield* Deferred.succeed(over, undefined);

          return latest;
        }),
    });

    const settle = Effect.suspend(() => Effect.forEach(settled, Deferred.await));

    const answers = yield* Effect.forEach(
      asks,
      (reach) =>
        Effect.tap(runs.ask(reach, reach === "local" ? "first" : wait), () =>
          apart ? settle : Effect.void
        ),
      { concurrency: apart ? 1 : "unbounded" }
    );

    // Settles what `first` left running.
    yield* settle;

    return { mostAtOnce, probes, usageChecks, answers, dueAfter: runs.usageDue() };
  });

const daemon = host<EffectStepScheduler, Round, Reply, null>({
  open: () => new EffectStepScheduler(),
  scheduler: (s) => s,
  act: (s, round) => s.runNow(run(round)),
  observe: () => null,
});

const ASKS: ReadonlyArray<ReadonlyArray<ProbeReach>> = [
  ["local"],
  ["usage"],
  ["local", "local", "local"],
  ["local", "usage"],
  ["usage", "local"],
  ["local", "usage", "local", "usage"],
];

export default test<Round, null, { daemon: typeof daemon }>({
  id: "daemon-harness-probe-runs",
  maxSteps: 3,
  hosts: { daemon },
  state: () => null,
  choices: () =>
    ASKS.flatMap((asks) =>
      (["first", "done"] as const).flatMap((wait) =>
        [false, true].map((apart) => choice({ asks, wait, apart }))
      )
    ),
  act: (w, round) => {
    w.hosts.daemon.send(round);
  },
  reply(_w, sent, raw) {
    // SAFETY: the Daemon host's act resolves with a Reply.
    const reply = raw as Reply;
    const { asks, wait } = sent.action;
    const wanted = asks.includes("usage");

    expect(reply.mostAtOnce, "one-probe-at-a-time").toEqual(1);
    expect(reply.usageChecks, "usage-is-checked-once-and-only-when-asked-for").toEqual(
      wanted ? 1 : 0
    );
    expect(reply.dueAfter, "a-report-without-usage-says-so").toEqual(!wanted);
    expect(reply.probes <= (wanted ? 2 : 1), "the-interval-holds").toEqual(true);

    for (const [index, answer] of reply.answers.entries()) {
      expect(answer.probe > 0, "every-ask-gets-a-probed-report").toEqual(true);

      if (
        asks[index] === "usage" &&
        wait === "done" &&
        asks.filter((a) => a === "usage").length < 2
      )
        expect(answer.usage, "a-full-ask-waits-for-usage").toEqual(true);
    }
  },
});
