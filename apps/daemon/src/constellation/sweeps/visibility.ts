/**
 * What a pair's worker may not see while its review Task's paired Sweeps run (ENG-1102): the
 * one rule every surface asks. Pure: the folded graphs and a session in, the answer out.
 */
import type {
  Constellation,
  ConstellationId,
  SessionId,
  Sweep,
  SweepPairing,
  TaskId,
} from "@polaris/protocol";
import type { ConstellationRecord } from "../../store/constellation.ts";
import { ancestors, childTasks } from "../parents.ts";
import { accepted, activeAttempt, latestAttempt } from "../projections.ts";
import { pairedOf, pairOf } from "./declare.ts";
import { pairWorkers } from "./dispatch.ts";
import { sweepPairingOf } from "./pairing.ts";

export type ConstellationRecords = ReadonlyMap<ConstellationId, ConstellationRecord>;

/** A running review Task the caller is a pair of. */
export interface PairedSide {
  readonly constellationId: ConstellationId;
  readonly review: TaskId;
  /** The caller's own worker Tasks under it. */
  readonly own: ReadonlySet<TaskId>;
  readonly round: number | null;
  /** Every other pair's worker Task, canceled ones included. */
  readonly siblings: ReadonlySet<TaskId>;
}

export interface PairingVisibility {
  /** The running review Tasks the caller is a pair of; none when it sees everything. */
  readonly sides: ReadonlyArray<PairedSide>;
  /** The running review Task whose other pairs made this Sweep; null when the caller may see it. */
  readonly hidingSweep: (sweep: Sweep) => TaskId | null;
  /** Whether a paired contribution, written at `at`, belongs to a sibling's withheld Round. */
  readonly hidesContributionBy: (pairing: SweepPairing, at: string) => boolean;
  /** Legacy writes only name the session: hold them unless the earlier Round is known. */
  readonly hidesLegacyContribution: (sessionId: SessionId, at: string) => boolean;
  /** A Sweep of this review from a Round whose results have already been shared. */
  readonly publishedSweep: (sweep: Sweep) => boolean;
  /** Another pair's worker Task of a review Task the caller is a pair of. */
  readonly hidesTask: (constellationId: ConstellationId, taskId: TaskId) => boolean;
  /** A review Task the caller is a pair of: what its pairs agree on is not the caller's to read. */
  readonly hidesAgreement: (constellationId: ConstellationId, review: TaskId) => boolean;
  /** Any session but the caller's own and those that worked its own worker Tasks. */
  readonly hidesSession: (sessionId: SessionId) => boolean;
  /**
   * A Loop's readings (ENG-1089): every one in a Constellation the caller is a pair in, and a
   * count (`counted`) anywhere in such a Workspace, whose Vulnerabilities its sibling pairs record.
   */
  readonly hidesLoopReadings: (
    graph: Pick<Constellation, "id" | "workspaceId">,
    counted: boolean
  ) => boolean;
}

/** The user, the Lead and every session that is no pair of a running review Task. */
export const SEES_EVERYTHING: PairingVisibility = {
  sides: [],
  hidingSweep: () => null,
  hidesContributionBy: () => false,
  hidesLegacyContribution: () => false,
  publishedSweep: () => false,
  hidesTask: () => false,
  hidesAgreement: () => false,
  hidesSession: () => false,
  hidesLoopReadings: () => false,
};

/**
 * A review Task whose pairs are still sweeping: one of its workers is not accepted yet, and
 * neither it nor its Constellation has ended.
 */
export const reviewRunning = (record: ConstellationRecord | undefined, review: TaskId): boolean => {
  if (record === undefined) return false;

  const { graph } = record;
  const task = graph.tasks.find((t) => t.id === review);

  if (task === undefined || task.canceled || pairedOf(task) === null) return false;

  if (graph.state === "completed" || graph.state === "archived") return false;

  return pairWorkers(graph.tasks, review).some((worker) => !accepted(graph, worker.id));
};

