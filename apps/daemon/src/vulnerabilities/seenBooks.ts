/**
 * Cross-book visibility for agents (`seenIn`, ADR 0146): strips any Sweep and contribution of a
 * paired-Sweep Round still running, reusing `seenBook`'s replay (V-70).
 */
import {
  ConstellationId,
  type EventEnvelope,
  type SessionId,
  type Sweep,
  TaskId,
  type WorkspaceId,
} from "@polaris/protocol";
import { Effect } from "effect";
import { ancestors } from "../constellation/parents.ts";
import {
  type Contribution,
  CrossBookAccess,
  crossBookAccess,
  pairedOf,
  type PairedSide,
  type PairingVisibility,
  pairingVisibility,
  pairWorkers,
  reviewRunning,
  runningRounds,
  SEES_EVERYTHING,
  visibilitySession,
} from "../constellation/sweeps/index.ts";
import type { EventStore } from "../store/EventStore.ts";
import type { ReadModel } from "../store/model.ts";
import type { VulnerabilityBook } from "../store/vulnerabilities.ts";
import { pairBook } from "./pairBook.ts";

const runningReviewSides = (
  model: ReadModel,
  workspaceId: WorkspaceId
): ReadonlyArray<PairedSide> => {
  const sides: Array<PairedSide> = [];

  for (const record of model.constellations.values()) {
    const { graph } = record;

    if (graph.workspaceId !== workspaceId) continue;

    for (const task of graph.tasks) {
      if (pairedOf(task) === null || !reviewRunning(record, task.id)) continue;

      const round =
        graph.loops.find((loop) => ancestors(graph.tasks, task.id).has(loop.taskId))?.round ?? null;

      sides.push({
        constellationId: graph.id,
        review: task.id,
        own: new Set<TaskId>(),
        round,
        siblings: new Set(pairWorkers(graph.tasks, task.id).map((worker) => worker.id)),
      });
    }
  }

  return sides;
};

const syntheticSide = (): PairedSide => ({
  constellationId: ConstellationId.make("running"),
  review: TaskId.make("running"),
  own: new Set<TaskId>(),
  round: null,
  siblings: new Set<TaskId>(),
});

/**
 * A `PairingVisibility` that hides every Sweep matching `held` and every contribution matching
 * `heldContribution`. Returns `SEES_EVERYTHING` when no paired review is running and none is held.
 */
export const heldVisibility = (
  model: ReadModel,
  workspaceId: WorkspaceId,
  all: VulnerabilityBook,
  held: (sweep: Sweep) => boolean,
  heldContribution: (by: Contribution) => boolean
): PairingVisibility => {
  const running = runningReviewSides(model, workspaceId);
  const anyHeld = [...all.sweeps.values()].some(held);

  if (running.length === 0 && !anyHeld) return SEES_EVERYTHING;
  const sides = running.length > 0 ? running : [syntheticSide()];

  return {
    sides,
    hidingSweep: (sweep) => (held(sweep) ? (sweep.pairing?.taskId ?? sides[0]!.review) : null),
    // No Sweep counts as published here: a held Sweep's confirmation never shows (R1 finding 1).
    publishedSweep: () => false,
    hidesContributionBy: (pairing, at) => heldContribution({ pairing, sessionId: null, at }),
    hidesLegacyContribution: (sessionId, at) =>
      heldContribution({ pairing: undefined, sessionId, at }),
    hidesTask: () => false,
    hidesAgreement: () => false,
    hidesSession: () => false,
    hidesLoopReadings: () => false,
  };
};

/**
 * `book` with every running Round's Sweeps and contributions stripped (ADR 0146), unconditionally
 * for any caller (including a Lead that is also a running pair, V-371, and unfollowable chains).
 */
export const runningRoundVisibility = (
  model: ReadModel,
  workspaceId: WorkspaceId,
  all: VulnerabilityBook
): PairingVisibility => {
  const running = runningRounds(model.constellations);

  return heldVisibility(model, workspaceId, all, running.sweep, running.contribution);
};

/**
 * `book` as a non-pair sees it: without what any running Round has not published (ADR 0146).
 * Undefined for a known running pair (which uses `pairingVisibility`) or when nothing is held;
 * an unfollowable Subagent chain fails closed and hides every running Round.
 */
export const heldProjection = Effect.fnUntraced(function* (
  store: EventStore["Service"],
  model: ReadModel,
  workspaceId: WorkspaceId,
  sessionId: SessionId,
  all: VulnerabilityBook,
  book: VulnerabilityBook,
  staged: ReadonlyArray<EventEnvelope> = []
) {
  const access = crossBookAccess(model, sessionId);

  if (
    CrossBookAccess.$is("Confined")(access) &&
    pairingVisibility(model.constellations, visibilitySession(model, sessionId)).sides.length > 0
  )
    return undefined;

  const visibility = runningRoundVisibility(model, workspaceId, all);

  if (visibility.sides.length === 0) return undefined;

  return yield* pairBook(store, visibility, book, all.sweeps, workspaceId, model.sequence, staged);
});
