/**
 * Following one constellation over the Host's shared connection: the stream's Snapshot, then a
 * fresh `constellation.status` read after its events (the Host folds the graph, so this app
 * doesn't), and liveness patched in as it arrives. Resubscribes on every new connection.
 */
import type { DaemonClient } from "@polaris/client/rpc";
import {
  type ConstellationStreamItem,
  ConstellationId,
  SessionId,
  SessionStreamItem,
  TurnItem,
} from "@polaris/protocol";
import { type Ask, feedEnd, type FeedState, feedValue } from "@polaris/view-state";
import { Effect, Fiber, Option, Stream } from "effect";
import {
  type ConstellationWatch,
  type FeedInput,
  type Followed,
  type LeadSession,
  watchOpen,
  watchStart,
  watchStep,
} from "./feed.ts";
import { type FeedAction, initialFeed, reduceFeed } from "./feed/index.ts";
import type { ConstellationSource } from "./model.ts";

/** Events arrive in bursts (a claim, then its digest): one re-read per burst. */
const REFRESH_MS = 150;

const RETRY_MS = 1000;

const MAX_RETRY_MS = 30_000;

/** How long a status read may take at first; one that runs out doubles it, up to the most. */
const STATUS_TIMEOUT_MS = 10_000;

const MAX_STATUS_TIMEOUT_MS = 160_000;

/** Runs `run` after `ms`; returns its cancel. */
export type Schedule = (run: () => void, ms: number) => () => void;

/** A read's answer, `null` when the Host has no such constellation or refused, or `timed-out`. */
type StatusRead = ConstellationSource | "timed-out" | null;

/** One status read, interrupted when `giveUp` calls back first. */
const readStatus = (
  client: DaemonClient,
  constellationId: ConstellationId,
  giveUp: (stop: () => void) => () => void
): Effect.Effect<StatusRead> =>
  client["constellation.status"]({ constellationId, json: true }).pipe(
    Effect.map((result) =>
      result.constellation == null
        ? null
        : { constellation: result.constellation, projections: result.projections }
    ),
    Effect.orElseSucceed(() => null),
    Effect.raceFirst(
      Effect.callback<"timed-out">((resume) => {
        const cancel = giveUp(() => resume(Effect.succeed("timed-out")));

        return Effect.sync(cancel);
      })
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

/** Where `follow` puts what it sees: only `ask`'s steps land, so a closed one's never do. */
export type WatchStep = (
  ask: Ask<FeedInput>,
  next: (feed: FeedState<Followed, string>) => FeedState<Followed, string>
) => void;

const onTimer: Schedule = (run, ms) => {
  const timer = setTimeout(run, ms);

  return () => clearTimeout(timer);
};

export const follow = (
  client: DaemonClient,
  ask: Ask<FeedInput>,
  step: WatchStep,
  later: Schedule = onTimer,
  /** Times a status read out; its own timer, so a test can tell it from a retry's. */
  deadline: Schedule = onTimer
) => {
  const id = ConstellationId.make(ask.input.constellationId);
  let state = initialFeed;
  let open = true;
  let cancelTimer: (() => void) | null = null;
  /** Ends the status read in flight, so closing never leaves one open on the Host. */
  let stopRead: (() => void) | null = null;
  let retryMs = RETRY_MS;
  // Kept once a slow Host answers, so each of its reads has the time the last one needed.
  let timeoutMs = STATUS_TIMEOUT_MS;

  const set = (next: (feed: FeedState<Followed, string>) => FeedState<Followed, string>) => {
    if (open) step(ask, next);
  };

  const dispatch = (action: FeedAction) => {
    const previous = state;
    state = reduceFeed(state, action);
    const { source, lead, ledger, behind } = state;

    if (
      source !== null &&
      (previous.source !== source ||
        previous.lead !== lead ||
        previous.behind !== behind ||
        previous.ledger.digests !== ledger.digests)
    ) {
      set((f) => feedValue(f, { source, lead, ledger, asOf: null, behind }));
    }
  };

  const schedule = (delay: number) => {
    cancelTimer = later(() => {
      cancelTimer = null;
      void refresh();
    }, delay);
  };

  const refresh = async () => {
    while (open && state.dirty) {
      dispatch({ kind: "start" });

      const answer = await Effect.runPromise(
        readStatus(client, id, (stop) => {
          stopRead = stop;

          return deadline(stop, timeoutMs);
        })
      );

      stopRead = null;

      if (!open) return;

      if (answer === "timed-out") timeoutMs = Math.min(MAX_STATUS_TIMEOUT_MS, timeoutMs * 2);
      const source = answer === "timed-out" ? null : answer;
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

      if (state.dirty && state.read === null && cancelTimer === null) {
        schedule(REFRESH_MS);
      }
    });

  const fiber = Effect.runFork(
    client["constellation.subscribe"]({ constellationId: id, afterSequence: null }).pipe(
      Stream.runForEach(onItem),
      Effect.catchTag("ConstellationRejected", (error) =>
        Effect.sync(() => {
          set((f) =>
            feedEnd(f, error.findings[0]?.message ?? "This constellation isn't on the host")
          );
          open = false;

          cancelTimer?.();
          stopRead?.();
        })
      ),
      // A lost connection ends the stream; the next one resubscribes.
      Effect.ignore
    )
  );

  return () => {
    open = false;

    cancelTimer?.();
    stopRead?.();
    void Effect.runPromise(Fiber.interrupt(fiber));
  };
};

/** One watch's state outside React, so a subscription opens and steps it by its own ask. */
export const watchStore = (constellationId: string, hostId = "") => {
  let watch = watchStart({ hostId, constellationId, epoch: 0 });
  const listeners = new Set<() => void>();

  const put = (next: ConstellationWatch) => {
    if (next === watch) return;
    watch = next;

    for (const listener of listeners) listener();
  };

  return {
    get: () => watch,
    subscribe: (listener: () => void) => {
      listeners.add(listener);

      return () => void listeners.delete(listener);
    },
    open: (input: FeedInput): Ask<FeedInput> => {
      put(watchOpen(watch, input));

      return watch.ask;
    },
    lost: (ask: Ask<FeedInput>, asOf: string | null) =>
      put(
        watchStep(watch, ask, (feed) => ({
          ...feed,
          value: Option.map(feed.value, (value) => ({ ...value, asOf: value.asOf ?? asOf })),
        }))
      ),
    step: ((ask, next) => put(watchStep(watch, ask, next))) satisfies WatchStep,
  };
};