/** The running review Tasks of one graph that `session` has worked a pair of. */
const sidesIn = (record: ConstellationRecord, session: SessionId): ReadonlyArray<PairedSide> => {
  const { graph } = record;
  const own = new Map<TaskId, Set<TaskId>>();

  for (const attempt of graph.attempts) {
    const pair =
      attempt.sessionId === session
        ? pairOf(graph.tasks.find((t) => t.id === attempt.taskId))
        : null;

    if (pair === null || !reviewRunning(record, pair.of)) continue;

    own.set(pair.of, (own.get(pair.of) ?? new Set<TaskId>()).add(attempt.taskId));
  }

  return [...own].map(([review, mine]) => ({
    constellationId: graph.id,
    review,
    own: mine,
    round:
      graph.loops.find((loop) => ancestors(graph.tasks, review).has(loop.taskId))?.round ?? null,
    siblings: new Set(
      childTasks(graph.tasks, review).flatMap((child) =>
        pairOf(child) !== null && !mine.has(child.id) ? [child.id] : []
      )
    ),
  }));
};

/** The sessions that worked one of the caller's own worker Tasks: its pair's earlier Attempts. */
const ownSessions = (records: ConstellationRecords, sides: ReadonlyArray<PairedSide>) =>
  new Set(
    sides.flatMap((side) =>
      (records.get(side.constellationId)?.graph.attempts ?? []).flatMap((attempt) =>
        side.own.has(attempt.taskId) ? [attempt.sessionId] : []
      )
    )
  );

/**
 * What `caller` may not see: while a paired Sweeps review Task runs, a session that worked one
 * of its pairs sees nothing only its sibling pairs produced. Null is the user.
 */
export const pairingVisibility = (
  records: ConstellationRecords,
  caller: SessionId | null
): PairingVisibility => {
  if (caller === null) return SEES_EVERYTHING;

  const sides = [...records.values()].flatMap((record) => sidesIn(record, caller));

  if (sides.length === 0) return SEES_EVERYTHING;

  const mine = ownSessions(records, sides);

  const workspaces = new Set(
    sides.map((side) => records.get(side.constellationId)?.graph.workspaceId)
  );

  const sideOf = (constellationId: ConstellationId, review: TaskId) =>
    sides.find((side) => side.constellationId === constellationId && side.review === review);

  const publishedSweep = (sweep: Sweep) => {
    const { pairing } = sweep;

    if (pairing == null) return false;
    const side = sideOf(pairing.constellationId, pairing.taskId);

    return (
      side !== undefined && previousRound(records.get(pairing.constellationId), sweep, side.round)
    );
  };

  const running = runningRounds(records);

  return {
    sides,
    publishedSweep,
    hidingSweep: (sweep) => {
      const { pairing } = sweep;

      if (pairing == null) return null;
      const side = sideOf(pairing.constellationId, pairing.taskId);

      if (side !== undefined)
        return side.own.has(pairing.worker) || publishedSweep(sweep) ? null : side.review;

      return running.sweep(sweep) ? pairing.taskId : null;
    },
    hidesContributionBy: (pairing, at) => {
      const side = sideOf(pairing.constellationId, pairing.taskId);

      if (side !== undefined)
        return !side.own.has(pairing.worker) && !isPublishedRound(pairing.round, side.round);

      return running.contribution({ pairing, sessionId: null, at });
    },
    hidesLegacyContribution: (sessionId, at) =>
      legacyContributionHeld(records, sides, sessionId, at),
    hidesTask: (constellationId, taskId) =>
      sides.some((side) => side.constellationId === constellationId && side.siblings.has(taskId)),
    hidesAgreement: (constellationId, review) => sideOf(constellationId, review) !== undefined,
    hidesSession: (sessionId) => sessionId !== caller && !mine.has(sessionId),
    hidesLoopReadings: (graph, counted) =>
      sides.some((side) => side.constellationId === graph.id) ||
      (counted && workspaces.has(graph.workspaceId)),
  };
};

const isPublishedRound = (written: number | null | undefined, current: number | null) =>
  written != null && current !== null && written < current;

