/**
 * How much of one book a single agent session may fill (V-402, ADR 0146): half, so no session
 * working alone can stop everyone else's Sweeps. The user's and the Daemon's writes have no share.
 * What a session adds to another's record counts to the session that added it (V-523).
 */
import {
  EvidenceAttachment,
  type SessionId,
  type SweepId,
  type Vulnerability,
  VulnerabilityEvidence,
  VulnerabilityLink,
  VulnerabilityRefused,
} from "@polaris/protocol";
import {
  firstSweepOf,
  listed,
  textBytes,
  type VulnerabilityBook,
} from "../store/vulnerabilities.ts";
import {
  LIST_BUDGET_BYTES,
  measureItemBytes,
  measurePartBytes,
  type VulnerabilityPart,
} from "./listSize.ts";
import { VulnerabilityCaller } from "./commands.ts";

export const SESSION_SHARE_BYTES = LIST_BUDGET_BYTES / 2;

const SHARE_MIB = SESSION_SHARE_BYTES / (1024 * 1024);

const attachmentBy = (attachment: EvidenceAttachment, by: SessionId) =>
  EvidenceAttachment.match<EvidenceAttachment>(attachment, {
    Test: (a) => EvidenceAttachment.cases.Test.make({ ...a, by }),
    Repro: (a) => EvidenceAttachment.cases.Repro.make({ ...a, by }),
    Transcript: (a) => EvidenceAttachment.cases.Transcript.make({ ...a, by }),
  });

/** `evidence` stamped with the session adding it; the user's (`by` null) carries no stamp. */
export const evidenceBy = <E extends VulnerabilityEvidence | null>(
  evidence: E,
  by: SessionId | null
): E | VulnerabilityEvidence => {
  if (evidence === null || by === null || !VulnerabilityEvidence.guards.Proved(evidence))
    return evidence;
  const [first, ...rest] = evidence.attachments;

  return VulnerabilityEvidence.cases.Proved.make({
    attachments: [attachmentBy(first, by), ...rest.map((a) => attachmentBy(a, by))],
  });
};

/** `links` with each commit stamped with the session adding it. */
export const linksBy = (links: ReadonlyArray<VulnerabilityLink>, by: SessionId) =>
  links.map((link) =>
    VulnerabilityLink.guards.Commit(link)
      ? VulnerabilityLink.cases.Commit.make({ ...link, by })
      : link
  );

/** Who added an attachment: before the stamp, only a transcript excerpt named its session. */
const addedBy = (attachment: EvidenceAttachment) =>
  attachment.by ??
  (EvidenceAttachment.guards.Transcript(attachment)
    ? (attachment.sessionId ?? undefined)
    : undefined);

/** Every part of `record` that itself says who added it, with that session. */
const addedParts = (
  record: Vulnerability
): ReadonlyArray<readonly [SessionId, VulnerabilityPart]> => {
  const { evidence, fixes, labelAgreement, links, proposedDismissal } = record;

  const committedBy = new Map(
    fixes.toReversed().flatMap((fix) => (fix.commit === null ? [] : [[fix.commit, fix.sessionId]]))
  );

  const linkedBy = (link: VulnerabilityLink) =>
    VulnerabilityLink.match(link, {
      Session: ({ sessionId }) => sessionId,
      Commit: ({ sha, by }) => by ?? committedBy.get(sha),
      RiskFinding: () => undefined,
    });

  const attachments = VulnerabilityEvidence.guards.Proved(evidence) ? evidence.attachments : [];

  const candidates: ReadonlyArray<readonly [SessionId | undefined, VulnerabilityPart]> = [
    ...fixes.map((fix) => [fix.sessionId, fix] as const),
    ...links.map((link) => [linkedBy(link), link] as const),
    ...attachments.map((attachment) => [addedBy(attachment), attachment] as const),
    ...(proposedDismissal === null
      ? []
      : [[proposedDismissal.sessionId, proposedDismissal] as const]),
    ...(labelAgreement == null ? [] : [[labelAgreement.lead.sessionId, labelAgreement] as const]),
  ];

  return candidates.flatMap(([by, part]) => (by === undefined ? [] : [[by, part] as const]));
};

type Added = readonly [by: SessionId, bytes: number];

const tallies = new WeakMap<Vulnerability, ReadonlyArray<Added>>();

/** Who added how much to `record`, each part with the comma beside it; cached by identity. */
const addedTo = (record: Vulnerability): ReadonlyArray<Added> => {
  const known = tallies.get(record);

  if (known !== undefined) return known;
  const { addedBytes = [], suggestedFix, suggestedFixBy } = record;

  const added: ReadonlyArray<Added> = [
    ...addedParts(record).map(([by, part]): Added => [by, measurePartBytes(part) + 1]),
    ...addedBytes.map(({ sessionId, bytes }): Added => [sessionId, bytes]),
    ...(suggestedFix === null || suggestedFixBy === undefined
      ? []
      : [[suggestedFixBy, textBytes(suggestedFix)] as const]),
  ];

  tallies.set(record, added);

  return added;
};

/** Bytes of what the sessions `counts` picks added to `record`. */
const partsBytes = (record: Vulnerability, counts: (by: SessionId) => boolean) =>
  addedTo(record).reduce((sum, [by, bytes]) => (counts(by) ? sum + bytes : sum), 0);

/**
 * Bytes of the session's Sweeps, of the records its Sweeps recorded first less what other
 * sessions added to them, and of what it added to any record. What names no author stays with
 * the record's finder.
 */
export const sessionShare = (book: VulnerabilityBook, sessionId: SessionId): number => {
  const own = new Set<SweepId>();
  let bytes = 0;

  for (const sweep of book.sweeps.values())
    if (sweep.sessionId === sessionId) {
      own.add(sweep.id);
      bytes += measureItemBytes(sweep);
    }

  for (const record of listed(book)) {
    const first = firstSweepOf(record);
    const found = first !== undefined && own.has(first);

    if (found) bytes += measureItemBytes(record);

    bytes += found
      ? -partsBytes(record, (by) => by !== sessionId)
      : partsBytes(record, (by) => by === sessionId);
  }

  return bytes;
};

/** The refusal of a write that takes the calling session further past its share of the book. */
export const overShare = (
  before: VulnerabilityBook,
  after: VulnerabilityBook,
  caller: VulnerabilityCaller,
  code: string
): VulnerabilityRefused | null => {
  if (!VulnerabilityCaller.$is("Agent")(caller)) return null;
  const share = sessionShare(after, caller.sessionId);

  if (share <= SESSION_SHARE_BYTES || share <= sessionShare(before, caller.sessionId)) return null;

  return new VulnerabilityRefused({
    code,
    message: `This would make this session's Sweeps and records, with what it added to others', more than ${SHARE_MIB} MiB, its share of this checkout's Vulnerabilities`,
    fix: "Nothing was recorded. Write shorter texts or merge duplicates, or leave the rest to another Agent Session. A running Sweep still ends with sweep_finish and empty clean and notChecked.",
  });
};
