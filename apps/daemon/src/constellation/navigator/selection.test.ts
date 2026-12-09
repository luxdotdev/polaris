import { expect, test } from "bun:test";
import {
  AgentSession,
  HarnessAvailability,
  HostHarnesses,
  Model,
  SessionId,
} from "@polaris/protocol";
import { Effect, Fiber, Stream, Struct } from "effect";
import { TestClock } from "effect/testing";
import { AT } from "../../engine/constellation.testing.ts";
import { makeFakeDriver } from "../../engine/testing.ts";
import { Availability } from "../../harness/availability/Availability.ts";
import { makeClaudeDriver } from "../../harness/claude/ClaudeDriver.ts";
import { FakeClaude } from "../../harness/claude/fakeClaude.ts";
import type { HarnessDriver } from "../../harness/HarnessDriver.ts";
import { HarnessRegistry } from "../../services.ts";
import { session } from "../delivery/testing.ts";
import { selectLeadSeat } from "./selection.ts";

const navigator = AgentSession.make(
  Struct.assign(session(SessionId.make("navigator"), "codex"), {
    model: "gpt-5.3-codex",
    permissionMode: "auto" as const,
  })
);

const readyClaude = Availability.of({
  get: () =>
    Effect.succeed(
      HostHarnesses.make({
        checkedAt: AT,
        harnesses: [
          HarnessAvailability.make({
            harness: "claude",
            status: "ready",
            version: null,
            minVersion: "0.0.0",
            olderThanTested: null,
            signInKind: null,
            detail: null,
            signInArgv: null,
            permissionModes: ["auto"],
          }),
        ],
      })
    ),
  changes: Stream.empty,
});

const registry = (codex: HarnessDriver, claude?: HarnessDriver) =>
  HarnessRegistry.of({
    get: (kind) => Effect.succeed(kind === "claude" && claude !== undefined ? claude : codex),
    all: Effect.succeed(claude === undefined ? [codex] : [codex, claude]),
  });

test.each([false, true])(
  "a ready Claude whose default refuses auto is selected only with a compatible Model (available: %s)",
  async (hasSonnet) => {
    const fake = new FakeClaude();
    fake.modelInfos = [
      { value: "default", displayName: "Default", description: "", supportsAutoMode: false },
      ...(hasSonnet
        ? [{ value: "sonnet", displayName: "Sonnet", description: "", supportsAutoMode: true }]
        : []),
    ];

    const driver = makeClaudeDriver({
      query: fake.query,
      claudePath: () => "/opt/bin/claude",
      stagingDir: "/tmp/polaris-staging",
    });

    const selected = await Effect.runPromise(
      selectLeadSeat(
        { availability: readyClaude, registry: registry(makeFakeDriver("codex").driver, driver) },
        navigator,
        undefined,
        undefined
      )
    );

    if (hasSonnet) expect(selected).toMatchObject({ harness: "claude", model: "sonnet" });
    else expect(selected).toBeNull();
  }
);

test("the Codex Navigator's base Model does not hide the Spark variant from the Lead", async () => {
  const codex = {
    ...makeFakeDriver("codex").driver,
    listModels: Effect.succeed([
      Model.make({
        id: "gpt-5.3-codex-spark",
        name: "Spark",
        description: null,
        efforts: [],
        defaultEffort: null,
        isDefault: false,
      }),
    ]),
  };

  const selected = await Effect.runPromise(
    selectLeadSeat(
      { availability: undefined, registry: registry(codex) },
      navigator,
      undefined,
      undefined
    )
  );

  expect(selected?.model).toBe("gpt-5.3-codex-spark");
});

test("a stalled compatibility probe falls back without choosing the unverified default", async () => {
  const claude = {
    ...makeFakeDriver("claude").driver,
    validatePermissionMode: () => Effect.never,
  };

  const selected = await Effect.runPromise(
    Effect.gen(function* () {
      const selection = yield* selectLeadSeat(
        { availability: readyClaude, registry: registry(makeFakeDriver("codex").driver, claude) },
        navigator,
        undefined,
        undefined
      ).pipe(Effect.forkChild);

      yield* TestClock.adjust("3 seconds");

      return yield* Fiber.join(selection);
    }).pipe(Effect.provide(TestClock.layer()))
  );

  expect(selected).toBeNull();
});
