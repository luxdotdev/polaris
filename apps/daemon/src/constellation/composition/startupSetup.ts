import {
  WorktreeSetup,
  CommandId,
  CommandRejected,
  type Attempt,
  type Constellation,
} from "@polaris/protocol";
import { Effect, Predicate } from "effect";
import { EventStore } from "../../store/EventStore.ts";
import type { ReadModel } from "../../store/model.ts";
import { notifyStartupReceipt } from "../../engine/sessionBoundary.ts";
import { decideSession } from "../../engine/session.ts";
import { ServiceError } from "../../services.ts";
import type { WorkerPreparation } from "../transfers/prepareWorkers.ts";
import { setupCommand, WorktreeSetupService } from "../setup/index.ts";

/** A retry's deferred setup intent survives restart and runs before the first brief. */
export const runStartupSetup = Effect.fnUntraced(function* (
  graph: Constellation,
  attempt: Attempt
) {
  if (attempt.startupSetup === null) return;
  const setup = yield* WorktreeSetupService;

  const setting =
    attempt.startupSetup.command === null
      ? WorktreeSetup.cases.Auto.make({})
      : WorktreeSetup.cases.Command.make({ command: attempt.startupSetup.command });

  const result = yield* setup
    .run(
      attempt.sessionId,
      attempt.id,
      attempt.worktree,
      setting,
      graph.id,
      attempt.taskId,
      attempt.startupSetup.force === true
    )
    .pipe(
      Effect.catchTags({
        CommandRejected: (error) =>
          Effect.fail(new ServiceError({ service: "WorktreeSetup", message: error.reason })),
      })
    );

  if (result?.status === "failed")
    return yield* new ServiceError({
      service: "WorktreeSetup",
      message: `Retry setup failed: ${result.command}. Repair setup and dispatch again.`,
    });
});

export const startupSetupIntent = Effect.fnUntraced(function* (input: WorkerPreparation) {
  const setting = input.worktreeSetup ?? null;
  const command = yield* setupCommand(input.worktree.worktree, setting);

  if (command === "") return null;

  return {
    command: setting !== null && Predicate.isTagged(setting, "Command") ? setting.command : null,
    force: input.forceSetup === true,
  };
});

/** A failure read back from the Session after a restart, already worded as a reason. */
export const RECORDED_STARTUP = "RecordedStartup";

export const startupFailureReason = (error: {
  readonly message: string;
  readonly service?: string;
}) => {
  if (error.service === RECORDED_STARTUP) return error.message;

  return error.service === "WorktreeSetup"
    ? `Worktree setup failed: ${error.message}`
    : `Worker startup failed: ${error.message}`;
};

export const STARTUP_PAUSED = "Worker startup is held while the Constellation is paused";

/** A durable failed-startup receipt clears the fence even after manual setup repair or Retry. */
export const recordStartupFailure = Effect.fnUntraced(function* (
  attempt: Attempt,
  error: ServiceError,
  paused: (model: ReadModel) => Effect.Effect<boolean>
) {
  const store = yield* EventStore;
  const commandId = CommandId.make(`${attempt.id}:startup-failed`);

  return yield* store
    .commit({
      recordRejection: false,
      internalReceipt: "startup",
      commandId,
      decide: Effect.fnUntraced(function* (model) {
        if (yield* paused(model))
          return yield* new CommandRejected({ commandId, reason: STARTUP_PAUSED });

        const decision = decideSession(model.sessions.get(attempt.sessionId), {
          type: "session.fail",
          at: new Date().toISOString(),
          message: startupFailureReason(error),
        });

        if (decision.rejection === null && decision.events.length > 0) return decision.events;

        return yield* new CommandRejected({
          commandId,
          reason: decision.rejection ?? "Worker Session is unavailable",
        });
      }),
    })
    .pipe(
      Effect.asVoid,
      Effect.catchTag("CommandRejected", ({ reason }) =>
        Effect.succeed(reason === STARTUP_PAUSED ? ("paused" as const) : undefined)
      ),
      Effect.catchTag("ServiceError", Effect.die)
    );
});

/** Eligibility loss terminates this Attempt's startup without changing Session state. */
export const recordAbandonedStartup = Effect.fnUntraced(function* (attempt: Attempt) {
  const store = yield* EventStore;
  yield* store
    .commit({
      internalReceipt: "startup",
      commandId: CommandId.make(`${attempt.id}:startup-failed`),
      decide: () => Effect.succeed([]),
    })
    .pipe(Effect.orDie);
  yield* notifyStartupReceipt(store, attempt.sessionId);
});
