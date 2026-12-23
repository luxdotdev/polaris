/** Live smoke, opt in with POLARIS_E2E_FX=1 on a Host with a signed-in fx. */
import { afterAll, expect, test } from "bun:test";
import { join } from "node:path";
import { SessionId, TurnId, TurnItem } from "@polaris/protocol";
import { Effect, Stream } from "effect";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { harnessBinary } from "../availability/probe.ts";
import { HarnessEvent } from "../HarnessDriver.ts";
import { makeAcpDriver } from "./AcpDriver.ts";
import { FX } from "./harnesses.ts";
import { useCallerHome } from "./testing/callerHome.ts";

afterAll(useCallerHome());

const binary = harnessBinary("fx", process.env);

test.skipIf(process.env.POLARIS_E2E_FX !== "1" || binary === null)(
  "signed-in fx lists Models and runs a supervised Turn",
  async () => {
    const cwd = newTempDir("polaris-fx-e2e-", { short: true });

    try {
      const { probe, events } = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const driver = yield* makeAcpDriver({
              harness: FX,
              binaryPath: () => binary,
              listCwd: cwd,
              bridgeDir: join(cwd, "bridge"),
            });

            const probe = yield* driver.probe;

            if (driver.listModels === undefined) throw new Error("fx cannot list Models");
            const models = yield* driver.listModels;
            const model = models.find((candidate) => candidate.isDefault)?.id;

            if (model === undefined) throw new Error("fx did not list a default Model");

            const session = yield* driver.open({
              sessionId: SessionId.make("fx-smoke"),
              cwd,
              permissionMode: "supervised",
              model,
              effort: null,
              resumeCursor: null,
            });

            yield* session.sendTurn({
              turnId: TurnId.make("fx-smoke-turn"),
              prompt: "Reply with the single word pong. Do not call tools.",
              attachments: [],
              model,
              effort: null,
            });

            const events = yield* session.events.pipe(
              Stream.takeUntil(HarnessEvent.$is("TurnEnded")),
              Stream.runCollect
            );

            return { probe, events };
          })
        ).pipe(Effect.timeout("90 seconds"))
      );

      expect(probe.available).toBe(true);
      expect(events.find(HarnessEvent.$is("TurnEnded"))).toMatchObject({ status: "completed" });

      const replies = events
        .filter(HarnessEvent.$is("ItemCompleted"))
        .map((event) => event.item)
        .filter(TurnItem.guards.AssistantMessage);

      expect(replies.at(-1)?.text.trim().toLowerCase()).toMatch(/^pong[.!]?$/);
    } finally {
      removeTempDir(cwd);
    }
  },
  100_000
);
