import { type TurnId, TurnItem } from "@polaris/protocol";
import { Deferred, Effect, Option } from "effect";
import type { HarnessError, TurnRetryGuard } from "../HarnessDriver.ts";
import type { AgentRpcError } from "./AgentConnection.ts";
import type { PromptBlock, RpcPayload } from "./protocol.ts";

const backoffSeconds = [15, 60];

// A Daemon-authored Error item uses `failure:` so it cannot stand in for a final Harness error.
export const FX_PROVIDER_RETRY_ID = "failure:fx-provider-retry:";

export const fxRetryItem = (turnId: TurnId, count: number) =>
  TurnItem.cases.Error.make({
    id: `${FX_PROVIDER_RETRY_ID}${turnId}:${crypto.randomUUID()}`,
    message: `fx provider error · retry ${count} of ${backoffSeconds.length}`,
  });

const continuation: PromptBlock = {
  type: "text",
  text: "Continue the previous request from where you stopped. Use existing work; do not repeat completed actions. The original request follows for reference.",
};

interface RetryOptions {
  readonly prompt: (
    blocks: ReadonlyArray<PromptBlock>
  ) => Effect.Effect<RpcPayload, HarnessError | AgentRpcError>;
  readonly journal: () => () => boolean;
  readonly canDeliver: Effect.Effect<boolean>;
  readonly awaitStop: Effect.Effect<void>;
  readonly guards: Effect.Effect<ReadonlyArray<TurnRetryGuard>>;
  readonly noPendingApprovals: () => boolean;
  readonly onRetry: (count: number) => void;
}

export const fxPromptRetry = () => {
  const stopped = Deferred.makeUnsafe<void>();
  const isStopped = () => Deferred.isDoneUnsafe(stopped);
  let waiting = false;
  let denied = false;

  const run = Effect.fnUntraced(function* (
    initial: ReadonlyArray<PromptBlock>,
    options: RetryOptions
  ) {
    const guards = yield* options.guards;

    const ready = Effect.gen(function* () {
      for (const guard of guards) if (!(yield* guard.canRetry)) return false;

      return (yield* options.canDeliver) && !isStopped();
    });

    const canceled = Effect.raceAllFirst([
      Deferred.await(stopped),
      options.awaitStop,
      ...guards.map((guard) => guard.awaitCancellation),
    ]);

    const prompt = (
      blocks: ReadonlyArray<PromptBlock>,
      count: number
    ): Effect.Effect<Option.Option<RpcPayload>, HarnessError | AgentRpcError> =>
      Effect.suspend(() => {
        const isProviderFailure = options.journal();

        return options.prompt(blocks).pipe(
          Effect.map(Option.some),
          Effect.catchTag("AgentRpcError", (error) => {
            const seconds = backoffSeconds[count];

            if (
              seconds === undefined ||
              error.code !== -32603 ||
              error.message !== "ModelError" ||
              !isProviderFailure()
            )
              return Effect.fail(error);

            return Effect.gen(function* () {
              if (denied || !options.noPendingApprovals()) return yield* error;

              if (!(yield* ready)) return Option.none();

              waiting = true;

              const slept = yield* Effect.raceFirst(
                Effect.as(Effect.sleep(seconds * 1000), true),
                Effect.as(canceled, false)
              );

              waiting = false;

              if (!slept || !(yield* ready)) return Option.none();

              if (denied || !options.noPendingApprovals()) return yield* error;
              options.onRetry(count + 1);

              return yield* prompt([continuation, ...initial], count + 1);
            });
          })
        );
      });

    return yield* prompt(initial, 0);
  });

  return {
    run,
    isStopped,
    waiting: () => waiting,
    deny: () => {
      denied = true;
    },
    stop: () => {
      Deferred.doneUnsafe(stopped, Effect.void);

      return waiting;
    },
  };
};
