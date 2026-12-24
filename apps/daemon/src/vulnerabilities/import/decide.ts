/**
 * The decider's `Import` (ENG-1087): a report becomes one finished Sweep in one commit. It
 * records and credits as a Sweep does and reopens a Fixed record it finds, but an imported
 * Sweep confirms no fix (`checkFix` answers `imported`). The same report again changes nothing.
 */
import {
  checkFix,
  Dismissal,
  DismissalProposal,
  DomainEvent,
  ImportedDismissal,
  reopensFixed,
  Sweep,
  SweepCredit,
  SweepId,
  type SweepSource,
  Vulnerability,
  VulnerabilityId,
  VulnerabilityImport,
  VulnerabilityLink,
  VulnerabilityLocation,
  VulnerabilityRefused,
} from "@polaris/protocol";
import { Effect } from "effect";
import {
  foldVulnerabilityEvent,
  originField,
  checkoutFields,
  listed,
  resolveVulnerability,
  type VulnerabilityBook,
  type VulnerabilityEvent,
} from "../../store/vulnerabilities.ts";
import { VulnerabilityCaller } from "../commands.ts";
import type { Deciding } from "../decider.ts";
import { writeBudget } from "../listSize.ts";
import { evidenceBy, overShare } from "../sessionShare.ts";
import { pairStartRefusal } from "../pairStart.ts";
import { storedGate } from "../storedGate.ts";
import type { ImportedRecord, ImportedReport } from "./report.ts";

const events = DomainEvent.cases;

/** The Sweep an earlier import of the same report was recorded as. */
export const importedAs = (book: VulnerabilityBook, digest: string): Sweep | undefined =>
  [...book.sweeps.values()].find((sweep) => sweep.source?.digest === digest);

const sameAnalysis = (a: SweepSource, b: SweepSource) =>
  a.tool === b.tool && a.category === b.category && a.format === b.format;

/** Events as they are decided, folded as they go so each record sees the ones before it. */
class Decided {
  readonly events: Array<VulnerabilityEvent> = [];

  constructor(
    public book: VulnerabilityBook,
    public visible: VulnerabilityBook,
    readonly at: string
  ) {}

  add(event: VulnerabilityEvent, visible = event) {
    this.events.push(event);
    const next = foldVulnerabilityEvent(this.book, event, this.at);

    this.visible =
      this.visible === this.book && visible === event
        ? next
        : foldVulnerabilityEvent(this.visible, visible, this.at);
    this.book = next;
  }
}

const newRecord = (
  d: Deciding,
  offset: number,
  sweep: Sweep,
  record: ImportedRecord,
  observationVerified: boolean
): Vulnerability =>
  new Vulnerability({
    id: VulnerabilityId.make(
      `V-${(d.numbers?.vulnerability ?? d.book.vulnerabilities.size + 1) + offset}`
    ),
    workspaceId: d.workspaceId,
    ...record.draft,
    evidence: evidenceBy(record.draft.evidence, sweep.sessionId),
    ...originField(observationVerified || undefined),
    status: "open",
    dismissal: null,
    proposedDismissal: null,
    fingerprints: record.fingerprints,
    credits: [new SweepCredit({ sweepId: sweep.id, severity: record.draft.severity, at: d.at })],
    firstSweep: sweep.id,
    fixes: [],
    fixedBy: null,
    links:
      sweep.sessionId === null
        ? []
        : [VulnerabilityLink.cases.Session.make({ sessionId: sweep.sessionId })],
    mergedInto: null,
    merged: [],
    recordedAt: d.at,
    updatedAt: d.at,
  });

