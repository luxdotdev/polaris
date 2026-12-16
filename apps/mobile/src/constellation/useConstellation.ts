/**
 * One constellation as React state, over the Host's shared connection: the stream's Snapshot,
 * then a fresh `constellation.status` read after its events (the Host folds the graph, so this
 * app doesn't), and liveness patched in as it arrives. The status read has no digests, so the
 * Snapshot's are kept and each `LeadNotified` adds one. Resubscribes on every new connection;
 * every read is scoped to its source and connection epoch, so one from a previous Host, graph or
 * connection never publishes, and the last feed reads "as of" until the new one's Snapshot.
 */
import type { DaemonClient } from "@polaris/client/rpc";
import {
  type ConstellationEvent,
  type ConstellationNotification,
  type ConstellationStreamItem,
  type HarnessKind,
  ConstellationDigest,
  ConstellationId,
  SessionId,
  SessionStreamItem,
  TurnItem,
  TaskProjection,
} from "@polaris/protocol";
import { Effect, Fiber, Match, Option, Stream } from "effect";
import { useEffect, useState } from "react";
import type { HostConnection } from "../runtime/hostConnection.ts";
import { clockOf } from "../thread/rows.ts";
import { useLiveHost } from "../runtime/hosts.tsx";
import type { ConstellationSource } from "./model.ts";

export interface LeadSession {
  readonly harness: HarnessKind;
  readonly model: string | null;
  readonly state: string;
  /** The lead's latest message to the user, and when it started. */
  readonly lastMessage: { readonly text: string; readonly at: string | null } | null;
}

export type ConstellationFeed =
  | { readonly kind: "connecting" }
  | {
      readonly kind: "live";
      readonly source: ConstellationSource;
      readonly lead: LeadSession | null;
      /** The Lead's digests, oldest first, and the proposal titles they name. */
      readonly ledger: DigestLedger;
      /** From a connection since lost: when, in the phone's time ("11:42"); null while fresh. */
      readonly asOf: string | null;
    }
  | { readonly kind: "failed"; readonly message: string };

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
    Match.tag("LeadNotified", ({ items, turnId, leadSessionId, revision, steered }) => ({
      ...ledger,
      digests: [
        ...ledger.digests,
        new ConstellationDigest({
          turnId,
          leadSessionId,
          revision,
          at,
          steered,
          items: items.flatMap((id) => {
            const n = ledger.notifications.get(id);

            return n === undefined ? [] : [n];
          }),
        }),
      ],
    })),
    Match.orElse(() => ledger)
  );

const EMPTY_LEDGER: DigestLedger = { digests: [], notifications: new Map(), proposals: new Map() };

/** Events arrive in bursts (a claim, then its digest): one re-read per burst. */
const REFRESH_MS = 150;

export const withLiveness = (
  source: ConstellationSource,
  attemptId: string,
  patch: Partial<Pick<TaskProjection, "liveness" | "branchFetched">>
): ConstellationSource => ({
  ...source,
  projections: source.projections.map((p) =>
    p.latestAttemptId === attemptId
      ? new TaskProjection({
          taskId: p.taskId,
          state: p.state,
          latestAttemptId: p.latestAttemptId,
          blockedBy: p.blockedBy,
          children: p.children,
          gatePromoted: p.gatePromoted,
          stale: p.stale,
          branchFetched: patch.branchFetched ?? p.branchFetched,
          liveness: patch.liveness === undefined ? p.liveness : patch.liveness,
        })
      : p
  ),
});

const readStatus = (client: DaemonClient, constellationId: ConstellationId) =>
  client["constellation.status"]({ constellationId, json: true }).pipe(
    Effect.map((result) =>
      result.constellation == null
        ? null
        : { constellation: result.constellation, projections: result.projections }
    )
  );

const leadOf = (client: DaemonClient, sessionId: string) =>
  client
    .subscribeSession({ sessionId: SessionId.make(sessionId), afterSequence: null, turnLimit: 3 })
    .pipe(
      Stream.runHead,
      Effect.map(Option.filter(SessionStreamItem.guards.Snapshot)),
      Effect.map(
        Option.map((snapshot): LeadSession => {
          const messages = snapshot.turns.flatMap((t) =>
            t.items.filter(TurnItem.guards.AssistantMessage)
          );

          const last = messages.at(-1);

          return {
            harness: snapshot.session.harness,
            model: snapshot.session.model,
            state: snapshot.session.state,
            lastMessage: last === undefined ? null : { text: last.text, at: last.startedAt },
          };
        })
      ),
      Effect.map(Option.getOrNull),
      Effect.orElseSucceed(() => null)
    );

