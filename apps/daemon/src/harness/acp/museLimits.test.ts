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
    prompts: [
      { steps: [] },
      { steps: [] },
      quota,
      quota,
      {
        steps: [],
        error: { code: -32603, message: "API error 429: Too many requests" },
      },
    ],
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

            yield* TestClock.adjust(299_999);
            fake.setUsed(25);
            yield* turn("fresh");
            yield* Effect.promise(() => Bun.sleep(45));
            expect(yield* Queue.size(reports)).toBe(0);

            yield* TestClock.adjust(1);
            fake.setUsed(30);
            yield* turn("stale");
            expect(yield* next).toMatchObject({ usedPercent: 30 });

            fake.setUsed(107);
            const failedTurn = yield* turn("quota");

            expect(failedTurn).toMatchObject({ value: { status: "failed" } });
            expect(yield* next).toMatchObject({ usedPercent: 100, status: "reached" });

            yield* TestClock.adjust(59_999);
            yield* turn("repeat quota");
            yield* TestClock.adjust(1);
            yield* turn("non-quota 429");
            yield* Effect.promise(() => Bun.sleep(45));
            expect(yield* Queue.size(reports)).toBe(0);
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
