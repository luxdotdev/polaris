/**
 * Vulnerabilities and Sweeps in the read model (ADR 0123): each Workspace's book, folded
 * from its Vulnerability events. The decider in `../vulnerabilities/` validates against it.
 */
import {
  type AddedBytes,
  checkFix,
  type Dismissal,
  type DomainEvent,
  type EvidenceAttachment,
  higherSeverity,
  LeadDismissalRecord,
  highestSeverity,
  recordNumber,
  reopensFixed,
  type SessionId,
  Sweep,
  SweepCredit,
  type SweepId,
  Vulnerability,
  VulnerabilityEvidence,
  type VulnerabilityId,
  VulnerabilityLink,
  type VulnerabilityLocation,
  VULNERABILITY_EVENT_TAGS,
  VULNERABILITY_LIMITS,
  type WorkspaceId,
} from "@polaris/protocol";
import { Match } from "effect";

/** One Workspace's Vulnerabilities (merged-away records included) and Sweeps, in the order numbered. */
export interface VulnerabilityBook {
  readonly vulnerabilities: ReadonlyMap<VulnerabilityId, Vulnerability>;
  readonly sweeps: ReadonlyMap<SweepId, Sweep>;
}

export const emptyBook: VulnerabilityBook = { vulnerabilities: new Map(), sweeps: new Map() };

// Checkout books share projected records; attribution stays off the public Vulnerability shape.
const verifiedAttribution = new WeakSet<Vulnerability>();

/** Whether every observation was verified and its locations are still represented in the record. */
export const hasVerifiedAttribution = (v: Vulnerability): boolean => verifiedAttribution.has(v);

/** Attach projection metadata to a newly folded or hydrated record. */
export const withVerifiedAttribution = (v: Vulnerability, verified: boolean): Vulnerability => {
  if (
    verified &&
    v.preExisting === true &&
    v.locations.length > 0 &&
    v.locations.length <= VULNERABILITY_LIMITS.locations
  )
    verifiedAttribution.add(v);

  return v;
};

export type VulnerabilityEvent = Extract<
  DomainEvent,
  { readonly _tag: (typeof VULNERABILITY_EVENT_TAGS)[number] }
>;

const TAGS: ReadonlySet<string> = new Set(VULNERABILITY_EVENT_TAGS);

export const isVulnerabilityEvent = (event: DomainEvent): event is VulnerabilityEvent =>
  TAGS.has(event._tag);

/** The Workspace a Vulnerability event belongs to. */
export const workspaceOf = (event: VulnerabilityEvent): WorkspaceId =>
  Match.valueTags(event, {
    SweepStarted: ({ sweep }) => sweep.workspaceId,
    SweepFinished: (e) => e.workspaceId,
    VulnerabilityRecorded: ({ vulnerability }) => vulnerability.workspaceId,
    VulnerabilityFound: (e) => e.workspaceId,
    VulnerabilityUpdated: (e) => e.workspaceId,
    VulnerabilityDismissalProposed: (e) => e.workspaceId,
    VulnerabilityDismissed: (e) => e.workspaceId,
    VulnerabilityReopened: (e) => e.workspaceId,
    VulnerabilityFixed: (e) => e.workspaceId,
    VulnerabilitiesMerged: (e) => e.workspaceId,
  });

/** The record `id` names now: itself, or the one it was merged into. */
export const resolveVulnerability = (
  book: VulnerabilityBook,
  id: VulnerabilityId
): Vulnerability | undefined => {
  const found = book.vulnerabilities.get(id);

  if (found === undefined || found.mergedInto === null) return found;

  return book.vulnerabilities.get(found.mergedInto);
};

/** The Workspace's Vulnerabilities as lists show them: no merged-away record. */
export const listed = (book: VulnerabilityBook): ReadonlyArray<Vulnerability> =>
  [...book.vulnerabilities.values()].filter((v) => v.mergedInto === null);

