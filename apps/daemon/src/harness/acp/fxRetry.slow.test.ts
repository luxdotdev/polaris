import { expect, test } from "bun:test";
import { join } from "node:path";
import { ApprovalDecision, SessionId, TurnId, TurnItem } from "@polaris/protocol";
import { Clock, Deferred, Effect, Schema, Stream } from "effect";
import { HarnessEvent, type HarnessSession, type TurnDelivery } from "../HarnessDriver.ts";
import { makeAcpDriver } from "./AcpDriver.ts";
import { COPILOT, FX } from "./harnesses.ts";
import type { Scenario } from "./testing/fakeAgent.ts";
import { fxProviderFailure, modelError, retryClock } from "./testing/fxFailure.ts";
import { fakeBinary } from "./testing/harness.ts";

const turnId = TurnId.make("recover-fx");

const original = "Make the requested change";

const success = {
  steps: [
    { update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done" } } },
  ],
};

const permission = {
  toolCall: { toolCallId: "call", name: "shell", kind: "execute" },
  options: [
    { optionId: "allow", name: "Allow", kind: "allow_once" },
    { optionId: "deny", name: "Deny", kind: "reject_once" },
  ],
};

interface Controls {
  readonly sleep?: (session: HarnessSession) => Effect.Effect<void>;
  readonly delivery?: TurnDelivery | undefined;
  readonly harness?: typeof FX;
}

const run = async (prompts: Scenario["prompts"], controls: Controls = {}) => {
  const fake = fakeBinary({
    prompts,
    sessionId: "kept-session",
    oneSessionPerConnection: true,
    fxJournal: true,
  });

  const backoffs: number[] = [];

  try {
    const events = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const driver = yield* makeAcpDriver({
            harness: { ...(controls.harness ?? FX), configDir: () => join(fake.dir, "fx") },
            binaryPath: () => fake.binary,
            bridgeDir: join(fake.dir, "bridge"),
          });

          const session = yield* driver.open({
            sessionId: SessionId.make("retry-test"),
            cwd: fake.dir,
            permissionMode: "supervised",
            model: null,
            effort: null,
            resumeCursor: null,
          });

          const clock = yield* retryClock((ms) => {
            backoffs.push(ms);

            return controls.sleep?.(session) ?? Effect.void;
          });

          yield* session
            .sendTurn(
              {
                turnId,
                prompt: original,
                attachments: [],
                model: null,
                effort: null,
              },
              controls.delivery
            )
            .pipe(Effect.provideService(Clock.Clock, clock));

          return yield* session.events.pipe(
            Stream.tap((event) =>
              HarnessEvent.$is("ApprovalRequested")(event)
                ? session.respond(
                    event.requestId,
                    ApprovalDecision.cases.Deny.make({ reason: null })
                  )
                : Effect.void
            ),
            Stream.takeUntil(HarnessEvent.$is("TurnEnded")),
            Stream.runCollect
          );
        })
      ).pipe(Effect.timeout("15 seconds"))
    );

    const messages = fake.received();

    return {
      events,
      backoffs,
      messages,
      attempts: messages.filter((message) => message.method === "session/prompt"),
      retryItems: events
        .filter(HarnessEvent.$is("ItemCompleted"))
        .map(({ item }) => item)
        .filter(TurnItem.guards.Error),
      end: events.find(HarnessEvent.$is("TurnEnded")),
    };
  } finally {
    fake.remove();
  }
};

test.each([
  { failures: 1, status: "completed", backoffs: [15_000] },
  { failures: 2, status: "completed", backoffs: [15_000, 60_000] },
  { failures: 3, status: "failed", backoffs: [15_000, 60_000] },
])(
  "$failures provider errors then success or exhaustion",
  async ({ failures, status, backoffs }) => {
    const r = await run([...Array.from({ length: failures }, () => fxProviderFailure), success]);

    expect(r.end).toMatchObject({ turnId, status });
    expect(r.end?.error).toBe(
      status === "failed" ? "session/prompt: ModelError (code -32603)" : null
    );
    expect(r.backoffs).toEqual([...backoffs]);
    expect(r.attempts.map((message) => message.params?.sessionId)).toEqual(
      Array.from({ length: backoffs.length + 1 }, () => "kept-session")
    );
    expect(r.messages.filter(({ method }) => method === "session/new")).toHaveLength(1);
    expect(r.events.filter(HarnessEvent.$is("TurnStarted"))).toHaveLength(1);
    expect(r.retryItems.map(({ message }) => message)).toEqual(
      backoffs.map((_, i) => `fx provider error · retry ${i + 1} of 2`)
    );
    expect(r.attempts[0]?.params?.prompt).toContainEqual({ type: "text", text: original });

    for (const message of r.attempts.slice(1)) {
      const blocks = Schema.decodeUnknownSync(
        Schema.Array(Schema.Struct({ type: Schema.String, text: Schema.optional(Schema.String) }))
      )(message.params?.prompt);

      expect(blocks[0]?.text).toStartWith("Continue the previous request");
      expect(blocks).toContainEqual({ type: "text", text: original });
    }

    const replies = r.events
      .filter(HarnessEvent.$is("ItemCompleted"))
      .map(({ item }) => item)
      .filter(TurnItem.guards.AssistantMessage);

    expect(replies.map(({ text }) => text)).toEqual(status === "completed" ? ["Done"] : []);
  },
  20_000
);

