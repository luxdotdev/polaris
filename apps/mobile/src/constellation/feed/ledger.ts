import {
  type ConstellationEvent,
  type ConstellationNotification,
  type ConstellationStreamItem,
  ConstellationDigest,
} from "@polaris/protocol";
import { Match } from "effect";

/** What the digest cards read: every digest, and the titles of the Tasks proposed. */
export interface DigestLedger {
  readonly digests: ReadonlyArray<ConstellationDigest>;
  /** Every notification seen, by id, so a `LeadNotified` can name its items. */
  readonly notifications: ReadonlyMap<string, ConstellationNotification>;
  readonly proposals: ReadonlyMap<string, string>;
}

type SnapshotItem = Extract<ConstellationStreamItem, { readonly _tag: "Snapshot" }>;

/** The ledger exactly as a Snapshot has it. */
export const ledgerFrom = (
  snapshot: Pick<SnapshotItem, "digests" | "constellation" | "proposals">
): DigestLedger => ({
  digests: snapshot.digests,
  notifications: new Map(
    [
      ...snapshot.digests.flatMap((d) => d.items),
      ...snapshot.constellation.pendingNotifications,
    ].map((n) => [n.id, n] as const)
  ),
  proposals: new Map(snapshot.proposals.map((p) => [p.proposalId, p.task.title] as const)),
});

/** One event on the ledger, at the time its envelope says it happened. */
export const foldLedger = (
  ledger: DigestLedger,
  event: ConstellationEvent,
  at: string
): DigestLedger =>
  Match.value(event).pipe(
    Match.tag("NotificationQueued", ({ notification }) => ({
      ...ledger,
      notifications: new Map(ledger.notifications).set(notification.id, notification),
    })),
    Match.tag("TaskProposed", ({ proposalId, task }) => ({
      ...ledger,
      proposals: new Map(ledger.proposals).set(proposalId, task.title),
    })),
    Match.tag("LeadNotified", ({ items, turnId, leadSessionId, revision, steered, audit }) => ({
      ...ledger,
      digests: [
        ...ledger.digests,
        new ConstellationDigest({
          turnId,
          leadSessionId,
          revision,
          at,
          steered,
          audit,
          items: items.flatMap((id) => {
            const n = ledger.notifications.get(id);

            return n === undefined ? [] : [n];
          }),
        }),
      ],
    })),
    Match.orElse(() => ledger)
  );