/** The listed Vulnerability holding one of `fingerprints`, oldest first. */
export const byFingerprint = (
  book: VulnerabilityBook,
  fingerprints: ReadonlyArray<string>
): Vulnerability | undefined =>
  listed(book).find((v) => v.fingerprints.some((f) => fingerprints.includes(f)));

// ── Patching ────────────────────────────────────────────────────────────────

type VulnerabilityPatch = Partial<typeof Vulnerability.Type>;

type ProjectionPatch = VulnerabilityPatch & { readonly retainsAttribution?: boolean };

export const originField = (preExisting: Vulnerability["preExisting"]) =>
  preExisting === undefined ? {} : { preExisting };

export type SweepCheckout = Pick<Sweep, "worktreeId" | "checkoutGeneration" | "checkoutIdentity">;

export const checkoutFields = ({
  worktreeId,
  checkoutGeneration,
  checkoutIdentity,
}: SweepCheckout): SweepCheckout => {
  if (worktreeId === undefined) return {};

  const checkout = { worktreeId };

  if (checkoutGeneration !== undefined) Object.assign(checkout, { checkoutGeneration });

  if (checkoutIdentity !== undefined) Object.assign(checkout, { checkoutIdentity });

  return checkout;
};

/** ADR 0146: the last Lead dismissal, kept after a reopen; absent until a Lead dismisses it. */
const lastLeadField = (last: LeadDismissalRecord | undefined) =>
  last === undefined ? {} : { lastLeadDismissal: last };

/** A Lead dismissal the record kept, marked reopened `at` unless it already was. */
const reopenedLead = (last: LeadDismissalRecord | undefined, at: string) =>
  last === undefined || last.reopenedAt !== null
    ? lastLeadField(last)
    : lastLeadField(
        new LeadDismissalRecord({
          dismissal: last.dismissal,
          reason: last.reason,
          note: last.note,
          at: last.at,
          reopenedAt: at,
        })
      );

/** What a dismissal leaves on the record: the Lead's is kept for the reports (ADR 0146). */
const leadRecordOf = (dismissal: Dismissal) =>
  dismissal.lead === null
    ? {}
    : lastLeadField(
        new LeadDismissalRecord({
          dismissal: dismissal.lead,
          reason: dismissal.reason,
          note: dismissal.note ?? "",
          at: dismissal.at,
          reopenedAt: null,
        })
      );

const agreementField = (agreement: Vulnerability["labelAgreement"]) =>
  agreement === undefined ? {} : { labelAgreement: agreement };

/** ADR 0129: `v`'s Lead agreement, voided unless what the Lead agreed to still stands. */
const keptAgreement = (v: Vulnerability, stands: boolean) =>
  agreementField(v.labelAgreement === undefined || stands ? v.labelAgreement : null);

/** The Sweep that first recorded `v`, kept across later finds and merges (ADR 0146). */
export const firstSweepOf = (v: Vulnerability): SweepId | undefined =>
  v.firstSweep ?? v.credits[0]?.sweepId;

/** The session whose Sweep first recorded `v`; null for an import the user ran. */
const finderOf = (book: VulnerabilityBook, v: Vulnerability) => {
  const first = firstSweepOf(v);

  return first === undefined ? null : book.sweeps.get(first)?.sessionId;
};

const firstSweepField = (firstSweep: SweepId | undefined) =>
  firstSweep === undefined ? {} : { firstSweep };

/** ADR 0146: set for good by the user's first reopen; absent, never false, otherwise. */
const userReopenedField = (reopened: boolean) => (reopened ? { reopenedByUser: true } : {});

