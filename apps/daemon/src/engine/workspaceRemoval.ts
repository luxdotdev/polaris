import { type Command, type CommandId, CommandRejected, type WorkspaceId } from "@polaris/protocol";
import { Effect } from "effect";
import type { ReadModel } from "../store/model.ts";
import { decide, type DecideContext } from "./decider.ts";
import type { Reactors } from "./reactors.ts";
import type { EngineRuntime } from "./runtime.ts";
import { waitingOnBackgroundWork } from "./session.backgroundTasks.ts";

const pendingChildren = (model: ReadModel, workspaceId: WorkspaceId) =>
  [...model.sessions.values()].filter(
    (record) =>
      record.session.workspaceId === workspaceId &&
      record.session.subagent !== undefined &&
      waitingOnBackgroundWork(record)
  );

/** Workspace removal purges the sessions that receive the Harness's Stop confirmations. */
export const prepareWorkspaceRemoval = Effect.fnUntraced(function* (
  rt: EngineRuntime["Service"],
  stopChild: Reactors["Service"]["stopChild"],
  command: Extract<Command, { _tag: "RemoveWorkspace" }>,
  ctx: DecideContext
) {
  const model = yield* rt.store.model;
  const pending = pendingChildren(model, command.workspaceId);

  if (pending.length === 0 || !(yield* Effect.isSuccess(decide(model, command, ctx)))) return true;

  const confirmed = yield* Effect.forEach(
    pending,
    (child) =>
      rt
        .serially(child.session.id)(stopChild(child))
        .pipe(
          Effect.catchTag("ServiceError", (error) =>
            Effect.logWarning(
              `Confirming Polaris Subagent ${child.session.id} stopped failed`,
              error
            ).pipe(Effect.as(false))
          )
        ),
    { concurrency: "unbounded" }
  );

  return confirmed.every(Boolean);
});

export const requireWorkspaceBackgroundStopped = (
  model: ReadModel,
  workspaceId: WorkspaceId,
  commandId: CommandId,
  preflightConfirmed: boolean
) =>
  preflightConfirmed && pendingChildren(model, workspaceId).length === 0
    ? Effect.void
    : Effect.fail(
        new CommandRejected({
          commandId,
          reason:
            "Polaris could not confirm that its Subagents' background work stopped. Stop the work and retry removing the Workspace.",
        })
      );
