import { expect, test } from "bun:test";
import { Predicate, Schema } from "effect";
import {
  ConstellationId,
  LEAD_DISMISSED_MAX,
  LEAD_DISMISSED_NOTE_MAX,
  LoopReading,
} from "./constellation/domain.ts";
import { Actor } from "./extensions.ts";
import { SessionId, SweepId, VulnerabilityId, WorktreeId } from "./ids.ts";
import { leadDismissalsOf, leadDismissedReading } from "./leadDismissals.ts";
import {
  DismissalProposal,
  DismissedBy,
  dismissedBy,
  Dismissal,
  ImportedDismissal,
  LeadDismissalRecord,
  ReadVulnerability,
  ReopenVulnerability,
  Vulnerability,
  VulnerabilityFeedItem,
  VulnerabilityFix,
} from "./vulnerabilities.ts";
import { LeadActor, LeadDismissal, VulnerabilityBookKey } from "./vulnerabilityBooks.ts";

/** JSON as an older or foreign peer wrote it. */
const raw = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json));

const AT = "2026-12-11T10:00:00.000Z";

const LATER = "2026-12-11T12:00:00.000Z";

/** A record as a Daemon from before ADR 0146 logged and sent it. */
const OLD_RECORD = {
  id: "V-1",
  workspaceId: "w1",
  title: "SQL injection",
  severity: "high",
  locations: [],
  description: "d",
  attackScenario: "a",
  suggestedFix: null,
  evidence: raw('{"_tag":"Reasoned"}'),
  cwe: null,
  status: "open",
  dismissal: null,
  proposedDismissal: null,
  fingerprints: [],
  credits: [],
  fixes: [],
  fixedBy: null,
  links: [],
  mergedInto: null,
  merged: [],
  recordedAt: AT,
  updatedAt: AT,
};

const record = Schema.decodeUnknownSync(Vulnerability);

const old = record(OLD_RECORD);

const ours = ConstellationId.make("c1");

const byLead = (constellationId: ConstellationId) =>
  new LeadDismissal({
    lead: new LeadActor({
      constellationId,
      sessionId: SessionId.make("lead-1"),
      harness: "claude",
      model: null,
    }),
    proposedBy: null,
  });

const dismissed = (
  number: number,
  change: {
    readonly constellationId?: ConstellationId;
    readonly at?: string;
    readonly reopenedAt?: string | null;
    readonly note?: string;
    readonly mergedInto?: VulnerabilityId | null;
  } = {}
) =>
  record({
    ...OLD_RECORD,
    id: `V-${number}`,
    mergedInto: change.mergedInto ?? null,
    lastLeadDismissal: Schema.encodeSync(LeadDismissalRecord)(
      new LeadDismissalRecord({
        dismissal: byLead(change.constellationId ?? ours),
        reason: "mitigated",
        note: change.note ?? "The gateway rate-limits it.",
        at: change.at ?? AT,
        reopenedAt: change.reopenedAt ?? null,
      })
    ),
  });

test("records, fixes, proposals and requests from before ADR 0146 decode without its fields", () => {
  expect(old.reopenedByUser).toBeUndefined();
  expect(old.lastLeadDismissal).toBeUndefined();
  expect(old.placement).toBeUndefined();

  const fix = Schema.decodeUnknownSync(VulnerabilityFix)({
    sessionId: "fixer",
    harness: "claude",
    model: null,
    commit: null,
    note: null,
    afterSweep: 0,
    at: AT,
  });

  expect(fix.writtenFrom).toBeUndefined();

  const proposal = Schema.decodeUnknownSync(DismissalProposal)({
    reason: "wont-fix",
    note: "n",
    sessionId: "proposer",
    at: AT,
  });

  expect(proposal.writtenFrom).toBeUndefined();

  const reopen = Schema.decodeUnknownSync(ReopenVulnerability.payloadSchema)({
    commandId: "c1",
    workspaceId: "w1",
    vulnerabilityId: "V-1",
  });

  expect(reopen.book).toBeUndefined();

  const changed = Schema.decodeUnknownSync(VulnerabilityFeedItem)(
    raw('{"_tag":"Changed","vulnerabilities":[],"sweeps":[]}')
  );

  expect(Predicate.isTagged(changed, "Changed") && [changed.placements, changed.books]).toEqual([
    undefined,
    undefined,
  ]);
});

