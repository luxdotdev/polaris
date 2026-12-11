import { type EventEnvelope, type VulnerabilityId, type WorkspaceId } from "@polaris/protocol";
import { Effect, Predicate } from "effect";
import {
  type PairingVisibility,
  seenBook,
  siblingHiddenSweep,
} from "../constellation/sweeps/index.ts";
import type { EventStore } from "../store/EventStore.ts";
import {
  isVulnerabilityEvent,
  type VulnerabilityBook,
  workspaceOf,
} from "../store/vulnerabilities.ts";

export interface PairBook {
  readonly book: VulnerabilityBook;
  /** A first report may match blind; a sibling's later re-find cannot supply the match. */
  readonly firstFingerprints: ReadonlyMap<VulnerabilityId, ReadonlyArray<string>>;
}

export const projectPairBook = (
  visibility: PairingVisibility,
  book: VulnerabilityBook,
  sweeps: VulnerabilityBook["sweeps"],
  history: Parameters<typeof seenBook>[3]
): PairBook => {
  const visible = seenBook(visibility, book, sweeps, history);
  const firstFingerprints = new Map<VulnerabilityId, ReadonlyArray<string>>();

  for (const { event } of history) {
    if (!Predicate.isTagged(event, "VulnerabilityRecorded")) continue;
    const record = event.vulnerability;
    const first = record.credits[0]?.sweepId;
    const author = first === undefined ? undefined : sweeps.get(first);

    // Only a sibling pair of the same running review matches blind (ENG-1102, V-353, V-354).
    if (
      book.vulnerabilities.has(record.id) &&
      !visible.vulnerabilities.has(record.id) &&
      author !== undefined &&
      siblingHiddenSweep(visibility, author)
    )
      firstFingerprints.set(record.id, record.fingerprints);
  }

  return { book: visible, firstFingerprints };
};

/** Read one Workspace's Vulnerability history up to `sequence`, including `staged` events. */
export const readVulnerabilityHistory = Effect.fnUntraced(function* (
  store: EventStore["Service"],
  book: VulnerabilityBook,
  workspaceId: WorkspaceId,
  sequence: number,
  staged: ReadonlyArray<EventEnvelope> = []
) {
  const removed = staged.findLastIndex(
    ({ event }) =>
      Predicate.isTagged(event, "WorkspaceRemoved") && event.workspaceId === workspaceId
  );

  const durable =
    (book.vulnerabilities.size === 0 && book.sweeps.size === 0) || removed >= 0
      ? []
      : yield* store.readVulnerabilityEvents(
          workspaceId,
          (staged[0]?.sequence ?? sequence + 1) - 1
        );

  return [...durable, ...staged.slice(removed + 1)].flatMap(({ event, occurredAt }) =>
    isVulnerabilityEvent(event) && workspaceOf(event) === workspaceId ? [{ event, occurredAt }] : []
  );
});

/** A paired book at one sequence, including earlier commands in the same group commit. */
export const pairBook = Effect.fnUntraced(function* (
  store: EventStore["Service"],
  visibility: PairingVisibility,
  book: VulnerabilityBook,
  sweeps: VulnerabilityBook["sweeps"],
  workspaceId: WorkspaceId,
  sequence: number,
  staged: ReadonlyArray<EventEnvelope> = []
) {
  const history = yield* readVulnerabilityHistory(store, book, workspaceId, sequence, staged);

  return projectPairBook(visibility, book, sweeps, history);
});
