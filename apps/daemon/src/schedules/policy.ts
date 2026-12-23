/**
 * Who may make, see, change and fire a Schedule (ADR 0145): the seam the scheduler asks.
 * `layer` is the Grant policy of `authority.ts`; the transport lets agents' `schedules.*`
 * through, so this is their only gate. `layerDefault` serves the user alone.
 */
import {
  type NotFound,
  NotGranted,
  type Schedule,
  ScheduleAuthority,
  type ScheduleCreateInput,
  type ScheduleId,
  type ScheduleLimit,
  type ScheduleTarget,
  type ScheduleUnknown,
  type SessionId,
  Starter,
} from "@polaris/protocol";
import { Context, Effect, Layer, Predicate, Result } from "effect";
import { Engine } from "../engine/Engine.ts";
import { sessionPick } from "../engine/session.model.ts";
import { EventStore } from "../store/EventStore.ts";
import type { ReadModel } from "../store/model.ts";
import type { Actor } from "../transport/actor.ts";
import {
  type FireRefusal,
  scheduleAuthorityOf,
  readAgentLimit,
  type Replacing,
  type ScheduleAction,
} from "./authority.ts";
import type { ScheduleChange } from "./service.ts";

export type { FireRefusal, ScheduleAction } from "./authority.ts";

/** Why each firing of `target` would be refused: Daybreak Red, or Daybreak outside Codex (ADR 0147). */
export const daybreakTargetRefusal = (target: ScheduleTarget, what: string): NotGranted | null => {
  if (!Predicate.isTagged(target, "NewSession")) return null;
  const { harness, model, daybreak } = target.start;
  const pick = sessionPick(harness, model, daybreak);

  return Result.isFailure(pick)
    ? new NotGranted({ what, needed: null, reason: pick.failure })
    : null;
};

/** Who a new Schedule says made it, and the authority its firings keep. */
export interface Admitted {
  readonly creator: Starter;
  readonly chain: ReadonlyArray<SessionId>;
  readonly authority: ScheduleAuthority;
}

export class ScheduleAuthorityPolicy extends Context.Service<
  ScheduleAuthorityPolicy,
  {
    /** Before a create: may wait on a Grant Approval, so it runs outside the write gate. */
    readonly admit: (
      input: ScheduleCreateInput,
      by: Actor,
      model: ReadModel
    ) => Effect.Effect<Admitted, NotGranted | ScheduleLimit | NotFound>;
    /** Before change, pause, resume, cancel and run now; read from `model` when given. */
    readonly authorize: (
      schedule: Schedule,
      action: ScheduleAction,
      by: Actor,
      options?: { readonly change?: ScheduleChange; readonly model?: ReadModel }
    ) => Effect.Effect<void, ScheduleUnknown | NotGranted | ScheduleLimit>;
    /** Inside the commit of a change, resume or run now: `authorize`'s rules, read again. */
    readonly refusedAtCommit: (
      model: ReadModel,
      schedule: Schedule,
      action: ScheduleAction,
      by: Actor,
      change?: ScheduleChange
    ) => NotGranted | null;
    /**
     * The user-paused Schedules a create, or `action`, asks the user about.
     * Read when asking and again inside the commit: one paused since then asks again.
     */
    readonly userPaused: (
      model: ReadModel,
      by: Actor,
      action?: Replacing
    ) => ReadonlyArray<ScheduleId>;
    /** Whether `by` may see `schedule`; one it may not is `ScheduleUnknown` to it. */
    readonly sees: (schedule: Schedule, by: Actor, model: ReadModel) => boolean;
    /** Before each firing, and again inside the commit that starts or queues its Turn. */
    readonly check: (schedule: Schedule, model: ReadModel) => FireRefusal | null;
    /** Inside the commit that makes or resumes a Schedule: the agent limit, read again. */
    readonly limitAtCommit: (
      model: ReadModel,
      admitted: Pick<Admitted, "chain" | "authority"> & { readonly id?: ScheduleId },
      action: "create" | "resume"
    ) => ScheduleLimit | null;
  }
>()("polaris/daemon/schedules/ScheduleAuthorityPolicy") {
  /** The Daemon's: Grants, Approvals and caps from the Engine and Host Settings. */
  static readonly layer = Layer.effect(
    ScheduleAuthorityPolicy,
    Effect.gen(function* () {
      const store = yield* EventStore;
      const engine = yield* Engine;

      return ScheduleAuthorityPolicy.of(
        scheduleAuthorityOf({
          model: store.model,
          authorizeSessionAction: engine.authorizeSessionAction,
          agentLimit: readAgentLimit(),
          schedulesOf: (model) => model.schedules?.schedules.values() ?? [],
          // Loaded on use: Daemon startup imports no paired-Sweep code (transport/lazy.slow.test.ts).
          withheld: (model, sessionId) =>
            Effect.map(
              Effect.promise(() => import("./withheld.ts")),
              ({ scheduleWithheld }) => scheduleWithheld(model, sessionId)
            ),
        })
      );
    })
  );

  /** No Grant policy: the user may do anything, and every agent is refused. */
  static readonly layerDefault = Layer.succeed(
    ScheduleAuthorityPolicy,
    ScheduleAuthorityPolicy.of({
      admit: (_input, by) =>
        by.kind === "user"
          ? Effect.succeed({
              creator: Starter.cases.User.make({}),
              chain: [],
              authority: ScheduleAuthority.cases.User.make({}),
            })
          : Effect.fail(agentRefused("schedules.create")),
      authorize: (_schedule, action, by) =>
        by.kind === "user" ? Effect.void : Effect.fail(agentRefused(`schedules.${action}`)),
      refusedAtCommit: (_model, _schedule, action, by) =>
        by.kind === "user" ? null : agentRefused(`schedules.${action}`),
      userPaused: () => [],
      sees: (_schedule, by) => by.kind === "user",
      check: () => null,
      limitAtCommit: () => null,
    })
  );
}

const agentRefused = (what: string) =>
  new NotGranted({ what, needed: "schedule", reason: "Only the user can manage Schedules here." });