export const patchVulnerability = (v: Vulnerability, patch: VulnerabilityPatch): Vulnerability =>
  new Vulnerability({
    id: v.id,
    workspaceId: v.workspaceId,
    title: v.title,
    ...originField(v.preExisting),
    ...agreementField(v.labelAgreement),
    severity: v.severity,
    locations: v.locations,
    description: v.description,
    attackScenario: v.attackScenario,
    suggestedFix: v.suggestedFix,
    evidence: v.evidence,
    cwe: v.cwe,
    status: v.status,
    dismissal: v.dismissal,
    proposedDismissal: v.proposedDismissal,
    ...userReopenedField(v.reopenedByUser === true),
    ...lastLeadField(v.lastLeadDismissal),
    fingerprints: v.fingerprints,
    credits: v.credits,
    ...firstSweepField(v.firstSweep),
    ...(v.suggestedFixBy === undefined ? undefined : { suggestedFixBy: v.suggestedFixBy }),
    ...(v.addedBytes === undefined ? undefined : { addedBytes: v.addedBytes }),
    fixes: v.fixes,
    fixedBy: v.fixedBy,
    links: v.links,
    mergedInto: v.mergedInto,
    merged: v.merged,
    recordedAt: v.recordedAt,
    updatedAt: v.updatedAt,
    ...patch,
  });

export const sameChainField = (sameChain: Sweep["sameChain"]) =>
  sameChain === undefined ? {} : { sameChain };

export const patchSweep = (sweep: Sweep, patch: Partial<typeof Sweep.Type>): Sweep =>
  new Sweep({
    id: sweep.id,
    workspaceId: sweep.workspaceId,
    sessionId: sweep.sessionId,
    ...checkoutFields(sweep),
    harness: sweep.harness,
    model: sweep.model,
    source: sweep.source,
    scope: sweep.scope,
    coverage: sweep.coverage,
    found: sweep.found,
    noLongerFound: sweep.noLongerFound,
    fixed: sweep.fixed,
    startedAt: sweep.startedAt,
    endedAt: sweep.endedAt,
    pairing: sweep.pairing,
    ...sameChainField(sweep.sameChain),
    ...(sweep.loopOrigin === undefined ? patch : { loopOrigin: sweep.loopOrigin, ...patch }),
  });

const changeVulnerability = (
  book: VulnerabilityBook,
  id: VulnerabilityId,
  at: string,
  patch: (v: Vulnerability) => ProjectionPatch
): VulnerabilityBook => {
  const v = book.vulnerabilities.get(id);

  if (v === undefined) return book;
  const vulnerabilities = new Map(book.vulnerabilities);
  const { retainsAttribution, ...fields } = patch(v);

  vulnerabilities.set(
    id,
    withVerifiedAttribution(
      patchVulnerability(v, { ...fields, updatedAt: at }),
      retainsAttribution !== false && hasVerifiedAttribution(v)
    )
  );

  return { ...book, vulnerabilities };
};

const changeSweep = (
  book: VulnerabilityBook,
  id: SweepId,
  patch: (sweep: Sweep) => Partial<typeof Sweep.Type>
): VulnerabilityBook => {
  const sweep = book.sweeps.get(id);

  if (sweep === undefined) return book;
  const sweeps = new Map(book.sweeps);

  sweeps.set(id, patchSweep(sweep, patch(sweep)));

  return { ...book, sweeps };
};

// ── Who added what (V-523, ADR 0146) ────────────────────────────────────────
// Locations, fingerprints and a suggested fix name no author: the fold tallies their bytes.

type Matched = Pick<Vulnerability, "locations" | "fingerprints">;

/** UTF-8 JSON bytes of `value`, with the comma beside it. */
export const textBytes = (value: Matched["locations"][number] | string) =>
  Buffer.byteLength(JSON.stringify(value)) + 1;

const gained = (before: Matched, after: Matched) =>
  [
    ...after.locations.slice(before.locations.length),
    ...after.fingerprints.slice(before.fingerprints.length),
  ].reduce((bytes, value) => bytes + textBytes(value), 0);

const tallied = (
  held: ReadonlyArray<AddedBytes>,
  sessionId: SessionId | null | undefined,
  bytes: number
): ReadonlyArray<AddedBytes> => {
  if (sessionId == null || bytes === 0) return held;
  const before = held.find((one) => one.sessionId === sessionId);

  return before === undefined
    ? [...held, { sessionId, bytes }]
    : held.map((one) => (one === before ? { sessionId, bytes: one.bytes + bytes } : one));
};

