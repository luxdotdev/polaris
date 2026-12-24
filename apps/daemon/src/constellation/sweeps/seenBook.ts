/** A Workspace's Vulnerabilities as a pair's worker may see them (ADR 0129). */
import {
  DomainEvent,
  type Sweep,
  type SweepId,
  type TaskId,
  type Vulnerability,
  VulnerabilityEvidence,
  type VulnerabilityId,
  type SweepPairing,
  type SessionId,
  reopensFixed,
} from "@polaris/protocol";
import { Match, Predicate } from "effect";
import {
  emptyBook,
  foldVulnerabilityEvent,
  patchSweep,
  patchVulnerability,
  resolveVulnerability,
  sameChainField,
  type VulnerabilityBook,
  type VulnerabilityEvent,
} from "../../store/vulnerabilities.ts";
import type { PairingVisibility } from "./visibility.ts";

const hiddenSweeps = (
  visibility: PairingVisibility,
  sweeps: VulnerabilityBook["sweeps"]
): ReadonlyMap<SweepId, TaskId> => {
  const hidden = new Map<SweepId, TaskId>();

  if (visibility.sides.length === 0) return hidden;

  for (const sweep of sweeps.values()) {
    const review = visibility.hidingSweep(sweep);

    if (review !== null) hidden.set(sweep.id, review);
  }

  return hidden;
};

const HELD_TITLE = "Text held until ";

export const textHeld = (v: Pick<Vulnerability, "title">): boolean =>
  v.title.startsWith(HELD_TITLE);

/** Keep the id so an independent find can credit it, without the sibling's draft. */
const heldDraft = (v: Vulnerability, review: TaskId) => {
  const held = `Held until ${review} settles: more than one Sweep recorded this flaw, and another pair of ${review} wrote its text.`;

  return patchVulnerability(v, {
    title: `${HELD_TITLE}${review} settles`,
    description: held,
    attackScenario: held,
    suggestedFix: null,
    cwe: null,
    evidence: VulnerabilityEvidence.cases.Reasoned.make({}),
    locations: [],
    fingerprints: [],
    links: [],
    credits: [],
    preExisting: false,
  });
};

interface Projection {
  readonly visibility: PairingVisibility;
  readonly hidden: ReadonlyMap<SweepId, TaskId>;
  readonly siblings: ReadonlySet<SweepId>;
  readonly published: ReadonlySet<SweepId>;
  readonly ids: ReadonlySet<VulnerabilityId>;
  readonly sweeps: ReadonlySet<SweepId>;
}

const hidesWrite = (
  view: Projection,
  pairing: SweepPairing | null | undefined,
  sessionId: SessionId | null,
  at: string
) =>
  pairing === undefined
    ? sessionId !== null && view.visibility.hidesLegacyContribution(sessionId, at)
    : pairing !== null && view.visibility.hidesContributionBy(pairing, at);

const updatePairing = (
  e: Extract<VulnerabilityEvent, { readonly _tag: "VulnerabilityUpdated" }>
) => {
  if (e.pairing !== undefined) return e.pairing;
  const legacy = e.fix?.pairing;

  return legacy?.round === undefined ? undefined : legacy;
};

const hasPublishedCredit = (v: Vulnerability | undefined, published: ReadonlySet<SweepId>) =>
  v?.credits.some((credit) => published.has(credit.sweepId)) === true;

export interface SeenEventEntry {
  readonly event: VulnerabilityEvent;
  readonly occurredAt: string;
}

type Entry = SeenEventEntry;