test.each(["committed Stop", "driver Interrupt"])(
  "%s cancels backoff without a retry",
  async (kind) => {
    const stopped = Deferred.makeUnsafe<void>();

    const r = await run([fxProviderFailure, success], {
      delivery:
        kind === "committed Stop"
          ? {
              awaitStop: Deferred.await(stopped),
              stopRequested: Effect.sync(() => Deferred.isDoneUnsafe(stopped)),
              canDeliver: Effect.sync(() => !Deferred.isDoneUnsafe(stopped)),
              permissionMode: Effect.succeed("supervised"),
              selectArgvMode: () => {},
            }
          : undefined,
      sleep: (session) =>
        Effect.andThen(
          kind === "committed Stop"
            ? Deferred.succeed(stopped, undefined)
            : Effect.orDie(session.interrupt),
          Effect.never
        ),
    });

    expect(r.end).toMatchObject({ status: "interrupted", error: null });
    expect(r.backoffs).toEqual([15_000]);
    expect(r.attempts).toHaveLength(1);
    expect(r.retryItems).toHaveLength(0);
  }
);

test("rechecks Attempt authorization when the backoff finishes first", async () => {
  let authorized = true;

  const r = await run([fxProviderFailure, success], {
    delivery: {
      awaitStop: Effect.never,
      stopRequested: Effect.succeed(false),
      canDeliver: Effect.succeed(true),
      permissionMode: Effect.succeed("supervised"),
      selectArgvMode: () => {},
      retryGuard: Effect.succeed({
        canRetry: Effect.sync(() => authorized),
        awaitCancellation: Effect.never,
      }),
    },
    sleep: () => Effect.sync(() => void (authorized = false)),
  });

  expect(r.end).toMatchObject({ status: "interrupted", error: null });
  expect(r.backoffs).toEqual([15_000]);
  expect(r.attempts).toHaveLength(1);
  expect(r.retryItems).toHaveLength(0);
});

test("a permission denial after a retry prevents further continuation", async () => {
  const denied = { ...fxProviderFailure, steps: [{ permission }, ...fxProviderFailure.steps] };
  const r = await run([fxProviderFailure, denied, success]);

  expect(r.messages.find((message) => message.id === 1000)?.result).toEqual({
    outcome: { outcome: "selected", optionId: "deny" },
  });
  expect(r.end).toMatchObject({ status: "failed" });
  expect(r.backoffs).toEqual([15_000]);
  expect(r.attempts).toHaveLength(2);
  expect(r.retryItems).toHaveLength(1);
});

test.each([
  { failure: { steps: [], error: modelError }, harness: FX, label: "an unclassified ModelError" },
  { failure: fxProviderFailure, harness: COPILOT, label: "the same error from another Harness" },
])("does not retry $label", async ({ failure, harness }) => {
  const r = await run([failure, success], { harness });

  expect(r.end).toMatchObject({
    status: "failed",
    error: "session/prompt: ModelError (code -32603)",
  });
  expect(r.attempts).toHaveLength(1);
  expect(r.backoffs).toHaveLength(0);
  expect(r.retryItems).toHaveLength(0);
});

test("a generic error on the continuation does not reuse stale journal evidence", async () => {
  const r = await run([fxProviderFailure, { steps: [], error: modelError }, success]);

  expect(r.end).toMatchObject({ status: "failed" });
  expect(r.attempts).toHaveLength(2);
  expect(r.backoffs).toEqual([15_000]);
  expect(r.retryItems).toHaveLength(1);
});