const legacyPairHeld = (
  record: ConstellationRecord,
  sides: ReadonlyArray<PairedSide>,
  sessionId: SessionId,
  at: string
): boolean => {
  const sideFor = (review: TaskId) =>
    sides.find((side) => side.constellationId === record.graph.id && side.review === review);

  const pairs = record.graph.attempts.flatMap((attempt) => {
    const pair = attempt.sessionId === sessionId ? pairOf(task(record, attempt.taskId)) : null;

    if (pair === null || !reviewRunning(record, pair.of)) return [];
    const side = sideFor(pair.of);

    return side?.own.has(attempt.taskId) === true ? [] : [{ attempt, review: pair.of, side }];
  });

  const covering = pairs.filter(
    ({ attempt }) => attempt.startedAt <= at && (attempt.endedAt == null || at <= attempt.endedAt)
  );

  return (
    pairs.length > 0 &&
    (covering.length === 0 ||
      covering.some(({ attempt, review, side }) =>
        side !== undefined
          ? !isPublishedRound(attempt.round, side.round)
          : !isPublishedRound(
              attempt.round ?? roundAtTime(record, review, at),
              currentRound(record, review)
            )
      ))
  );
};

const legacyContributionHeld = (
  records: ConstellationRecords,
  sides: ReadonlyArray<PairedSide>,
  sessionId: SessionId,
  at: string
): boolean => [...records.values()].some((record) => legacyPairHeld(record, sides, sessionId, at));

const previousRound = (
  record: ConstellationRecord | undefined,
  sweep: Sweep,
  round: number | null
) => {
  if (round === null || sweep.pairing == null) return false;
  const { worker } = sweep.pairing;

  const recorded =
    sweep.pairing.round ??
    record?.graph.attempts.findLast(
      (attempt) =>
        attempt.taskId === worker &&
        attempt.sessionId === sweep.sessionId &&
        attempt.startedAt <= sweep.startedAt &&
        (attempt.endedAt == null || sweep.startedAt <= attempt.endedAt)
    )?.round ??
    roundAt(record, sweep);

  return isPublishedRound(recorded, round);
};

/** ENG-1349: an unstamped Sweep belongs to the Round its review's Loop was in when it started. */
const roundAt = (record: ConstellationRecord | undefined, sweep: Sweep) =>
  sweep.pairing == null ? null : roundAtTime(record, sweep.pairing.taskId, sweep.startedAt);

/** The Round `review`'s Loop was in at `at`; null outside a Loop. */
const roundAtTime = (record: ConstellationRecord | undefined, review: TaskId, at: string) => {
  if (record === undefined) return null;
  const lineage = ancestors(record.graph.tasks, review);
  const loop = record.graph.loops.find((one) => lineage.has(one.taskId));

  return loop?.rounds.findLast((one) => one.startedAt <= at)?.round ?? null;
};

/** The Round `review` runs now; null outside a Loop. */
const currentRound = (record: ConstellationRecord, review: TaskId) => {
  const lineage = ancestors(record.graph.tasks, review);

  return record.graph.loops.find((loop) => lineage.has(loop.taskId))?.round ?? null;
};

/** Who wrote a change to a record: `pairing` undefined is a write older than the stamp. */
export interface Contribution {
  readonly pairing: SweepPairing | null | undefined;
  readonly sessionId: SessionId | null;
  readonly at: string;
}

/** What Rounds still running have not published, for a reader who is no pair (ADR 0146). */
export interface RunningRounds {
  readonly sweep: (sweep: Sweep) => boolean;
  readonly contribution: (by: Contribution) => boolean;
}

const pairingHeld = (records: ConstellationRecords, pairing: SweepPairing, at: string) => {
  const record = records.get(pairing.constellationId);

  if (record === undefined || !reviewRunning(record, pairing.taskId)) return false;
  const written = pairing.round ?? roundAtTime(record, pairing.taskId, at);

  return !isPublishedRound(written, currentRound(record, pairing.taskId));
};

/**
 * A legacy write held when its session worked a running review's pair: unless the pair Attempt
 * covering its time belongs to a published Round. No covering Attempt holds it.
 */
