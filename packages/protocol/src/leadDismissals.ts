/**
 * A Lead's dismissals as reports list them (ADR 0146): read from the records' own
 * `lastLeadDismissal`, so a reopened one and one made outside a count Loop are still listed.
 */
import {
  type ConstellationId,
  LEAD_DISMISSED_MAX,
  LEAD_DISMISSED_NOTE_MAX,
} from "./constellation/domain.ts";
import type { VulnerabilityId } from "./ids.ts";
import { Severity, SEVERITY_RANK } from "./review.ts";
import { recordNumber, type Vulnerability } from "./vulnerabilities.ts";

export interface LeadDismissedEntry {
  readonly id: VulnerabilityId;
  readonly severity: Severity;
  readonly reason: string;
  readonly note: string;
  /** The user reopened it since: it counts again. */
  readonly reopened: boolean;
  /** V-412: the Lead of this other Constellation made it; absent when the listing's own did. */
  readonly by?: ConstellationId;
}

/**
 * Every record in `vulnerabilities` that a Lead of `constellationId` dismissed, reopened or
 * not: highest Severity first, so a cut list never drops a higher one for a lower (V-398); then
 * standing ones, then the newest. Merged-away records stay listed under their dismissed id.
 */
export const leadDismissalsOf = (
  vulnerabilities: ReadonlyArray<Vulnerability>,
  constellationId: ConstellationId
): ReadonlyArray<LeadDismissedEntry> =>
  listed(vulnerabilities, constellationId, (by) => by === constellationId);

/**
 * Every Lead dismissal in `vulnerabilities`, a Loop's library, whichever Constellation's Lead
 * made it (V-412); one another Constellation's Lead made names it in `by`. Ordered as above.
 */
export const libraryLeadDismissals = (
  vulnerabilities: ReadonlyArray<Vulnerability>,
  own: ConstellationId
): ReadonlyArray<LeadDismissedEntry> => listed(vulnerabilities, own, () => true);

const listed = (
  vulnerabilities: ReadonlyArray<Vulnerability>,
  own: ConstellationId,
  keep: (by: ConstellationId) => boolean
): ReadonlyArray<LeadDismissedEntry> =>
  vulnerabilities
    .flatMap((vulnerability) => {
      const last = vulnerability.lastLeadDismissal;

      return last === undefined || !keep(last.dismissal.lead.constellationId)
        ? []
        : [{ vulnerability, last }];
    })
    .toSorted(
      (a, b) =>
        SEVERITY_RANK[a.vulnerability.severity] - SEVERITY_RANK[b.vulnerability.severity] ||
        Number(a.last.reopenedAt !== null) - Number(b.last.reopenedAt !== null) ||
        b.last.at.localeCompare(a.last.at) ||
        recordNumber(a.vulnerability.id) - recordNumber(b.vulnerability.id)
    )
    .map(({ vulnerability, last }) => {
      const entry: LeadDismissedEntry = {
        id: vulnerability.id,
        severity: vulnerability.severity,
        reason: last.reason,
        note: last.note,
        reopened: last.reopenedAt !== null,
      };

      const by = last.dismissal.lead.constellationId;

      return by === own ? entry : { ...entry, by };
    });

const cut = (note: string) =>
  note.length <= LEAD_DISMISSED_NOTE_MAX ? note : `${note.slice(0, LEAD_DISMISSED_NOTE_MAX - 1)}…`;

/** How many of `entries` are at each Severity, highest first; Severities with none left out. */
export const severityCounts = (entries: ReadonlyArray<{ readonly severity: Severity }>) =>
  Severity.literals
    .toSorted((a, b) => SEVERITY_RANK[a] - SEVERITY_RANK[b])
    .map((severity) => ({
      severity,
      count: entries.filter((entry) => entry.severity === severity).length,
    }))
    .filter(({ count }) => count > 0);

/** How many records are at one Severity. */
export interface SeverityTally {
  readonly severity: Severity;
  readonly count: number;
}

/** What a cut list left out: how many at each Severity, and how many no Severity is known for. */
export interface LeftOut {
  readonly bySeverity: ReadonlyArray<SeverityTally>;
  /** Readings from before V-398 count no Severities, so all of theirs are here. */
  readonly unknown: number;
}

/** The `more` entries left out of `shown`, from `all`, how many there are at each Severity. */
export const leftOutOf = (
  shown: ReadonlyArray<{ readonly severity: Severity }>,
  all: ReadonlyArray<SeverityTally>,
  more: number
): LeftOut => {
  const bySeverity = all.flatMap(({ severity, count }) => {
    const left = count - shown.filter((entry) => entry.severity === severity).length;

    return left > 0 ? [{ severity, count: left }] : [];
  });

  const counted = bySeverity.reduce((sum, { count }) => sum + count, 0);

  return { bySeverity, unknown: Math.max(0, more - counted) };
};

/**
 * `entries` as a count reading carries them: the first `LEAD_DISMISSED_MAX` by Severity, notes
 * cut, the total and how many at each Severity, so a cut list says what it left out.
 */
export const leadDismissedReading = (entries: ReadonlyArray<LeadDismissedEntry>) => ({
  leadDismissed: entries
    .toSorted((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity])
    .slice(0, LEAD_DISMISSED_MAX)
    .map((entry) => ({ ...entry, note: cut(entry.note) })),
  leadDismissedTotal: entries.length,
  leadDismissedBySeverity: severityCounts(entries),
});