const addedField = (addedBytes: ReadonlyArray<AddedBytes>) =>
  addedBytes.length === 0 ? {} : { addedBytes };

/** `v`'s tally once `by` appended to its locations and fingerprints, leaving `after`. */
export const addedByFind = (v: Vulnerability, after: Matched, by: SessionId | null | undefined) =>
  addedField(tallied(v.addedBytes ?? [], by, gained(v, after)));

/**
 * `into`'s tally once it took what `from` holds, leaving `after`: what `from`'s own tally names
 * stays with those sessions, up to what `into` gained, and the rest is `from`'s finder's.
 */
export const addedByMerge = (
  into: Vulnerability,
  from: Vulnerability,
  after: Matched,
  finder: SessionId | null | undefined
) => {
  let left = gained(into, after);
  let tally = into.addedBytes ?? [];

  for (const { sessionId, bytes } of from.addedBytes ?? []) {
    const taken = Math.min(bytes, left);
    tally = tallied(tally, sessionId, taken);
    left -= taken;
  }

  return addedField(tallied(tally, finder, left));
};

/** The suggested fix a merge leaves, with who wrote it when `into` takes `from`'s. */
export const mergedSuggestion = (
  into: Vulnerability,
  from: Vulnerability,
  finder: SessionId | null | undefined
) => {
  if (into.suggestedFix !== null || from.suggestedFix === null) return {};
  const by = from.suggestedFixBy ?? finder;

  return {
    suggestedFix: from.suggestedFix,
    ...(by == null ? undefined : { suggestedFixBy: by }),
  };
};

// ── Merging what two records hold ───────────────────────────────────────────

/** One item per key, the first held: adding it again never changes whose it is. */
const unique = <A>(items: ReadonlyArray<A>, key: (item: A) => string): ReadonlyArray<A> => {
  const held = new Map<string, A>();

  for (const item of items) {
    const at = key(item);

    if (!held.has(at)) held.set(at, item);
  }

  return [...held.values()];
};

/** A location, link or attachment as a key: the same content is the same entry, whoever added it. */
const text = (value: VulnerabilityLocation | VulnerabilityLink | EvidenceAttachment) =>
  JSON.stringify("by" in value ? { ...value, by: undefined } : value);

const withId = <A extends string>(ids: ReadonlyArray<A>, id: A): ReadonlyArray<A> =>
  ids.includes(id) ? ids : [...ids, id];

const joinLocations = (
  a: ReadonlyArray<VulnerabilityLocation>,
  b: ReadonlyArray<VulnerabilityLocation>
) => unique([...a, ...b], text);

const joinLinks = (a: ReadonlyArray<VulnerabilityLink>, b: ReadonlyArray<VulnerabilityLink>) =>
  unique([...a, ...b], text);

/** Proved replaces Reasoned and adds its attachments to Proved; Reasoned never replaces Proved. */
export const joinEvidence = (
  held: VulnerabilityEvidence,
  added: VulnerabilityEvidence | null
): VulnerabilityEvidence => {
  if (added === null || !VulnerabilityEvidence.guards.Proved(added)) return held;

  if (!VulnerabilityEvidence.guards.Proved(held)) return added;

  const all: ReadonlyArray<EvidenceAttachment> = unique(
    [...held.attachments, ...added.attachments],
    text
  );

  const [first, ...rest] = all.slice(0, VULNERABILITY_LIMITS.attachments);

  return first === undefined
    ? held
    : VulnerabilityEvidence.cases.Proved.make({ attachments: [first, ...rest] });
};

