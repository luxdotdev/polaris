/**
 * A Sweep's coverage (Paper V3): checked and found nothing, found, and not checked, as a neutral
 * segmented bar; and the parts of the Workspace no Sweep has checked yet.
 */
import type { Sweep, SweepId, Vulnerability } from "@polaris/protocol";

export interface CoverageParts {
  readonly clean: number;
  readonly found: number;
  readonly notChecked: number;
}

/** Null while the Sweep runs: it reports coverage when it finishes. */
export const coverageParts = (sweep: Sweep): CoverageParts | null =>
  sweep.coverage === null
    ? null
    : {
        clean: sweep.coverage.clean.length,
        found: sweep.found.length,
        notChecked: sweep.coverage.notChecked.length,
      };

/** "22 checked · 3 not checked". */
export const coverageSummary = (parts: CoverageParts) =>
  `${parts.clean + parts.found} checked · ${parts.notChecked} not checked`;

/** "23 of 26 checked": a sweep row's short form. */
export const coverageShort = (parts: CoverageParts) => {
  const checked = parts.clean + parts.found;

  return `${checked} of ${checked + parts.notChecked} checked`;
};

/** Each part's share of the bar, as percentages summing to 100 (all zero for an empty one). */
export const coverageShares = (parts: CoverageParts): CoverageParts => {
  const total = parts.clean + parts.found + parts.notChecked;

  if (total === 0) return { clean: 0, found: 0, notChecked: 0 };

  return {
    clean: (parts.clean / total) * 100,
    found: (parts.found / total) * 100,
    notChecked: (parts.notChecked / total) * 100,
  };
};

/**
 * What a finished Sweep said it did not check and no other Sweep checked since, newest
 * report first: the sidebar's "No sweep has checked" and "Sweep what's unchecked".
 */
export const uncheckedParts = (sweeps: ReadonlyArray<Sweep>): ReadonlyArray<string> => {
  const checked = new Set(sweeps.flatMap((s) => s.coverage?.clean ?? []));
  const seen = new Set<string>();

  return sweeps.toReversed().flatMap((s) =>
    (s.coverage?.notChecked ?? []).filter((part) => {
      if (checked.has(part) || seen.has(part)) return false;
      seen.add(part);

      return true;
    })
  );
};

/** The records a Sweep found, with the Severity it gave each (its credit). */
export const foundBy = (sweepId: SweepId, vulnerabilities: ReadonlyArray<Vulnerability>) =>
  vulnerabilities.flatMap((v) => {
    const credit = v.credits.find((c) => c.sweepId === sweepId);

    return credit === undefined ? [] : [{ vulnerability: v, severity: credit.severity }];
  });

/** The prompt a new Sweep starts with: the scope, and the tools that record it. */
export const sweepPrompt = (scope: string) =>
  [
    `Run a security sweep of ${scope}.`,
    "Call sweep_start with that scope first. Record each flaw you find with vulnerability_record, with evidence that shows it happening where you can (a failing test, a reproduction), else as Reasoned.",
    "Re-check the open vulnerabilities sweep_start lists in your scope. When you finish, call sweep_finish with what you checked and found nothing in (clean), what you did not get to (notChecked), and those you no longer find (noLongerFinds).",
  ].join("\n\n");

export const WHOLE_WORKSPACE = "the whole workspace";