const sessionHeld = (records: ConstellationRecords, sessionId: SessionId, at: string) =>
  [...records.values()].some((record) => {
    const pairs = record.graph.attempts.flatMap((attempt) => {
      const pair = attempt.sessionId === sessionId ? pairOf(task(record, attempt.taskId)) : null;

      return pair === null || !reviewRunning(record, pair.of) ? [] : [{ attempt, review: pair.of }];
    });

    const covering = pairs.filter(
      ({ attempt }) => attempt.startedAt <= at && (attempt.endedAt == null || at <= attempt.endedAt)
    );

    return (
      pairs.length > 0 &&
      (covering.length === 0 ||
        covering.some(
          ({ attempt, review }) =>
            !isPublishedRound(
              attempt.round ?? roundAtTime(record, review, at),
              currentRound(record, review)
            )
        ))
    );
  });

const task = (record: ConstellationRecord, id: TaskId) =>
  record.graph.tasks.find((one) => one.id === id);

export const runningRounds = (records: ConstellationRecords): RunningRounds => ({
  sweep: (sweep) =>
    sweep.pairing != null && sweepReviewRunning(records.get(sweep.pairing.constellationId), sweep),
  contribution: ({ pairing, sessionId, at }) =>
    pairing === undefined
      ? sessionId !== null && sessionHeld(records, sessionId, at)
      : pairing !== null && pairingHeld(records, pairing, at),
});

/** A refusal's two lines, in whichever error the surface answers with. */
export interface HeldRefusal {
  readonly message: string;
  readonly fix: string;
}

/**
 * Why `caller` may not read `what`, one of the Host's own records (its databases, logs, traces
 * or the Desktop App's view): it is a pair of running paired Sweeps, and they hold every
 * session's work unfiltered. Null when it may.
 */
export const hostRecordsHeld = (
  records: ConstellationRecords,
  caller: SessionId,
  what: string
): HeldRefusal | null => {
  const reviews = pairingVisibility(records, caller)
    .sides.map((side) => side.review)
    .join(", ");

  return reviews === ""
    ? null
    : {
        message: `This session is a pair of ${reviews}'s paired Sweeps and works alone until ${reviews} settles: it can't read ${what}.`,
        fix: `Sweep from the code in your own worktree; ${reviews}'s pairs are compared when it settles.`,
      };
};

/** What the Vulnerabilities decider needs of the graphs, read under its commit lock. */
export interface PairedSweeps {
  /** The pairing a Sweep the caller starts now gets; null for the user and any other session. */
  readonly pairing: SweepPairing | null;
  /** A superseded session's updates are still held but it cannot run a Sweep for the pair. */
  readonly superseded: boolean;
  readonly visibility: PairingVisibility;
  /** A Sweep that is one side of a review Task still running. */
  readonly running: (sweep: Sweep) => boolean;
}

/** No Constellation: nothing is paired, nothing is hidden. */
export const NO_PAIRED_SWEEPS: PairedSweeps = {
  pairing: null,
  superseded: false,
  visibility: SEES_EVERYTHING,
  running: () => false,
};

const writingPair = (
  records: ConstellationRecords,
  sides: PairingVisibility["sides"],
  caller: SessionId | null
) => {
  for (const side of sides) {
    const graph = records.get(side.constellationId)?.graph;
    const worker = side.own.values().next().value;

    if (graph === undefined || worker === undefined) continue;
    const latest = latestAttempt(graph, worker);

    return {
      pairing: sweepPairingOf(graph, worker, side.round),
      superseded:
        latest === undefined ||
        latest.sessionId !== caller ||
        (!activeAttempt(latest) && latest.state !== "accepted"),
    };
  }

  return { pairing: null, superseded: false };
};

export const pairedSweeps = (
  records: ConstellationRecords,
  caller: SessionId | null
): PairedSweeps => {
  const visibility = pairingVisibility(records, caller);

  return {
    ...writingPair(records, visibility.sides, caller),
    visibility,
    running: (sweep) =>
      sweep.pairing != null &&
      sweepReviewRunning(records.get(sweep.pairing.constellationId), sweep),
  };
};

const sweepReviewRunning = (record: ConstellationRecord | undefined, sweep: Sweep) => {
  if (sweep.pairing == null || record === undefined || !reviewRunning(record, sweep.pairing.taskId))
    return false;
  const lineage = ancestors(record.graph.tasks, sweep.pairing.taskId);
  const round = record.graph.loops.find((loop) => lineage.has(loop.taskId))?.round ?? null;

  return !previousRound(record, sweep, round);
};