/** One credit per Sweep, oldest Sweep first; a Sweep credited twice keeps the higher Severity. */
const joinCredits = (a: ReadonlyArray<SweepCredit>, b: ReadonlyArray<SweepCredit>) => {
  const held = new Map<SweepId, SweepCredit>();

  for (const credit of [...a, ...b]) {
    const before = held.get(credit.sweepId);

    if (
      before === undefined ||
      higherSeverity(before.severity, credit.severity) !== before.severity
    )
      held.set(credit.sweepId, credit);
  }

  return [...held.values()].toSorted((x, y) => recordNumber(x.sweepId) - recordNumber(y.sweepId));
};

const severityOf = (credits: ReadonlyArray<SweepCredit>, fallback: Vulnerability["severity"]) =>
  highestSeverity(credits) ?? fallback;

/** The Sweep numbered later; null when neither is set. */
const laterSweep = (a: SweepId | null, b: SweepId | null): SweepId | null => {
  if (a === null || b === null) return a ?? b;

  return recordNumber(b) > recordNumber(a) ? b : a;
};

/** A Vulnerability that is Open again: nothing of a dismissal or a verified fix stays. */
const reopened = { status: "open", dismissal: null, fixedBy: null } as const;

/** `reopened` when `open`, else the standing of `v` as it is. */
const standingOf = (v: Vulnerability, open: boolean) =>
  open ? reopened : { status: v.status, dismissal: v.dismissal, fixedBy: v.fixedBy };

// ── The fold ────────────────────────────────────────────────────────────────

type Of<T extends VulnerabilityEvent["_tag"]> = Extract<VulnerabilityEvent, { readonly _tag: T }>;

const standingId = (book: VulnerabilityBook, id: VulnerabilityId) =>
  resolveVulnerability(book, id)?.id ?? id;

const found = (book: VulnerabilityBook, e: Of<"VulnerabilityFound">, at: string) => {
  const id = standingId(book, e.vulnerabilityId);

  return changeSweep(
    changeVulnerability(book, id, at, (v) => {
      const credits = joinCredits(v.credits, [
        new SweepCredit({ sweepId: e.sweepId, severity: e.severity, at }),
      ]);

      const locations = joinLocations(v.locations, e.locations);

      const after = {
        locations: locations.slice(0, VULNERABILITY_LIMITS.locations),
        fingerprints: unique([...v.fingerprints, ...e.fingerprints], String),
      };

      return {
        credits,
        severity: severityOf(credits, v.severity),
        ...originField(
          v.preExisting === true && e.clearsPreExisting === true ? false : v.preExisting
        ),
        ...keptAgreement(
          v,
          e.clearsPreExisting !== true && !e.reopens && locations.length === v.locations.length
        ),
        ...after,
        ...addedByFind(v, after, book.sweeps.get(e.sweepId)?.sessionId),
        retainsAttribution:
          e.observationVerified === true &&
          e.locations.length > 0 &&
          locations.length <= VULNERABILITY_LIMITS.locations,
        evidence: joinEvidence(v.evidence, e.evidence),
        // The decider said whether this find reopens a Fixed one (`reopensFixed`).
        ...standingOf(v, e.reopens),
      };
    }),
    e.sweepId,
    (sweep) => ({ found: withId(sweep.found, id) })
  );
};

const updated = (book: VulnerabilityBook, e: Of<"VulnerabilityUpdated">, at: string) => {
  const id = standingId(book, e.vulnerabilityId);
  const fix = book.vulnerabilities.get(id)?.status === "open" ? e.fix : null;

  if (
    e.fix !== null &&
    fix === null &&
    e.evidence === null &&
    e.suggestedFix === null &&
    e.links.length === 0
  )
    return book;

  return changeVulnerability(book, id, at, (v) => ({
    evidence: joinEvidence(v.evidence, e.evidence),
    suggestedFix: e.suggestedFix ?? v.suggestedFix,
    ...(e.suggestedFix === null || e.sessionId === null
      ? undefined
      : { suggestedFixBy: e.sessionId }),
    fixes: fix === null ? v.fixes : [...v.fixes, fix],
    ...agreementField(v.status === "open" && v.preExisting === true ? e.labelAgreement : undefined),
    links: joinLinks(v.links, [
      ...(e.sessionId === null
        ? []
        : [VulnerabilityLink.cases.Session.make({ sessionId: e.sessionId })]),
      ...(fix?.commit == null ? [] : [VulnerabilityLink.cases.Commit.make({ sha: fix.commit })]),
      ...e.links,
    ]),
  }));
};