/** The record's suppression: the user's import dismisses, an agent's proposes. */
const suppress = (
  d: Deciding,
  decided: Decided,
  sweep: Sweep,
  id: VulnerabilityId,
  record: ImportedRecord
) => {
  const target = resolveVulnerability(decided.visible, id);
  const suppression = record.suppression;

  // Decide suppressions on visible standing only; replay checks Open independently on stored rows.
  if (suppression === null || target?.status !== "open" || sweep.source === null) return;
  const on = { workspaceId: d.workspaceId, vulnerabilityId: target.id };
  const tool = sweep.source.tool;

  if (VulnerabilityCaller.$is("User")(d.caller))
    decided.add(
      events.VulnerabilityDismissed.make({
        ...on,
        dismissal: new Dismissal({
          reason: suppression.reason,
          note: suppression.justification,
          by: d.caller.actor,
          at: d.at,
          imported: new ImportedDismissal({
            tool,
            justification: suppression.justification,
            sweepId: sweep.id,
          }),
        }),
      })
    );
  else if (sweep.sessionId !== null && target.proposedDismissal === null)
    decided.add(
      events.VulnerabilityDismissalProposed.make({
        ...on,
        pairing: d.paired.pairing,
        proposal: new DismissalProposal({
          reason: suppression.reason,
          note: `${tool} suppression: ${suppression.justification ?? "no justification given"}`,
          sessionId: sweep.sessionId,
          at: d.at,
        }),
      })
    );
};

const pathsOf = (locations: Vulnerability["locations"]) =>
  new Set(locations.flatMap((l) => (VulnerabilityLocation.guards.Code(l) ? [l.path] : [])));

const titleKey = (title: string) => title.trim().toLowerCase();

/**
 * Whether `record` may be `v` by its fingerprint: a report names its own fingerprints, so a match
 * also needs a shared path and the same CWE, or the same title when either names no CWE.
 */
export const sameFlaw = (v: Vulnerability, record: ImportedRecord) => {
  const draft = record.draft;
  const paths = pathsOf(v.locations);

  if (![...pathsOf(draft.locations)].some((path) => paths.has(path))) return false;

  return v.cwe !== null && draft.cwe !== null
    ? v.cwe === draft.cwe
    : titleKey(v.title) === titleKey(draft.title);
};

/** Whether `record` is `v` found again: a fingerprint they share, and the same flaw. */
const finds = (v: Vulnerability, record: ImportedRecord) =>
  v.fingerprints.some((f) => record.fingerprints.includes(f)) && sameFlaw(v, record);

/**
 * Whether `record` is `v` by the report's own SARIF fingerprints, which name its tool. A match by
 * another (Codex Security's, which any report can claim, or V1's) only credits it and adds where.
 */
const byOwn = (v: Vulnerability, record: ImportedRecord) =>
  record.fingerprints.some((f) => f.startsWith("sarif:") && v.fingerprints.includes(f));

const recordOne = Effect.fnUntraced(function* (
  d: Deciding,
  decided: Decided,
  sweep: Sweep,
  record: ImportedRecord
) {
  const target = listed(decided.visible).find((v) => finds(v, record));
  const observationVerified = d.preExisting?.(record.draft.locations) === true;

  if (target === undefined) {
    const vulnerability = newRecord(
      d,
      decided.book.vulnerabilities.size - d.book.vulnerabilities.size,
      sweep,
      record,
      observationVerified
    );

    decided.add(events.VulnerabilityRecorded.make({ vulnerability, observationVerified }));
    suppress(d, decided, sweep, vulnerability.id, record);

    return;
  }

  // V-432: a find lands on the record this view shows, never on a hidden merge's survivor.
  const [stored] = yield* storedGate({ ...d, book: decided.book }, [
    { seen: target, requireSameId: true },
  ]);

  const own = byOwn(target, record);
  const reopens = reopensFixed(stored!, sweep.id);

  const event = events.VulnerabilityFound.make({
    workspaceId: d.workspaceId,
    vulnerabilityId: target.id,
    sweepId: sweep.id,
    reopens,
    clearsPreExisting: !observationVerified,
    observationVerified,
    severity: own ? record.draft.severity : target.severity,
    locations: record.draft.locations,
    evidence: own ? evidenceBy(record.draft.evidence, sweep.sessionId) : null,
    fingerprints: own ? record.fingerprints : [],
  });

  const visibleReopens = reopensFixed(target, sweep.id);

  decided.add(
    event,
    visibleReopens === reopens
      ? event
      : events.VulnerabilityFound.make({ ...event, reopens: visibleReopens })
  );

  if (own) suppress(d, decided, sweep, target.id, record);
});

/**
 * Open records the report no longer finds: those it marks absent, and, for a complete report,
 * those an earlier import of the same analysis found.
 */
