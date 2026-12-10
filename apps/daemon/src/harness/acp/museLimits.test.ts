import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { type PlanLimit, SessionId, TurnId } from "@polaris/protocol";
import { Effect, Queue, Stream } from "effect";
import { TestClock } from "effect/testing";
import { HarnessEvent } from "../HarnessDriver.ts";
import sample from "../limits/fixtures/muse-usage.json";
import { makeAcpDriver } from "./AcpDriver.ts";
import { MUSE } from "./harnesses.ts";
import { museLimitReader } from "./museLimits.ts";
import { fakeBinary } from "./testing/harness.ts";
import { scratchMuseConfig } from "./testing/museTrust.ts";

const quota = {
  steps: [],
  error: {
    code: -32603,
    message:
      "API error 429: Subscription quota exhausted. Your usage window resets at 2026-12-09T20:57:29Z",
  },
};

const fakeMuse = () => {
  const fake = fakeBinary({
    setup: {
      configOptions: [
        {
          id: "mode",
          category: "mode",
          name: "Mode",
          type: "select",
          currentValue: "onRequest",
          options: [{ value: "onRequest", name: "Auto" }],
        },
      ],
    },
    prompts: [{ steps: [] }, quota],
  });

  const config = scratchMuseConfig(fake.dir);
  config.trust(fake.dir);
  const allowance = join(fake.dir, "allowance.json");
  const script = join(fake.dir, "muse");
  writeFileSync(
    script,
    `#!/bin/sh
if [ "$*" = 'usage --json' ]; then
  [ "$MUSE_NO_AUTO_UPDATE:$MUSE_LOGIN" = '1:0' ] || exit 2
  exec /bin/cat '${allowance}'
fi
exec '${fake.binary}' "$@"
`,
    { mode: 0o700 }
  );

  const setUsed = (usedPercent: number) =>
    writeFileSync(
      allowance,
      JSON.stringify({
        ...sample,
        allowance: { ...sample.allowance, window: { ...sample.allowance.window, usedPercent } },
      })
    );

  return { ...fake, script, config, setUsed };
};

test.skipIf(process.platform === "win32")(
  "ACP Muse reports limits at open, after a stale Turn and on quota denial",
  async () => {
    const fake = fakeMuse();

    try {
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const reports = yield* Queue.unbounded<ReadonlyArray<PlanLimit>>();
            fake.setUsed(20);

            const driver = yield* makeAcpDriver({
              harness: MUSE,
              binaryPath: () => fake.script,
              planLimits: { report: (limits) => void Queue.offerUnsafe(reports, limits) },
            });

            const session = yield* driver.open({
              cwd: fake.dir,
              sessionId: SessionId.make("muse-usage"),
              resumeCursor: null,
              model: null,
              effort: null,
              permissionMode: "auto",
            });

            const turn = Effect.fnUntraced(function* (id: string) {
              yield* session.sendTurn({
                turnId: TurnId.make(id),
                prompt: id,
                attachments: [],
                model: null,
                effort: null,
              });

              return yield* Stream.runHead(
                session.events.pipe(Stream.filter(HarnessEvent.$is("TurnEnded")))
              );
            });

            const next = Effect.map(Queue.take(reports), (limits) =>
              limits.find((limit) => limit.kind === "five-hour")
            );

            expect(yield* next).toMatchObject({ usedPercent: 20 });

            yield* TestClock.adjust(300_000);
            fake.setUsed(30);
            yield* turn("stale");
            expect(yield* next).toMatchObject({ usedPercent: 30 });

            fake.setUsed(107);
            const failedTurn = yield* turn("quota");

            expect(failedTurn).toMatchObject({ value: { status: "failed" } });
            expect(yield* next).toMatchObject({ usedPercent: 100, status: "reached" });
          }).pipe(Effect.provide(TestClock.layer()))
        )
      );
    } finally {
      fake.config.restore();
      fake.remove();
    }
  },
  1800
);

const reader = Effect.fnUntraced(function* () {
  const starts: Array<string> = [];

  const limits = museLimitReader({ report: () => {} }, yield* Effect.scope, (path) =>
    Effect.sync(() => {
      starts.push(path);

      return { exitCode: 0, stdout: JSON.stringify(sample), stderr: "" };
    })
  );

  return { limits, starts };
});

test("Muse starts a quota refresh at 60 seconds but not at 59.999 seconds", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { limits, starts } = yield* reader();
        yield* limits.open("session-a");
        yield* limits.afterTurn("first-denial", quota.error.message);
        expect(starts).toEqual(["session-a", "first-denial"]);

        yield* TestClock.adjust(59_999);
        yield* limits.afterTurn("too-early", quota.error.message);
        expect(starts).toEqual(["session-a", "first-denial"]);

        yield* TestClock.adjust(1);
        yield* limits.afterTurn("generic-429", "API error 429: Too many requests");
        expect(starts).toEqual(["session-a", "first-denial"]);
        yield* limits.afterTurn("cooldown-ended", "api error 429:\nSUBSCRIPTION QUOTA EXHAUSTED");
        expect(starts).toEqual(["session-a", "first-denial", "cooldown-ended"]);
      }).pipe(Effect.provide(TestClock.layer()))
    )
  ));

test("a normal Muse Turn refreshes limits when the previous read is five minutes old", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { limits, starts } = yield* reader();
        yield* limits.open("session");
        yield* TestClock.adjust(299_999);
        yield* limits.afterTurn("fresh", null);
        expect(starts).toEqual(["session"]);

        yield* TestClock.adjust(1);
        yield* limits.afterTurn("stale", null);
        expect(starts).toEqual(["session", "stale"]);
      }).pipe(Effect.provide(TestClock.layer()))
    )
  ));

test("a genuine 429 Subscription quota exhausted error starts a refresh", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { limits, starts } = yield* reader();
        yield* limits.open("session");
        yield* limits.afterTurn(
          "genuine",
          "API error 429: retry later. Subscription quota exhausted"
        );
        expect(starts).toEqual(["session", "genuine"]);
      }).pipe(Effect.provide(TestClock.layer()))
    )
  ));

test("Muse classifies a 1 MiB repeated 'API error 429 ' diagnostic without a quota marker in under 50 ms", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { limits, starts } = yield* reader();
        yield* limits.open("session");
        const unit = "API error 429 ";
        const diagnostic = unit.repeat(Math.ceil((1024 * 1024) / unit.length));
        const start = performance.now();
        yield* limits.afterTurn("not-quota", diagnostic);
        expect(performance.now() - start).toBeLessThan(50);
        expect(starts).toEqual(["session"]);
      }).pipe(Effect.provide(TestClock.layer()))
    )
  ));