// Filter the inputs to the fold, before merging fields, taking the last value or applying caps.
const readEvent = (view: Projection, book: VulnerabilityBook, { event, occurredAt }: Entry) => {
  const apply = (visible: VulnerabilityEvent) => foldVulnerabilityEvent(book, visible, occurredAt);

  return Match.valueTags(event, {
    SweepStarted: (e) => (view.sweeps.has(e.sweep.id) ? apply(e) : book),
    SweepFinished: (e) => foldVulnerabilityEvent(book, e, occurredAt, view.sweeps.has(e.sweepId)),
    VulnerabilityRecorded: ({ vulnerability: v }) => {
      if (!view.ids.has(v.id)) return book;
      const first = v.credits[0];
      const author = first === undefined ? undefined : view.hidden.get(first.sweepId);

      return apply(
        DomainEvent.cases.VulnerabilityRecorded.make({
          vulnerability: author === undefined ? v : heldDraft(v, author),
        })
      );
    },
    VulnerabilityFound: (e) => {
      const visible = resolveVulnerability(book, e.vulnerabilityId);

      if (visible === undefined || view.hidden.has(e.sweepId)) return book;
      const reopens = reopensFixed(visible, e.sweepId);

      return apply(
        reopens === e.reopens ? e : DomainEvent.cases.VulnerabilityFound.make({ ...e, reopens })
      );
    },
    VulnerabilityUpdated: (e) =>
      hidesWrite(view, updatePairing(e), e.sessionId, e.fix?.at ?? occurredAt) ? book : apply(e),
    VulnerabilityDismissalProposed: (e) =>
      hidesWrite(view, e.pairing, e.proposal.sessionId, occurredAt) ? book : apply(e),
    VulnerabilityFixed: (e) => {
      const record = resolveVulnerability(book, e.vulnerabilityId);

      return view.hidden.has(e.sweepId) &&
        !(view.siblings.has(e.sweepId) && hasPublishedCredit(record, view.published))
        ? book
        : apply(e);
    },
    VulnerabilityDismissed: apply,
    VulnerabilityReopened: apply,
    VulnerabilitiesMerged: (e) =>
      hidesWrite(view, e.pairing, e.sessionId, occurredAt) ? book : apply(e),
  });
};

const seenSweep = (sweep: Sweep, shown: ReadonlySet<VulnerabilityId>): Sweep => {
  const kept = (ids: ReadonlyArray<VulnerabilityId>) => ids.filter((id) => shown.has(id));

  return patchSweep(sweep, {
    found: kept(sweep.found),
    noLongerFound: kept(sweep.noLongerFound),
    fixed: kept(sweep.fixed),
    ...sameChainField(sweep.sameChain && kept(sweep.sameChain)),
  });
};

/** A hidden Sweep written by a sibling pair of one of the caller's own running reviews. */
export const siblingHiddenSweep = (visibility: PairingVisibility, sweep: Sweep): boolean => {
  const { pairing } = sweep;

  return (
    pairing != null &&
    visibility.hidingSweep(sweep) !== null &&
    visibility.sides.some(
      (side) =>
        side.own.size > 0 &&
        side.constellationId === pairing.constellationId &&
        side.review === pairing.taskId &&
        side.siblings.has(pairing.worker)
    )
  );
};

const recordIds = (book: VulnerabilityBook) =>
  new Set([...book.vulnerabilities.values()].flatMap((v) => [v.id, ...v.merged]));

/** Replay visible contributions, then apply the checkout's record and Sweep membership. */
export const seenBook = (
  visibility: PairingVisibility,
  book: VulnerabilityBook,
  workspaceSweeps: VulnerabilityBook["sweeps"],
  events: ReadonlyArray<Entry>
): VulnerabilityBook => {
  if (visibility.sides.length === 0) return book;
  const hidden = hiddenSweeps(visibility, workspaceSweeps);

  const view = {
    visibility,
    hidden,
    siblings: new Set(
      [...workspaceSweeps.values()].flatMap((sweep) =>
        siblingHiddenSweep(visibility, sweep) ? [sweep.id] : []
      )
    ),
    published: new Set(
      [...workspaceSweeps.values()].flatMap((sweep) =>
        visibility.publishedSweep(sweep) ? [sweep.id] : []
      )
    ),
    ids: recordIds(book),
    sweeps: new Set([...book.sweeps.keys()].filter((id) => !hidden.has(id))),
  };

  const projected = events.reduce((next, e) => readEvent(view, next, e), emptyBook);
  const vulnerabilities = new Map<VulnerabilityId, Vulnerability>();

  for (const [id, v] of projected.vulnerabilities) {
    const stored = book.vulnerabilities.get(id);
    const inScope = v.credits.some((credit) => view.sweeps.has(credit.sweepId));
    const withoutCredits = v.credits.length === 0 && stored?.credits.length === 0 && !textHeld(v);

    if (inScope || withoutCredits)
      vulnerabilities.set(
        id,
        v.fixedBy !== null && hidden.has(v.fixedBy) ? patchVulnerability(v, { fixedBy: null }) : v
      );
  }

  const shown = new Set(vulnerabilities.keys());
  const sweeps = new Map<SweepId, Sweep>();

  for (const [id, sweep] of projected.sweeps) sweeps.set(id, seenSweep(sweep, shown));

  return { vulnerabilities, sweeps };
};

