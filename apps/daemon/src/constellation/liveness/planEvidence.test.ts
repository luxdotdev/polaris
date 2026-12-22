import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  AgentSession,
  PlanEvidence,
  PlanLimit,
  SessionId,
  namedPlanEvidence,
} from "@polaris/protocol";
import { Deferred, Effect, Layer, Result, Stream, Struct } from "effect";
import { claudeUsageSnapshot, emptyClaudeLimitContext } from "../../harness/limits/claude.ts";
import { PlanLimitReporter } from "../../harness/limits/PlanLimitReporter.ts";
import { PlanLimitSink } from "../../services.ts";
import { UsageIndexLive } from "../../usage/UsageIndex.ts";
import { readQuota, UsageIndex } from "../../usage/service.ts";
import { UsageSessions } from "../../usage/sessions.ts";
import { codexBarSnapshots } from "../../usage/sources/decode.ts";
import { fixtureHost } from "../../usage/testing.ts";
import { session } from "../delivery/testing.ts";
import { maxFiveHour, NOW, preflight, reachedUltraWeekly, ultraWeekly } from "./quota.testing.ts";
import { allowsSeat, decideSeatQuota } from "./seatQuota.ts";

const held = AgentSession.make(
  Struct.assign(session(SessionId.make("claude-hold"), "claude"), {
    model: "sonnet",
    state: "limited" as const,
    limitResetsAt: maxFiveHour.resetsAt,
    fiveHourLimitAt: maxFiveHour.observedAt,
  })
);

const legacy = AgentSession.make(
  Struct.assign(session(held.id, "claude"), {
    model: held.model,
    state: "limited" as const,
    limitResetsAt: held.limitResetsAt ?? null,
  })
);

const ultra = namedPlanEvidence(ultraWeekly)!;

const at = (seconds: string) => `2026-12-08T10:00:${seconds}.000Z`;

test.each([
  {
    scenario: "Ultra invalidates a five-hour-only hold and an old Max window",
    existing: held,
    plans: [ultra],
    limits: [maxFiveHour],
    allowed: true,
  },
  {
    scenario: "live weekly still binds after the five-hour hold is obsolete",
    existing: held,
    plans: [ultra],
    limits: [maxFiveHour, reachedUltraWeekly],
    allowed: false,
  },
  {
    scenario: "legacy (also mixed/explicit) hold still binds",
    existing: legacy,
    plans: [ultra],
    limits: [],
    allowed: false,
  },
  {
    scenario: "identical reset time is not provenance",
    existing: legacy,
    plans: [ultra],
    limits: [maxFiveHour],
    allowed: false,
  },
  {
    scenario: "an expired legacy hold no longer binds",
    existing: AgentSession.make(Struct.assign(legacy, { limitResetsAt: NOW })),
    plans: [ultra],
    limits: [],
    allowed: true,
  },
  {
    scenario: "older Ultra does not override the cause of a newer Max hold",
    existing: held,
    plans: [PlanEvidence.make({ ...ultra, observedAt: "2026-12-08T08:55:00.000Z" })],
    limits: [],
    allowed: false,
  },
  {
    scenario: "Ultra breaks a tie with Max",
    existing: held,
    plans: [ultra, PlanEvidence.make({ ...ultra, plan: "max" })],
    limits: [maxFiveHour],
    allowed: true,
  },
  {
    scenario: "newer Max wins even if the same window saw Ultra",
    existing: held,
    plans: [ultra, PlanEvidence.make({ ...ultra, plan: "max", observedAt: at("20") })],
    limits: [ultraWeekly],
    allowed: false,
  },
  {
    scenario: "another account's plan doesn't release the hold",
    existing: held,
    plans: [PlanEvidence.make({ ...ultra, account: "other" })],
    limits: [],
    allowed: false,
  },
  {
    scenario: "another provider's plan doesn't release the hold",
    existing: held,
    plans: [PlanEvidence.make({ ...ultra, provider: "codex" })],
    limits: [],
    allowed: false,
  },
])("$scenario", ({ existing, plans, limits, allowed }) => {
  expect(allowsSeat(decideSeatQuota(held, existing, { plans, limits }, Date.parse(NOW)))).toBe(
    allowed
  );
});

const usageAt = (host: ReturnType<typeof fixtureHost>, codexBarEnabled = true) =>
  UsageIndexLive({
    dbPath: join(host.root, "usage.sqlite"),
    env: host.env,
    codexBarSetting: Effect.succeed(codexBarEnabled),
  }).pipe(
    Layer.provide(
      Layer.succeed(UsageSessions)({
        current: Effect.succeed([]),
        history: Effect.succeed([]),
        activity: Stream.empty,
      })
    )
  );

const read = Effect.flatMap(UsageIndex, readQuota);