test("a read that gave a checkout answers the record with where it lives", () => {
  const read = Schema.decodeUnknownSync(ReadVulnerability.successSchema);

  const answer = read({
    ...OLD_RECORD,
    placement: {
      vulnerabilityId: "V-1",
      home: raw(
        '{"_tag":"Worktree","worktreeId":"/repo.worktrees/fix-login","generation":41,"identity":"1:2:3"}'
      ),
      alsoIn: [raw('{"_tag":"Workspace"}')],
    },
  });

  expect(answer.placement?.home).toEqual(
    VulnerabilityBookKey.cases.Worktree.make({
      worktreeId: WorktreeId.make("/repo.worktrees/fix-login"),
      generation: 41,
      identity: "1:2:3",
    })
  );

  expect(answer.placement?.alsoIn).toEqual([VulnerabilityBookKey.cases.Workspace.make({})]);
  // Without a checkout the answer is the record alone, as before.
  expect(read(OLD_RECORD).placement).toBeUndefined();
});

test("an imported dismissal is shown as the import's, not the Lead's or the user's alone", () => {
  const imported = new ImportedDismissal({
    tool: "Semgrep",
    justification: "test fixture",
    sweepId: SweepId.make("S-3"),
  });

  const actor = Actor.cases.Client.make({});

  const dismissal = new Dismissal({
    reason: "used-in-tests",
    note: null,
    by: actor,
    at: AT,
    imported,
  });

  expect(dismissedBy(dismissal)).toEqual(DismissedBy.Import({ actor, imported }));
});

test("a Lead's dismissals are listed from the records, reopened and merged-away ones included", () => {
  const listed = leadDismissalsOf(
    [
      old,
      dismissed(2, { reopenedAt: LATER }),
      dismissed(3, { at: AT }),
      dismissed(4, { at: LATER }),
      dismissed(5, { constellationId: ConstellationId.make("other") }),
      dismissed(6, { at: LATER, mergedInto: VulnerabilityId.make("V-4") }),
    ],
    ours
  );

  // Standing ones first, newest first, id ascending; merged-away records keep their dismissed id.
  expect(listed.map((entry) => [String(entry.id), entry.reopened])).toEqual([
    ["V-4", false],
    ["V-6", false],
    ["V-3", false],
    ["V-2", true],
  ]);

  expect(listed[3]).toEqual({
    id: VulnerabilityId.make("V-2"),
    severity: "high",
    reason: "mitigated",
    note: "The gateway rate-limits it.",
    reopened: true,
  });
});

test("a count reading carries a capped list with cut notes and the total", () => {
  const many = leadDismissalsOf(
    Array.from({ length: LEAD_DISMISSED_MAX + 7 }, (_, n) =>
      dismissed(n + 1, { note: "x".repeat(LEAD_DISMISSED_NOTE_MAX + 300) })
    ),
    ours
  );

  const cut = leadDismissedReading(many);

  expect(cut.leadDismissed).toHaveLength(LEAD_DISMISSED_MAX);
  expect(cut.leadDismissedTotal).toBe(LEAD_DISMISSED_MAX + 7);
  expect(cut.leadDismissed[0]?.note).toHaveLength(LEAD_DISMISSED_NOTE_MAX);
  expect(cut.leadDismissed[0]?.note.endsWith("…")).toBe(true);

  // What the helper builds is what the reading's schema takes, and no more than that.
  const decode = Schema.decodeUnknownSync(LoopReading);
  const count = LoopReading.cases.Count.make({ count: 0, ...cut });

  expect(Predicate.isTagged(decode(Schema.encodeSync(LoopReading)(count)), "Count")).toBe(true);

  const entry = { id: "V-1", severity: "high", reason: "mitigated", reopened: false };

  const reading = (leadDismissed: ReadonlyArray<object>) =>
    decode(raw(`{"_tag":"Count","count":0,"leadDismissed":${JSON.stringify(leadDismissed)}}`));

  expect(Predicate.isTagged(reading([{ ...entry, note: "n" }]), "Count")).toBe(true);
  expect(() => reading([{ ...entry, note: "x".repeat(LEAD_DISMISSED_NOTE_MAX + 1) }])).toThrow();

  expect(() =>
    reading(Array.from({ length: LEAD_DISMISSED_MAX + 1 }, () => ({ ...entry, note: "n" })))
  ).toThrow();

  // A reading from before ADR 0146 has neither the list nor its total.
  expect(Predicate.isTagged(decode(raw('{"_tag":"Count","count":2}')), "Count")).toBe(true);
});