const dismissalProposed = (
  book: VulnerabilityBook,
  e: Of<"VulnerabilityDismissalProposed">,
  at: string
) => {
  const id = standingId(book, e.vulnerabilityId);

  return book.vulnerabilities.get(id)?.status === "open"
    ? changeVulnerability(book, id, at, () => ({ proposedDismissal: e.proposal }))
    : book;
};

const renamed = (
  ids: ReadonlyArray<VulnerabilityId>,
  from: VulnerabilityId,
  into: VulnerabilityId
) =>
  ids.includes(from)
    ? unique(
        ids.map((id) => (id === from ? into : id)),
        String
      )
    : ids;

const withoutFound = (
  ids: ReadonlyArray<VulnerabilityId>,
  found: ReadonlyArray<VulnerabilityId>
) => {
  if (ids.length === 0 || found.length === 0) return ids;
  const hits = new Set(found);

  return ids.filter((id) => !hits.has(id));
};

// A hidden merge or status change can supersede a pair's intent in another replay.
const pairedReopens = (from: Vulnerability, into: Vulnerability): boolean | null => {
  if (
    (from.status === "dismissed" && from.dismissal?.lead != null) ||
    (into.status === "dismissed" && into.dismissal?.lead != null)
  )
    return null;

  if (from.status === into.status) return false;

  if (from.status === "dismissed" || into.status === "dismissed") return null;
  const [open, fixed] = from.status === "open" ? [from, into] : [into, from];

  return open.credits.some((credit) => reopensFixed(fixed, credit.sweepId))
    ? into.status === "fixed"
    : null;
};

/** Retarget `from` and rows merged into it at `into`, marking Lead dismissals reopened when `open`. */
const retargetMerged = (
  book: VulnerabilityBook,
  from: VulnerabilityId,
  into: VulnerabilityId,
  open: boolean,
  at: string
): Map<VulnerabilityId, Vulnerability> => {
  const vulnerabilities = new Map(book.vulnerabilities);

  for (const [id, v] of book.vulnerabilities) {
    const leadPatch = open ? reopenedLead(v.lastLeadDismissal, at) : undefined;

    if (id === from || v.mergedInto === from)
      vulnerabilities.set(
        id,
        patchVulnerability(v, { mergedInto: into, updatedAt: at, ...leadPatch })
      );
    else if (open && v.mergedInto === into && v.lastLeadDismissal !== undefined)
      vulnerabilities.set(id, patchVulnerability(v, { updatedAt: at, ...leadPatch }));
  }

  return vulnerabilities;
};

