/**
 * What paired Sweeps agree on (ENG-1088): for each Constellation review Task that ran several
 * workers over one scope, which Vulnerabilities every pair found, which only some did, and
 * where they gave different Severities. Computed from what `vulnerabilities.watch` carries.
 */
import { Struct } from "effect";
import type { ConstellationId, TaskId } from "./constellation/domain.ts";
import type { HarnessKind } from "./harnesses.ts";
import type { SweepId, VulnerabilityId } from "./ids.ts";
import type { ModelId } from "./models.ts";
import type { Severity } from "./review.ts";
import {
  higherSeverity,
  type Sweep,
  type SweepPairing,
  type Vulnerability,
} from "./vulnerabilities.ts";

/** One pair of the review Task: its worker Task, and the Sweeps that worker ran. */
export interface AgreementSide {
  readonly worker: TaskId;
  readonly harness: HarnessKind;
  readonly model: ModelId;
  readonly daybreak?: boolean;
  /** Oldest first: a worker sent back sweeps again. */
  readonly sweeps: ReadonlyArray<SweepId>;
  /** None of its Sweeps is still running, so what it has not found it missed. */
  readonly finished: boolean;
}

/** A pair that found the Vulnerability, with the highest Severity its Sweeps gave it. */
export interface AgreementFind {
  readonly worker: TaskId;
  readonly severity: Severity;
}

export interface AgreementEntry {
  readonly vulnerabilityId: VulnerabilityId;
  readonly foundBy: ReadonlyArray<AgreementFind>;
  /** Finished pairs that did not find it. */
  readonly missedBy: ReadonlyArray<TaskId>;
  /** Pairs still sweeping that have not found it yet. */
  readonly pending: ReadonlyArray<TaskId>;
  /**
   * `all`: every pair found it. `some`: every pair that did not has finished. `pending`: a
   * pair that did not is still sweeping, or has not started.
   */
  readonly found: "all" | "some" | "pending";
  /** The pairs that found it gave different Severities. */
  readonly severityDisagreement: boolean;
}

export interface SweepAgreement {
  readonly constellationId: ConstellationId;
  /** The review Task that named the pairs. */
  readonly taskId: TaskId;
  /** How many pairs it runs, as its newest Sweep recorded; never fewer than `sides`. */
  readonly pairs: number;
  /** The pairs swept different parts, so a flaw only one found is expected, not a disagreement. */
  readonly partitioned: boolean;
  /** The pairs that started a Sweep, in the order they first did. */
  readonly sides: ReadonlyArray<AgreementSide>;
  /** Every pair has swept and none is still running: `found` is final. */
  readonly settled: boolean;
  /** One entry per Vulnerability a pair found, in the order given. */
  readonly entries: ReadonlyArray<AgreementEntry>;
  readonly foundByAll: number;
  readonly foundBySome: number;
  readonly foundPending: number;
  readonly severityDisagreements: number;
}

interface SideSweeps {
  readonly pairing: SweepPairing;
  readonly sweeps: ReadonlyArray<Sweep>;
}

interface Group {
  readonly pairing: SweepPairing;
  readonly sides: Map<TaskId, SideSweeps>;
}

const groupKey = (pairing: SweepPairing) => `${pairing.constellationId}\u0000${pairing.taskId}`;

/** The paired Sweeps by review Task; each group keeps its newest Sweep's pairing. */
const grouped = (sweeps: ReadonlyArray<Sweep>): ReadonlyArray<Group> => {
  const groups = new Map<string, Group>();

  for (const sweep of sweeps) {
    const pairing = sweep.pairing;

    if (pairing === null) continue;

    const key = groupKey(pairing);
    const sides = groups.get(key)?.sides ?? new Map<TaskId, SideSweeps>();
    const earlier = sides.get(pairing.worker)?.sweeps ?? [];

    sides.set(pairing.worker, { pairing, sweeps: [...earlier, sweep] });
    groups.set(key, { pairing, sides });
  }

  return [...groups.values()];
};

const entryOf = (
  vulnerability: Vulnerability,
  sides: ReadonlyArray<AgreementSide>,
  pairs: number
): AgreementEntry | null => {
  const foundBy = sides.flatMap((side): ReadonlyArray<AgreementFind> => {
    const [first, ...rest] = vulnerability.credits.flatMap((credit) =>
      side.sweeps.includes(credit.sweepId) ? [credit.severity] : []
    );

    return first === undefined
      ? []
      : [{ worker: side.worker, severity: rest.reduce(higherSeverity, first) }];
  });

  if (foundBy.length === 0) return null;

  const others = sides.filter((side) => !foundBy.some((find) => find.worker === side.worker));

  const workers = (finished: boolean) =>
    others.flatMap((side) => (side.finished === finished ? [side.worker] : []));

  const pending = workers(false);

  return {
    vulnerabilityId: vulnerability.id,
    foundBy,
    missedBy: workers(true),
    pending,
    found:
      foundBy.length >= pairs
        ? "all"
        : pending.length > 0 || sides.length < pairs
          ? "pending"
          : "some",
    severityDisagreement: new Set(foundBy.map((find) => find.severity)).size > 1,
  };
};

const agreementOf = (
  group: Group,
  vulnerabilities: ReadonlyArray<Vulnerability>
): SweepAgreement => {
  const sides = [...group.sides].map(([worker, side]): AgreementSide => ({
    worker,
    harness: side.pairing.harness,
    model: side.pairing.model,
    ...Struct.pick(side.pairing, ["daybreak"]),
    sweeps: side.sweeps.map((sweep) => sweep.id),
    finished: side.sweeps.every((sweep) => sweep.endedAt !== null),
  }));

  const pairs = Math.max(group.pairing.pairs, sides.length);

  const entries = vulnerabilities.flatMap((vulnerability) => {
    const entry = vulnerability.mergedInto === null ? entryOf(vulnerability, sides, pairs) : null;

    return entry === null ? [] : [entry];
  });

  const count = (found: AgreementEntry["found"]) =>
    entries.filter((entry) => entry.found === found).length;

  return {
    constellationId: group.pairing.constellationId,
    taskId: group.pairing.taskId,
    pairs,
    partitioned: group.pairing.partitioned,
    sides,
    settled: sides.length >= pairs && sides.every((side) => side.finished),
    entries,
    foundByAll: count("all"),
    foundBySome: count("some"),
    foundPending: count("pending"),
    severityDisagreements: entries.filter((entry) => entry.severityDisagreement).length,
  };
};

/**
 * The agreement of each set of paired Sweeps among `sweeps`, oldest first. A Sweep without a
 * `pairing` (a session's own, an imported report) belongs to none.
 */
export const sweepAgreements = (
  vulnerabilities: ReadonlyArray<Vulnerability>,
  sweeps: ReadonlyArray<Sweep>
): ReadonlyArray<SweepAgreement> =>
  grouped(sweeps).map((group) => agreementOf(group, vulnerabilities));
