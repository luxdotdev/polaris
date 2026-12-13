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
  TaskProjection,
} from "@polaris/protocol";
import { type Ask, createLatest, feedEnd, type FeedState, feedValue } from "@polaris/view-state";
import { Effect, Fiber, Match, Option, Stream } from "effect";
import {
  type ConstellationWatch,
  type FeedInput,
  type Followed,
  type LeadSession,
  watchOpen,
  watchStart,
  watchStep,
} from "./feed.ts";
import type { ConstellationSource } from "./model.ts";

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

/** Where `follow` puts what it sees: only `ask`'s steps land, so a closed one's never do. */
export type WatchStep = (
  ask: Ask<FeedInput>,
  next: (feed: FeedState<Followed, string>) => FeedState<Followed, string>
) => void;

export const follow = (client: DaemonClient, ask: Ask<FeedInput>, step: WatchStep) => {
  const id = ConstellationId.make(ask.input.constellationId);
  const leads = createLatest<"lead">();
  let open = true;
  let source: ConstellationSource | null = null;
  let lead: LeadSession | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const set = (next: (feed: FeedState<Followed, string>) => FeedState<Followed, string>) => {
    if (open) step(ask, next);
  };

  const publish = () => {
    const current = source;

    if (current !== null) set((f) => feedValue(f, { source: current, lead }));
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
          // Only the newest read's lead lands; a slow older one is dropped.
          void leads
            .run("lead", () => Effect.runPromise(leadOf(client, next.constellation.leadSessionId)))
            .then((l) => {
              if (Option.isNone(l)) return;
              lead = l.value;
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
          publish();
          refresh();
        }),
        Match.tag("Event", () => refresh()),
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
          set((f) =>
            feedEnd(f, error.findings[0]?.message ?? "This constellation isn't on the host")
          )
        )
      ),
      // A lost connection ends the stream; the next one resubscribes.
      Effect.ignore
    )
  );

  return () => {
    open = false;
    leads.clear();

    if (timer !== null) clearTimeout(timer);
    void Effect.runPromise(Fiber.interrupt(fiber));
  };
};

/** One watch's state outside React, so a subscription opens and steps it by its own ask. */
export const watchStore = (constellationId: string) => {
  let watch = watchStart({ constellationId, epoch: 0 });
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
    step: ((ask, next) => put(watchStep(watch, ask, next))) satisfies WatchStep,
  };
};