test("disabling CodexBar prunes its planless metric but keeps native plan evidence after reopening", async () => {
  const host = fixtureHost();

  try {
    const before = await Effect.runPromise(
      Effect.gen(function* () {
        const sink = yield* PlanLimitSink;
        yield* sink.report(maxFiveHour);
        yield* sink.reportSnapshot([ultraWeekly], { ...ultra, source: "harness" }, [ultra]);
        const reportedAt = "2026-12-08T10:10:00.000Z";

        const input = [
          {
            provider: "claude",
            usage: {
              updatedAt: reportedAt,
              primary: { windowMinutes: 10080, usedPercent: 21, resetsAt: ultraWeekly.resetsAt },
              secondary: { windowMinutes: null, usedPercent: 5, resetsAt: ultraWeekly.resetsAt },
            },
          },
        ];

        const snapshot = codexBarSnapshots(JSON.stringify(input), reportedAt)!.accounts[0]!;
        expect(snapshot.noFiveHour).toBeNull();
        expect(snapshot.limits.find(({ kind }) => kind === "weekly")?.plan).toBeNull();

        for (const row of snapshot.limits) yield* sink.report(row);

        return yield* read;
      }).pipe(Effect.provide(usageAt(host)))
    );

    expect(before.limits.find(({ kind }) => kind === "weekly")?.source).toBe("codexbar");
    const after = await Effect.runPromise(read.pipe(Effect.provide(usageAt(host, false))));
    expect(after.limits).toEqual([]);
    expect(after.plans).toEqual([ultra]);
    expect(Result.isSuccess(await preflight("S1-1", after.limits, held, after.plans))).toBe(true);
  } finally {
    host.cleanup();
  }
});

const decoded = (plan: string, time: string, onlyScoped: boolean) =>
  claudeUsageSnapshot(
    {
      subscription_type: plan,
      rate_limits_available: true,
      rate_limits: onlyScoped
        ? {
            five_hour: { utilization: 100, resets_at: maxFiveHour.resetsAt },
            model_scoped: [
              { display_name: "Opus", utilization: 20, resets_at: ultraWeekly.resetsAt },
            ],
          }
        : { seven_day: { utilization: 20, resets_at: ultraWeekly.resetsAt } },
    },
    time,
    emptyClaudeLimitContext()
  );

test("a repeated Ultra measurement still advances the independent named plan past an intervening Max", async () => {
  const host = fixtureHost();

  try {
    const maxPersisted = Deferred.makeUnsafe<void>();
    const markerPersisted = Deferred.makeUnsafe<void>();

    const observed = Layer.effect(
      PlanLimitSink,
      Effect.map(PlanLimitSink, (sink) => ({
        ...sink,
        reportSnapshot: (limits, noFiveHour, evidence) =>
          sink
            .reportSnapshot(limits, noFiveHour, evidence)
            .pipe(
              Effect.andThen(
                limits.some(({ scope }) => scope === "Opus")
                  ? Deferred.succeed(maxPersisted, undefined)
                  : limits.some(({ provider }) => provider === "codex")
                    ? Deferred.succeed(markerPersisted, undefined)
                    : Effect.void
              ),
              Effect.asVoid
            ),
      }))
    );

    await Effect.runPromise(
      Effect.gen(function* () {
        const reporter = yield* PlanLimitReporter;

        const report = ({ limits, noFiveHour, plan }: ReturnType<typeof decoded>) =>
          reporter.report(limits, noFiveHour, plan);

        report(decoded("ultra", at("00"), false));
        report(decoded("max", at("10"), true));
        const snapshot = yield* Effect.map(UsageIndex, readQuota);
        yield* Deferred.await(maxPersisted);
        const max = yield* snapshot;
        expect(
          Result.isFailure(
            yield* Effect.promise(() => preflight("S1-1", max.limits, held, max.plans))
          )
        ).toBe(true);
        report(decoded("ultra", at("20"), false));
        // A changed unrelated measurement is a FIFO barrier for the otherwise suppressed sample.
        reporter.report([
          PlanLimit.make({ ...ultraWeekly, provider: "codex", harness: "codex", plan: null }),
        ]);
        yield* Deferred.await(markerPersisted);
      }).pipe(
        Effect.provide(
          PlanLimitReporter.layer.pipe(Layer.provide(observed), Layer.provideMerge(usageAt(host)))
        )
      )
    );
    const after = await Effect.runPromise(read.pipe(Effect.provide(usageAt(host))));
    expect(
      after.limits.find(
        ({ provider, kind, scope }) => provider === "claude" && kind === "weekly" && scope === null
      )?.observedAt
    ).toBe(at("00"));
    expect(after.plans).toEqual([PlanEvidence.make({ ...ultra, observedAt: at("20") })]);
    expect(Result.isSuccess(await preflight("S1-1", after.limits, held, after.plans))).toBe(true);
  } finally {
    host.cleanup();
  }
});
