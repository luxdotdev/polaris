import { Command, type CommandId, CommandRejected } from "@polaris/protocol";
import { Effect, Option, RcMap, Semaphore } from "effect";
import { CommitResult } from "../store/EventStore.ts";
import type { ReadModel } from "../store/model.ts";
import { decide, type DecideContext } from "./decider.ts";
import type { Reactors } from "./reactors.ts";
import type { EngineRuntime } from "./runtime.ts";
import { needsChildStop, requestChildStop } from "./session.childStop.ts";

export const needsStopPreflight = Command.isAnyOf(["ArchiveSession", "RemoveWorkspace"]);

type Destructive = Extract<Command, { _tag: "ArchiveSession" | "RemoveWorkspace" }>;

const pendingChildren = (model: ReadModel, command: Destructive) =>
  [...model.sessions.values()].filter((record) => {
    const { session } = record;

    if (session.subagent === undefined) return false;

    const targeted = Command.guards.ArchiveSession(command)
      ? session.id === command.sessionId || session.subagent.parentSessionId === command.sessionId
      : session.workspaceId === command.workspaceId;

    return targeted && needsChildStop(record);
  });

const prepare = Effect.fnUntraced(function* (
  rt: EngineRuntime["Service"],
  stopChild: Reactors["Service"]["stopChild"],
  command: Destructive,
  ctx: DecideContext
) {
  if (yield* rt.store.hasCommandReceipt(ctx.commandId, "any").pipe(Effect.orDie)) return true;

  // Fence all children together: a shared Harness can detach while its reactor lane is busy.
  const admission = yield* rt.store
    .commit({
      commandId: null,
      decide: (model) =>
        decide(model, command, ctx).pipe(
          Effect.map(() =>
            pendingChildren(model, command).flatMap((record) => requestChildStop(record, ctx.now))
          )
        ),
    })
    .pipe(Effect.catchTag("ServiceError", Effect.die), Effect.option);

  // An invalid command gets its normal (receipted) rejection from the final decision.
  if (Option.isNone(admission) || !CommitResult.$is("Committed")(admission.value)) return true;

  const confirmed = yield* Effect.forEach(
    pendingChildren(admission.value.model, command),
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

/** A retry must see the first dispatch's receipt before issuing any Harness Stops of its own. */
export const childStopAdmission = Effect.fnUntraced(function* (
  rt: EngineRuntime["Service"],
  stopChild: Reactors["Service"]["stopChild"]
) {
  const locks = yield* RcMap.make({ lookup: (_id: CommandId) => Semaphore.make(1) });

  return <A, E>(
    command: Destructive,
    ctx: DecideContext,
    commit: (confirmed: boolean) => Effect.Effect<A, E>
  ) =>
    Effect.scoped(
      RcMap.get(locks, ctx.commandId).pipe(
        Effect.flatMap((lock) =>
          lock.withPermit(Effect.flatMap(prepare(rt, stopChild, command, ctx), commit))
        )
      )
    );
});

/** Recheck against the model in the commit: another Turn or task may have started during Stop. */
export const requireChildStopsConfirmed = (
  model: ReadModel,
  command: Destructive,
  commandId: CommandId,
  preflightConfirmed: boolean
) => {
  if (preflightConfirmed && pendingChildren(model, command).length === 0) return Effect.void;

  const action = Command.guards.ArchiveSession(command)
    ? "archiving the session"
    : "removing the Workspace";

  return Effect.fail(
    new CommandRejected({
      commandId,
      reason: `Polaris could not confirm that its Subagents' work stopped. Stop the work and retry ${action}.`,
    })
  );
};