const missing = (book: VulnerabilityBook, sweep: Sweep, report: ImportedReport) => {
  const earlier = new Set(
    [...book.sweeps.values()].flatMap((s) =>
      s.id !== sweep.id && s.source !== null && sameAnalysis(s.source, report.source) ? [s.id] : []
    )
  );

  return listed(book).filter(
    (v) =>
      v.status === "open" &&
      !sweep.found.includes(v.id) &&
      ((report.complete && v.credits.some((c) => earlier.has(c.sweepId))) ||
        report.absent.some((r) => finds(v, r)))
  );
};

/** Decide an import: a finished Sweep and its records, or nothing for a report imported before. */
export const decideImport = Effect.fnUntraced(function* (
  d: Deciding,
  report: ImportedReport
): Effect.fn.Return<ReadonlyArray<DomainEvent>, VulnerabilityRefused> {
  if (VulnerabilityCaller.$is("Daemon")(d.caller))
    return yield* new VulnerabilityRefused({
      code: "E-USER-ONLY",
      message: "Only the user or an agent session imports a report",
      fix: "Nothing to do.",
    });

  // An import is a Sweep: who may not start one for the pair may not import one (V-401, V-432).
  const barred = pairStartRefusal(d.paired);

  if (barred !== null) return yield* barred;

  const visible = d.projection?.book ?? d.book;

  if (importedAs(visible, report.source.digest) !== undefined) return [];
  const decided = new Decided(d.book, visible, d.at);
  const sweepId = SweepId.make(`S-${d.numbers?.sweep ?? d.book.sweeps.size + 1}`);

  decided.add(
    events.SweepStarted.make({
      sweep: new Sweep({
        id: sweepId,
        workspaceId: d.workspaceId,
        ...checkoutFields(d),
        sessionId: VulnerabilityCaller.$is("Agent")(d.caller) ? d.caller.sessionId : null,
        // A scanner is no Harness, whoever imports its report.
        harness: null,
        model: null,
        source: report.source,
        pairing: d.paired.pairing,
        loopOrigin: d.loopOrigin ?? null,
        scope: report.scope,
        coverage: null,
        found: [],
        noLongerFound: [],
        fixed: [],
        startedAt: d.at,
        endedAt: null,
      }),
    })
  );

  const sweepNow = () => decided.visible.sweeps.get(sweepId);

  for (const record of report.records) {
    const sweep = sweepNow();

    if (sweep !== undefined) yield* recordOne(d, decided, sweep, record);
  }

  const sweep = sweepNow();
  const gone = sweep === undefined ? [] : missing(decided.visible, sweep, report);
  const on = { workspaceId: d.workspaceId, sweepId };

  yield* storedGate(
    { ...d, book: decided.book },
    gone.map((seen) => ({ seen, requireSameId: true }))
  );

  decided.add(
    events.SweepFinished.make({
      ...on,
      coverage: report.coverage,
      noLongerFound: gone.map((v) => v.id),
    })
  );

  // `checkFix` answers `imported` for every one of them: an import confirms no fix.
  for (const v of gone)
    if (sweep !== undefined && checkFix(v, sweep) === "verified")
      decided.add(events.VulnerabilityFixed.make({ ...on, vulnerabilityId: v.id }));

  // A feed's snapshot carries the whole list in one frame.
  const refused =
    overShare(d.book, decided.book, d.caller, "E-IMPORT") ??
    writeBudget(
      () => decided.book,
      "E-IMPORT",
      d.projection === undefined ? undefined : () => decided.visible
    );

  return refused === null ? decided.events : yield* refused;
});

/** What an import did, read from the book after it: new, found again, dismissed. */
export const importOutcome = (
  before: VulnerabilityBook,
  after: VulnerabilityBook,
  digest: string,
  skipped: number
): VulnerabilityImport | null => {
  const sweep = importedAs(after, digest);

  if (sweep === undefined) return null;
  const already = importedAs(before, digest) !== undefined;
  const dismissed = listed(after).filter((v) => v.dismissal?.imported?.sweepId === sweep.id);

  return new VulnerabilityImport({
    sweep,
    alreadyImported: already,
    recorded: already ? [] : sweep.found.filter((id) => !before.vulnerabilities.has(id)),
    foundAgain: already ? [] : sweep.found.filter((id) => before.vulnerabilities.has(id)),
    dismissed: dismissed.map((v) => v.id),
    skipped,
  });
};
