/** Linked Risk Findings follow their Vulnerability's Severity and merges (ENG-1096). */
import { DomainEvent, type VulnerabilityId, VulnerabilityLink } from "@polaris/protocol";
import {
  foldVulnerabilityEvent,
  isVulnerabilityEvent,
  resolveVulnerability,
  type VulnerabilityBook,
} from "../store/vulnerabilities.ts";

/** The records a decided event may move: only a find and a merge change a Severity. */
const moved = (event: DomainEvent): ReadonlyArray<VulnerabilityId> => {
  if (DomainEvent.guards.VulnerabilityFound(event)) return [event.vulnerabilityId];

  return DomainEvent.guards.VulnerabilitiesMerged(event) ? [event.from, event.into] : [];
};

/**
 * What `decided` changes for the Risk Findings linked in `book`, to commit with it. `follows`
 * leaves alone a Finding linked to another record since: a record keeps its older links.
 */
export const linkedFindingEvents = (
  book: VulnerabilityBook,
  decided: ReadonlyArray<DomainEvent>,
  at: string
): ReadonlyArray<DomainEvent> => {
  const linked = [...new Set(decided.flatMap(moved))].flatMap((id) => {
    const before = resolveVulnerability(book, id);

    return before?.links.some(VulnerabilityLink.guards.RiskFinding) === true ? [before] : [];
  });

  if (linked.length === 0) return [];

  const after = decided
    .filter(isVulnerabilityEvent)
    .reduce((next, event) => foldVulnerabilityEvent(next, event, at), book);

  return [...new Set(linked)].flatMap((before) => {
    const now = resolveVulnerability(after, before.id);

    if (now === undefined || (now.id === before.id && now.severity === before.severity)) return [];

    return before.links.filter(VulnerabilityLink.guards.RiskFinding).map((link) =>
      DomainEvent.cases.RiskFindingLinked.make({
        summaryId: link.summaryId,
        findingId: link.findingId,
        vulnerabilityId: now.id,
        severity: now.severity,
        follows: before.id,
      })
    );
  });
};
