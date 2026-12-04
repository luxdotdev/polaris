/** A Workspace's Vulnerabilities as a pair's worker may see them while its review Task runs (ENG-1102). */
import {
  highestSeverity,
  type SessionId,
  Sweep,
  type SweepId,
  type TaskId,
  Vulnerability,
  VulnerabilityEvidence,
  type VulnerabilityId,
  VulnerabilityLink,
} from "@polaris/protocol";
import { resolveVulnerability, type VulnerabilityBook } from "../../store/vulnerabilities.ts";
import type { PairingVisibility } from "./visibility.ts";

/** The sibling pairs' Sweeps in the book, each with the review Task that hides it. */
export const hiddenSweeps = (
  visibility: PairingVisibility,
  book: VulnerabilityBook
): ReadonlyMap<SweepId, TaskId> => {
  const hidden = new Map<SweepId, TaskId>();

  if (visibility.sides.length === 0) return hidden;

  for (const sweep of book.sweeps.values()) {
    const review = visibility.hidingSweep(sweep);

    if (review !== null) hidden.set(sweep.id, review);
  }

  return hidden;
};

const creditedOnlyBy = (v: Vulnerability, hidden: ReadonlyMap<SweepId, TaskId>) =>
  v.credits.length > 0 && v.credits.every((credit) => hidden.has(credit.sweepId));

/**
 * Only the caller's sibling pairs found this record, so the caller may not see it. One a Sweep
 * from before the review, another session's or the caller's own also found stays visible.
 */
export const hidesVulnerability = (
  visibility: PairingVisibility,
  book: VulnerabilityBook,
  v: Vulnerability
): boolean => creditedOnlyBy(v, hiddenSweeps(visibility, book));

const HELD_TITLE = "Text held until ";

/** A record of the seen book whose text another pair wrote, so it is not shown yet. */
export const textHeld = (v: Pick<Vulnerability, "title">): boolean =>
  v.title.startsWith(HELD_TITLE);

const held = (review: TaskId) =>
  `Held until ${review} settles: more than one Sweep recorded this flaw, and another pair of ${review} wrote its text.`;

type Text = Pick<
  Vulnerability,
  "title" | "description" | "attackScenario" | "suggestedFix" | "cwe" | "evidence"
>;

/** The text another pair wrote first stays theirs until the review settles, whoever else found the flaw. */
const textOf = (v: Vulnerability, writtenBy: TaskId | undefined): Text =>
  writtenBy === undefined
    ? {
        title: v.title,
        description: v.description,
        attackScenario: v.attackScenario,
        suggestedFix: v.suggestedFix,
        cwe: v.cwe,
        evidence: v.evidence,
      }
    : {
        title: `${HELD_TITLE}${writtenBy} settles`,
        description: held(writtenBy),
        attackScenario: held(writtenBy),
        suggestedFix: null,
        cwe: null,
        evidence: VulnerabilityEvidence.cases.Reasoned.make({}),
      };

/** A record the caller may see, without what only its sibling pairs added to it. */
const seenVulnerability = (
  v: Vulnerability,
  hidden: ReadonlyMap<SweepId, TaskId>,
  siblings: ReadonlySet<SessionId>
): Vulnerability => {
  const credits = v.credits.filter((credit) => !hidden.has(credit.sweepId));
  const first = v.credits[0];
  const text = textOf(v, first === undefined ? undefined : hidden.get(first.sweepId));
  // A sibling's Sweep no longer finding it is that pair's result: the caller re-checks it as Open.
  const fixedBySibling = v.fixedBy !== null && hidden.has(v.fixedBy);

  return new Vulnerability({
    id: v.id,
    workspaceId: v.workspaceId,
    title: text.title,
    severity: highestSeverity(credits) ?? v.severity,
    locations: v.locations,
    description: text.description,
    attackScenario: text.attackScenario,
    suggestedFix: text.suggestedFix,
    evidence: text.evidence,
    cwe: text.cwe,
    status: fixedBySibling ? "open" : v.status,
    dismissal: v.dismissal,
    proposedDismissal:
      v.proposedDismissal !== null && siblings.has(v.proposedDismissal.sessionId)
        ? null
        : v.proposedDismissal,
    fingerprints: v.fingerprints,
    credits,
    fixes: v.fixes.filter((fix) => !siblings.has(fix.sessionId)),
    fixedBy: fixedBySibling ? null : v.fixedBy,
    links: v.links.filter(
      (link) => !VulnerabilityLink.guards.Session(link) || !siblings.has(link.sessionId)
    ),
    mergedInto: v.mergedInto,
    merged: v.merged,
    recordedAt: v.recordedAt,
    updatedAt: v.updatedAt,
  });
};

const seenSweep = (sweep: Sweep, shown: ReadonlySet<VulnerabilityId>): Sweep => {
  const kept = (ids: ReadonlyArray<VulnerabilityId>) => ids.filter((id) => shown.has(id));

  return new Sweep({
    id: sweep.id,
    workspaceId: sweep.workspaceId,
    sessionId: sweep.sessionId,
    harness: sweep.harness,
    model: sweep.model,
    source: sweep.source,
    scope: sweep.scope,
    coverage: sweep.coverage,
    found: kept(sweep.found),
    noLongerFound: kept(sweep.noLongerFound),
    fixed: kept(sweep.fixed),
    startedAt: sweep.startedAt,
    endedAt: sweep.endedAt,
    pairing: sweep.pairing,
  });
};

/**
 * The book as the caller may see it: no sibling pair's Sweep, no record only sibling pairs
 * found, and on the records left no credit, Severity, fix, link or proposal of theirs.
 */
export const seenBook = (
  visibility: PairingVisibility,
  book: VulnerabilityBook
): VulnerabilityBook => {
  const hidden = hiddenSweeps(visibility, book);

  if (hidden.size === 0) return book;

  const siblings = new Set(
    [...hidden.keys()].flatMap((id) => {
      const session = book.sweeps.get(id)?.sessionId;

      return session == null ? [] : [session];
    })
  );

  const vulnerabilities = new Map<VulnerabilityId, Vulnerability>();

  for (const [id, v] of book.vulnerabilities) {
    // A merged-away record follows the one it was merged into.
    const standing = resolveVulnerability(book, id) ?? v;

    if (!creditedOnlyBy(standing, hidden))
      vulnerabilities.set(id, seenVulnerability(v, hidden, siblings));
  }

  const shown = new Set(vulnerabilities.keys());
  const sweeps = new Map<SweepId, Sweep>();

  for (const [id, sweep] of book.sweeps)
    if (!hidden.has(id)) sweeps.set(id, seenSweep(sweep, shown));

  return { vulnerabilities, sweeps };
};