/** Follows one source until the returned function closes it; nothing publishes after that. */
export const follow = (
  client: DaemonClient,
  id: ConstellationId,
  publishTo: (feed: ConstellationFeed) => void
) => {
  let source: ConstellationSource | null = null;
  let lead: LeadSession | null = null;
  let ledger = EMPTY_LEDGER;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let open = true;
  let generation = 0;

  const set = (feed: ConstellationFeed) => {
    if (open) publishTo(feed);
  };

  const publish = () => {
    const current = source;

    if (current !== null) set({ kind: "live", source: current, lead, ledger, asOf: null });
  };

  const refresh = () => {
    if (timer !== null) return;
    timer = setTimeout(() => {
      timer = null;
      const request = ++generation;
      void Effect.runPromise(Effect.orElseSucceed(readStatus(client, id), () => null)).then(
        (next) => {
          if (next === null || !open || request !== generation) return;

          if (next.constellation.leadSessionId !== source?.constellation.leadSessionId) lead = null;
          source = next;
          publish();
          void Effect.runPromise(leadOf(client, next.constellation.leadSessionId)).then((l) => {
            if (!open || request !== generation) return;
            lead = l;
            publish();
          });
        }
      );
    }, REFRESH_MS);
  };

  const onItem = (item: ConstellationStreamItem) =>
    Effect.sync(() =>
      Match.value(item).pipe(
        Match.tag("Snapshot", (s) => {
          generation++;
          lead = null;
          source = { constellation: s.constellation, projections: s.projections };
          ledger = ledgerFrom(s);
          publish();
          refresh();
        }),
        Match.tag("Event", ({ envelope }) => {
          const next = foldLedger(ledger, envelope.event, envelope.occurredAt);

          if (next.digests !== ledger.digests) {
            ledger = next;
            publish();
          } else ledger = next;
          refresh();
        }),
        Match.tag("LivenessChanged", ({ attemptId, liveness }) => {
          if (source === null) return;
          source = withLiveness(source, attemptId, { liveness });
          publish();
        }),
        Match.tag("BranchFetched", ({ attemptId, branchFetched }) => {
          if (source === null) return;
          source = withLiveness(source, attemptId, { branchFetched });
          publish();
        }),
        Match.tag("Synchronized", () => undefined),
        Match.exhaustive
      )
    );

  const fiber = Effect.runFork(
    client["constellation.subscribe"]({ constellationId: id, afterSequence: null }).pipe(
      Stream.runForEach(onItem),
      Effect.catchTag("ConstellationRejected", (error) =>
        Effect.sync(() =>
          set({
            kind: "failed",
            message: error.findings[0]?.message ?? "This constellation isn't on the host",
          })
        )
      ),
      // A lost connection ends the stream; the next one resubscribes.
      Effect.ignore
    )
  );

  return () => {
    open = false;

    if (timer !== null) clearTimeout(timer);
    void Effect.runPromise(Fiber.interrupt(fiber));
  };
};

/** The source a feed belongs to: the Host's connection and the Constellation. */
export const sourceKey = (hostId: string, constellationId: string) =>
  `${hostId}\u0000${constellationId}`;

/** A feed with the source and connection epoch it came from. */
export interface Scoped {
  readonly key: string | null;
  readonly epoch: number | null;
  /** When that epoch's connection was lost ("11:42"); null while it holds. */
  readonly lostAt: string | null;
  readonly feed: ConstellationFeed;
}

export const EMPTY: Scoped = { key: null, epoch: null, lostAt: null, feed: { kind: "connecting" } };

const CONNECTING: ConstellationFeed = { kind: "connecting" };

/** A publication from `key`'s follow on connection `epoch`. */
export const published = (key: string, epoch: number, feed: ConstellationFeed): Scoped => ({
  key,
  epoch,
  lostAt: null,
  feed,
});

/** `epoch`'s connection ended at `at`: its feed is no longer current. */
export const lost = (scoped: Scoped, key: string, epoch: number, at: string | null): Scoped =>
  scoped.key === key && scoped.epoch === epoch ? { ...scoped, lostAt: at } : scoped;

/**
 * The feed for the source asked for on connection `epoch`: another source's feed reads as
 * connecting, and one from an earlier connection reads "as of" when it was lost. With no source
 * asked for (`key` null, a row scrolled away), the last feed stays.
 */
export const feedFor = (
  scoped: Scoped,
  key: string | null,
  epoch: number | null
): ConstellationFeed => {
  if (key !== null && scoped.key !== key) return CONNECTING;
  const { feed } = scoped;

  if (key === null || feed.kind !== "live" || scoped.epoch === epoch) return feed;

  return { ...feed, asOf: scoped.lostAt };
};

export const useConstellation = (
  connection: HostConnection | null,
  constellationId: string
): ConstellationFeed => {
  const live = useLiveHost(connection);
  const key = connection === null ? null : sourceKey(connection.hostId, constellationId);
  const [scoped, setScoped] = useState<Scoped>(EMPTY);

  useEffect(() => {
    if (live === null || key === null) return;
    const { epoch } = live;

    const close = follow(live.client, ConstellationId.make(constellationId), (feed) =>
      setScoped(published(key, epoch, feed))
    );

    return () => {
      close();
      setScoped((held) => lost(held, key, epoch, clockOf(new Date())));
    };
  }, [live, key, constellationId]);

  return feedFor(scoped, key, live?.epoch ?? null);
};