/** `into` takes what `from` holds; `from` and the records merged into it point at `into`. */
const merged = (book: VulnerabilityBook, e: Of<"VulnerabilitiesMerged">, at: string) => {
  const from = book.vulnerabilities.get(e.from);
  const into = book.vulnerabilities.get(e.into);

  if (
    from === undefined ||
    into === undefined ||
    from.mergedInto !== null ||
    into.mergedInto !== null
  )
    return book;
  // V-366: every agent merge (paired or non-pair) validates status rules on fold, never skipping them.
  const reopens = e.pairing == null && e.sessionId === null ? e.reopens : pairedReopens(from, into);

  if (reopens === null) return book;
  const credits = joinCredits(from.credits, into.credits);
  const standing = standingOf(into, reopens);
  const locations = joinLocations(into.locations, from.locations);

  const after = {
    locations: locations.slice(0, VULNERABILITY_LIMITS.locations),
    fingerprints: unique([...into.fingerprints, ...from.fingerprints], String),
  };

  const joined = patchVulnerability(into, {
    credits,
    ...originField(into.preExisting === true ? from.preExisting === true : into.preExisting),
    // A merge brings what the Lead never saw under this id: it agrees again, or the record counts.
    ...keptAgreement(into, false),
    severity: severityOf(credits, into.severity),
    ...after,
    ...addedByMerge(into, from, after, finderOf(book, from)),
    evidence: joinEvidence(into.evidence, from.evidence),
    fixes: [...into.fixes, ...from.fixes].toSorted((a, b) => a.afterSweep - b.afterSweep),
    links: joinLinks(into.links, from.links),
    ...mergedSuggestion(into, from, finderOf(book, from)),
    cwe: into.cwe ?? from.cwe,
    proposedDismissal: into.proposedDismissal ?? from.proposedDismissal,
    // The user's reopen of either, or a merge that leaves a Dismissed one's flaw Open (the user's).
    ...userReopenedField(
      into.reopenedByUser === true ||
        from.reopenedByUser === true ||
        (standing.status === "open" && [from, into].some((v) => v.status === "dismissed"))
    ),
    // Each record keeps its own Lead dismissal under its own id; reopened if the merge left it Open.
    ...(standing.status === "open"
      ? reopenedLead(into.lastLeadDismissal, at)
      : lastLeadField(into.lastLeadDismissal)),
    merged: unique([...into.merged, ...from.merged, from.id], String),
    // The decider said whether the merge reopens `into`; else it keeps its status.
    ...standing,
    // Two Fixed records: the later confirming Sweep stands, so no Sweep before it reopens one.
    fixedBy: standing.status === "fixed" ? laterSweep(into.fixedBy, from.fixedBy) : null,
    updatedAt: at,
  });

  const vulnerabilities = retargetMerged(book, e.from, e.into, standing.status === "open", at);

  vulnerabilities.set(
    e.into,
    withVerifiedAttribution(
      joined,
      hasVerifiedAttribution(from) &&
        hasVerifiedAttribution(into) &&
        locations.length <= VULNERABILITY_LIMITS.locations
    )
  );

  const sweeps = new Map(
    [...book.sweeps].map(([id, sweep]): [SweepId, Sweep] => {
      const lists = {
        found: renamed(sweep.found, e.from, e.into),
        noLongerFound: renamed(sweep.noLongerFound, e.from, e.into),
        fixed: renamed(sweep.fixed, e.from, e.into),
      };

      const same =
        lists.found === sweep.found &&
        lists.noLongerFound === sweep.noLongerFound &&
        lists.fixed === sweep.fixed;

      return [
        id,
        same
          ? sweep
          : patchSweep(sweep, {
              found: lists.found,
              noLongerFound: withoutFound(lists.noLongerFound, lists.found),
              fixed: withoutFound(lists.fixed, lists.found),
              ...sameChainField(
                sweep.sameChain &&
                  withoutFound(renamed(sweep.sameChain, e.from, e.into), lists.found)
              ),
            }),
      ];
    })
  );

  return { vulnerabilities, sweeps };
};

const recorded = (book: VulnerabilityBook, e: Of<"VulnerabilityRecorded">): VulnerabilityBook => {
  if (book.vulnerabilities.has(e.vulnerability.id)) return book;

  const vulnerability = withVerifiedAttribution(
    patchVulnerability(e.vulnerability, firstSweepField(firstSweepOf(e.vulnerability))),
    e.observationVerified === true
  );

  const added: VulnerabilityBook = {
    ...book,
    vulnerabilities: new Map([...book.vulnerabilities, [vulnerability.id, vulnerability]]),
  };

  return vulnerability.credits.reduce(
    (next, credit) =>
      changeSweep(next, credit.sweepId, (sweep) => ({
        found: withId(sweep.found, vulnerability.id),
      })),
    added
  );
};

const confirmedBy = (
  book: VulnerabilityBook,
  requested: VulnerabilityId,
  sweepId: SweepId,
  at: string
) => {
  const id = standingId(book, requested);

  return changeSweep(
    changeVulnerability(book, id, at, () => ({
      status: "fixed",
      fixedBy: sweepId,
      proposedDismissal: null,
    })),
    sweepId,
    (sweep) => ({ fixed: withId(sweep.fixed, id) })
  );
};

