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
  type ConstellationStreamItem,
  ConstellationId,
  SessionId,
  SessionStreamItem,
  TurnItem,
} from "@polaris/protocol";
import { Effect, Fiber, Option, Stream } from "effect";
import { useEffect, useState } from "react";
import type { HostConnection } from "../runtime/hostConnection.ts";
import { clockOf } from "../thread/rows.ts";
import { useLiveHost } from "../runtime/hosts.tsx";
import type { ConstellationSource } from "./model.ts";
import { type FeedAction, type LeadSession, initialFeed, reduceFeed } from "./feed/index.ts";
import type { DigestLedger } from "./feed/ledger.ts";

export { type LeadSession, withLiveness } from "./feed/index.ts";

export { type DigestLedger, foldLedger, ledgerFrom } from "./feed/ledger.ts";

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

/** Events arrive in bursts (a claim, then its digest): one re-read per burst. */
const REFRESH_MS = 150;

const RETRY_MS = 1000;

const MAX_RETRY_MS = 30_000;

const readStatus = (client: DaemonClient, constellationId: ConstellationId) =>
  client["constellation.status"]({ constellationId, json: true }).pipe(
    Effect.timeout("10 seconds"),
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
  let state = initialFeed;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let open = true;
  let retryMs = RETRY_MS;

  const set = (feed: ConstellationFeed) => {
    if (open) publishTo(feed);
  };

  const dispatch = (action: FeedAction) => {
    const previous = state;
    state = reduceFeed(state, action);
    const { source, lead, ledger } = state;

    if (
      source !== null &&
      (previous.source !== source ||
        previous.lead !== lead ||
        previous.ledger.digests !== ledger.digests)
    ) {
      set({ kind: "live", source, lead, ledger, asOf: null });
    }
  };

  const schedule = (delay: number) => {
    timer = setTimeout(() => {
      timer = null;
      void refresh();
    }, delay);
  };

  const refresh = async () => {
    while (open && state.dirty) {
      dispatch({ kind: "start" });

      const source = await Effect.runPromise(
        Effect.orElseSucceed(readStatus(client, id), () => null)
      );

      if (!open) return;
      const before = state.leadRequest;
      dispatch({ kind: "status", source });

      if (source === null) {
        schedule(retryMs);
        retryMs = Math.min(MAX_RETRY_MS, retryMs * 2);

        return;
      }

      retryMs = RETRY_MS;
      const { leadRequest: request } = state;

      if (request !== before) {
        void Effect.runPromise(leadOf(client, source.constellation.leadSessionId)).then((lead) => {
          if (open) dispatch({ kind: "lead", request, lead });
        });
      }
    }
  };

  const onItem = (item: ConstellationStreamItem) =>
    Effect.sync(() => {
      dispatch({ kind: "item", item });

      if (state.dirty && state.read === null && timer === null) {
        schedule(REFRESH_MS);
      }
    });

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
