/**
 * One constellation as React state, over the Host's shared connection: the stream's Snapshot,
 * then a fresh `constellation.status` read after its events (the Host folds the graph, so this
 * app doesn't), and liveness patched in as it arrives. The status read has no digests, so the
 * Snapshot's are kept and each `LeadNotified` adds one. Resubscribes on every new connection;
 * every read is scoped to its source, so one from a previous Host or graph never publishes.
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

const withLiveness = (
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

  const set = (feed: ConstellationFeed) => {
    if (open) publishTo(feed);
  };

  const publish = () => {
    const current = source;

    if (current !== null) set({ kind: "live", source: current, lead, ledger });
  };

  const refresh = () => {
    if (timer !== null) return;
    timer = setTimeout(() => {
      timer = null;
      void Effect.runPromise(Effect.orElseSucceed(readStatus(client, id), () => null)).then(
        (next) => {
          if (next === null || !open) return;
          source = next;
          publish();
          void Effect.runPromise(leadOf(client, next.constellation.leadSessionId)).then((l) => {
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

/** A feed with the source it came from. */
export interface Scoped {
  readonly key: string | null;
  readonly feed: ConstellationFeed;
}

const CONNECTING: ConstellationFeed = { kind: "connecting" };

/**
 * The feed for the source asked for: another source's feed reads as connecting. With no source
 * asked for (`key` null, e.g. a row scrolled away), the last feed stays.
 */
export const feedFor = (scoped: Scoped, key: string | null): ConstellationFeed =>
  key === null || scoped.key === key ? scoped.feed : CONNECTING;

export const useConstellation = (
  connection: HostConnection | null,
  constellationId: string
): ConstellationFeed => {
  const live = useLiveHost(connection);
  const key = connection === null ? null : sourceKey(connection.hostId, constellationId);
  const [scoped, setScoped] = useState<Scoped>({ key: null, feed: CONNECTING });

  useEffect(() => {
    if (live === null || key === null) return;

    return follow(live.client, ConstellationId.make(constellationId), (feed) =>
      setScoped({ key, feed })
    );
  }, [live, key, constellationId]);

  return feedFor(scoped, key);
};