const finished = (
  book: VulnerabilityBook,
  e: Of<"SweepFinished">,
  at: string,
  includeViewOnly: boolean
) => {
  const next = changeSweep(book, e.sweepId, (sweep) => ({
    coverage: e.coverage,
    noLongerFound: withoutFound(
      [...new Set(e.noLongerFound.map((id) => standingId(book, id)))],
      sweep.found
    ),
    ...sameChainField(e.sameChain?.map((id) => standingId(book, id))),
    endedAt: at,
  }));

  const sweep = includeViewOnly ? next.sweeps.get(e.sweepId) : undefined;

  if (sweep === undefined) return next;

  return (e.viewConfirmations ?? []).reduce((visible, id) => {
    const record = resolveVulnerability(visible, id);

    return record !== undefined &&
      !sweep.found.includes(record.id) &&
      record.status === "open" &&
      checkFix(record, sweep) === "verified"
      ? confirmedBy(visible, id, e.sweepId, at)
      : visible;
  }, next);
};

/** Fold one Vulnerability event, recorded `at`, into its Workspace's book. */
export const foldVulnerabilityEvent = (
  book: VulnerabilityBook,
  event: VulnerabilityEvent,
  at: string,
  includeViewOnly = false
): VulnerabilityBook =>
  Match.valueTags(event, {
    SweepStarted: ({ sweep }) =>
      book.sweeps.has(sweep.id)
        ? book
        : { ...book, sweeps: new Map([...book.sweeps, [sweep.id, sweep]]) },
    SweepFinished: (e) => finished(book, e, at, includeViewOnly),
    VulnerabilityRecorded: (e) => recorded(book, e),
    VulnerabilityFound: (e) => found(book, e, at),
    VulnerabilityUpdated: (e) => updated(book, e, at),
    VulnerabilityDismissalProposed: (e) => dismissalProposed(book, e, at),
    VulnerabilityDismissed: (e) =>
      changeVulnerability(book, e.vulnerabilityId, at, () => ({
        status: "dismissed",
        dismissal: e.dismissal,
        proposedDismissal: null,
        fixedBy: null,
        ...leadRecordOf(e.dismissal),
      })),
    VulnerabilityReopened: (e) => {
      const next = changeVulnerability(book, e.vulnerabilityId, at, (v) => ({
        ...reopened,
        proposedDismissal: null,
        ...keptAgreement(v, false),
        reopenedByUser: true,
        ...reopenedLead(v.lastLeadDismissal, at),
      }));

      const vulnerabilities = new Map(next.vulnerabilities);

      for (const [id, v] of next.vulnerabilities)
        if (v.mergedInto === e.vulnerabilityId && v.lastLeadDismissal?.reopenedAt === null)
          vulnerabilities.set(
            id,
            patchVulnerability(v, { ...reopenedLead(v.lastLeadDismissal, at), updatedAt: at })
          );

      return { ...next, vulnerabilities };
    },
    VulnerabilityFixed: (e) => confirmedBy(book, e.vulnerabilityId, e.sweepId, at),
    VulnerabilitiesMerged: (e) => merged(book, e, at),
  });

// ── In the read model ───────────────────────────────────────────────────────

export type VulnerabilityBooks = ReadonlyMap<WorkspaceId, VulnerabilityBook>;

/** The books with one Vulnerability event folded in; the same map when nothing changed. */
export const foldVulnerabilities = (
  books: VulnerabilityBooks,
  event: VulnerabilityEvent,
  at: string
): VulnerabilityBooks => {
  const workspaceId = workspaceOf(event);
  const before = books.get(workspaceId) ?? emptyBook;
  const after = foldVulnerabilityEvent(before, event, at);

  return after === before ? books : new Map([...books, [workspaceId, after]]);
};
