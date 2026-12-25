/**
 * Why a Turn began without user input: the Harness continued on its own or Polaris started it
 * for a Constellation (ADR 0124) or for Subagent reports (ADR 0143).
 */
import { Schema } from "effect";
import { ConstellationId, Revision } from "./constellation/domain.ts";
import { TurnId } from "./ids.ts";
import { SubagentReportRef } from "./subagents.ts";

export const BackgroundTaskKind = Schema.Literals(["subagent", "command"]);

export type BackgroundTaskKind = typeof BackgroundTaskKind.Type;

export const BackgroundTaskRef = Schema.Struct({ id: Schema.String, kind: BackgroundTaskKind });

export type BackgroundTaskRef = typeof BackgroundTaskRef.Type;

export const TurnTrigger = Schema.TaggedUnion({
  /** The Harness began the Turn when its background tasks reported. */
  BackgroundTasksReported: { tasks: Schema.Array(BackgroundTaskRef) },
  /** Polaris delivered these reports at the parent's Turn boundary (`session.polaris-subagents`). */
  SubagentsReported: { reports: Schema.NonEmptyArray(SubagentReportRef) },
  /** Polaris delivered a Constellation's digest to its Lead. */
  ConstellationDigest: { constellationId: ConstellationId },
  /** A Watch Turn on the Navigator: the Lead Turns that ended and the graph revision it last saw. */
  WatchTurn: {
    constellationId: ConstellationId,
    leadTurnIds: Schema.Array(TurnId),
    sinceRevision: Revision,
    /** A released Navigator's standalone outcome Turn (ADR 0124). */
    final: Schema.optionalKey(Schema.Boolean),
    /** This Watch already gives the Navigator a chance to re-ask in the right channel. */
    reask: Schema.optionalKey(Schema.Literal(true)),
  },
});

export type TurnTrigger = typeof TurnTrigger.Type;

/** Whether the Harness itself began the Turn, rather than Polaris. */
export const harnessTriggered = (
  trigger: TurnTrigger | null | undefined
): trigger is typeof TurnTrigger.cases.BackgroundTasksReported.Type =>
  trigger != null && TurnTrigger.guards.BackgroundTasksReported(trigger);

/** Whether the Turn joins the preceding user Turn, without changing who started it. */
export const continuesUserTurn = (turn: {
  readonly trigger?: TurnTrigger | null | undefined;
  readonly idleCompaction?: boolean | null | undefined;
}): boolean =>
  turn.idleCompaction === true ||
  harnessTriggered(turn.trigger) ||
  (turn.trigger != null && TurnTrigger.guards.SubagentsReported(turn.trigger));

/** Whether the Turn is a Watch Turn on a Navigator. */
export const watchTriggered = (
  trigger: TurnTrigger | null | undefined
): trigger is typeof TurnTrigger.cases.WatchTurn.Type =>
  trigger != null && TurnTrigger.guards.WatchTurn(trigger);

export const finalWatchTriggered = (
  trigger: TurnTrigger | null | undefined
): trigger is typeof TurnTrigger.cases.WatchTurn.Type & { readonly final: true } =>
  watchTriggered(trigger) && trigger.final === true;
