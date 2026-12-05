import { expect, test } from "bun:test";
import type { SDKAssistantMessageError } from "@anthropic-ai/claude-agent-sdk";
import { SessionId, TurnId } from "@polaris/protocol";
import { Effect, Fiber, Stream } from "effect";
import { HarnessEvent, type OpenOptions } from "../HarnessDriver.ts";
import { makeClaudeDriver } from "./ClaudeDriver.ts";
import { assistant, FakeClaude, result } from "./fakeClaude.ts";

const options: OpenOptions = {
  sessionId: SessionId.make("session-1"),
  cwd: "/work/repo",
  model: null,
  effort: null,
  permissionMode: "supervised",
  resumeCursor: null,
};

/** The `TurnEnded` of a Turn whose reply carried `error`, then failed. */
const turnEndedAfter = (error: SDKAssistantMessageError) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const fake = new FakeClaude();

        const driver = makeClaudeDriver({
          query: fake.query,
          claudePath: () => "/opt/bin/claude",
          stagingDir: "/tmp/polaris-staging",
        });

        const session = yield* driver.open(options);

        const ended = yield* Effect.forkScoped(
          Stream.runHead(Stream.filter(session.events, HarnessEvent.$is("TurnEnded")))
        );

        const turnId = TurnId.make("t1");

        yield* session.sendTurn({
          turnId,
          prompt: "hi",
          attachments: [],
          model: null,
          effort: null,
        });
        const sent = yield* Effect.promise(() => fake.nextInput(0));

        const reply = assistant("m1", [
          { type: "text", text: "Invalid API key · Please run /login" },
        ]);

        fake.emit({ ...reply, error });
        fake.emit(
          result(sent.uuid ? [sent.uuid] : null, { isError: true, text: "Invalid API key" })
        );

        return yield* Effect.flatMap(Fiber.join(ended), Effect.fromOption);
      })
    )
  );

test.each<[SDKAssistantMessageError, boolean]>([
  ["authentication_failed", true],
  ["rate_limit", false],
])(
  "a failed Turn whose reply said %s says whether its sign-in was refused (ENG-1153)",
  async (error, refused) => {
    const ended = await turnEndedAfter(error);

    expect(ended.status).toBe("failed");
    expect(ended.signInRefused === true).toBe(refused);
  }
);