const seedBlindMatch = (
  book: VulnerabilityBook,
  id: VulnerabilityId,
  hidden: ReadonlyMap<SweepId, TaskId>,
  history: ReadonlyArray<Entry>
): VulnerabilityBook => {
  const origin = history.find(
    (entry) =>
      Predicate.isTagged(entry.event, "VulnerabilityRecorded") &&
      entry.event.vulnerability.id === id
  );

  if (origin === undefined || !Predicate.isTagged(origin.event, "VulnerabilityRecorded"))
    return book;
  const v = origin.event.vulnerability;
  const first = v.credits[0];
  const author = first === undefined ? undefined : hidden.get(first.sweepId);

  return author === undefined
    ? book
    : foldVulnerabilityEvent(
        book,
        DomainEvent.cases.VulnerabilityRecorded.make({ vulnerability: heldDraft(v, author) }),
        origin.occurredAt
      );
};

/**
 * Fold newly committed events onto an already-projected Workspace book without replaying history.
 * Used by the agent choke point after a commit so every call replays at most once.
 */
export const applySeenEvents = (
  visibility: PairingVisibility,
  visibleAll: VulnerabilityBook,
  workspaceSweeps: VulnerabilityBook["sweeps"],
  entries: ReadonlyArray<Entry>,
  history: ReadonlyArray<Entry>
): VulnerabilityBook => {
  if (entries.length === 0) return visibleAll;

  if (visibility.sides.length === 0)
    return entries.reduce(
      (next, { event, occurredAt }) => foldVulnerabilityEvent(next, event, occurredAt),
      visibleAll
    );

  const hidden = hiddenSweeps(visibility, workspaceSweeps);

  const view: Projection = {
    visibility,
    hidden,
    siblings: new Set(
      [...workspaceSweeps.values()].flatMap((sweep) =>
        siblingHiddenSweep(visibility, sweep) ? [sweep.id] : []
      )
    ),
    published: new Set(
      [...workspaceSweeps.values()].flatMap((sweep) =>
        visibility.publishedSweep(sweep) ? [sweep.id] : []
      )
    ),
    ids: new Set([
      ...recordIds(visibleAll),
      ...entries.flatMap(({ event }) =>
        Predicate.isTagged(event, "VulnerabilityRecorded") ? [event.vulnerability.id] : []
      ),
    ]),
    sweeps: new Set([...workspaceSweeps.keys()].filter((id) => !hidden.has(id))),
  };

  let next = visibleAll;

  for (const entry of entries) {
    if (
      Predicate.isTagged(entry.event, "VulnerabilityFound") &&
      !hidden.has(entry.event.sweepId) &&
      resolveVulnerability(next, entry.event.vulnerabilityId) === undefined
    )
      next = seedBlindMatch(next, entry.event.vulnerabilityId, hidden, history);

    next = readEvent(view, next, entry);
  }

  const vulnerabilities = new Map<VulnerabilityId, Vulnerability>();

  for (const [id, v] of next.vulnerabilities)
    vulnerabilities.set(
      id,
      v.fixedBy !== null && hidden.has(v.fixedBy) ? patchVulnerability(v, { fixedBy: null }) : v
    );

  const shown = new Set(vulnerabilities.keys());
  const sweeps = new Map<SweepId, Sweep>();

  for (const [id, sweep] of next.sweeps) sweeps.set(id, seenSweep(sweep, shown));

  return { vulnerabilities, sweeps };
};
