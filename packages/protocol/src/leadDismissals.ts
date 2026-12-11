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
import type { Severity } from "./review.ts";
import { recordNumber, type Vulnerability } from "./vulnerabilities.ts";

export interface LeadDismissedEntry {
  readonly id: VulnerabilityId;
  readonly severity: Severity;
  readonly reason: string;
  readonly note: string;
  /** The user reopened it since: it counts again. */
  readonly reopened: boolean;
}

/**
 * Every record in `vulnerabilities` that a Lead of `constellationId` dismissed, reopened or
 * not: standing ones first, then the newest dismissal first. Merged-away records stay listed
 * under the record id the Lead dismissed (ADR 0146).
 */
export const leadDismissalsOf = (
  vulnerabilities: ReadonlyArray<Vulnerability>,
  constellationId: ConstellationId
): ReadonlyArray<LeadDismissedEntry> =>
  vulnerabilities
    .flatMap((vulnerability) => {
      const last = vulnerability.lastLeadDismissal;

      return last === undefined || last.dismissal.lead.constellationId !== constellationId
        ? []
        : [{ vulnerability, last }];
    })
    .toSorted(
      (a, b) =>
        Number(a.last.reopenedAt !== null) - Number(b.last.reopenedAt !== null) ||
        b.last.at.localeCompare(a.last.at) ||
        recordNumber(a.vulnerability.id) - recordNumber(b.vulnerability.id)
    )
    .map(({ vulnerability, last }) => ({
      id: vulnerability.id,
      severity: vulnerability.severity,
      reason: last.reason,
      note: last.note,
      reopened: last.reopenedAt !== null,
    }));

const cut = (note: string) =>
  note.length <= LEAD_DISMISSED_NOTE_MAX ? note : `${note.slice(0, LEAD_DISMISSED_NOTE_MAX - 1)}…`;

/** `entries` as a count reading carries them: the first `LEAD_DISMISSED_MAX`, notes cut, and the total. */
export const leadDismissedReading = (entries: ReadonlyArray<LeadDismissedEntry>) => ({
  leadDismissed: entries
    .slice(0, LEAD_DISMISSED_MAX)
    .map((entry) => ({ ...entry, note: cut(entry.note) })),
  leadDismissedTotal: entries.length,
});
