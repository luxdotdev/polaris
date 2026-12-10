import { expect, test } from "bun:test";
import {
  AgentSession,
  DomainEvent,
  EventEnvelope,
  Sequence,
  SessionId,
  SessionStreamItem,
  type SubscribeSession,
  WorkspaceId,
} from "@polaris/protocol";
import { Cause, Deferred, Effect, Fiber, Queue, Stream } from "effect";
import { RpcClientDefect, RpcClientError } from "effect/rpc/RpcClientError";
import { openSessionFeed } from "./resume.ts";

const sessionId = SessionId.make("s1");

const at = "2026-12-01T00:00:00.000Z";

const snapshot = SessionStreamItem.cases.Snapshot.make({
  sequence: Sequence.make(1),
  session: new AgentSession({
    id: sessionId,
    workspaceId: WorkspaceId.make("w1"),
    harness: "claude",
    title: "Example session",
    cwd: "/tmp/example",
    worktreeId: null,
    state: "starting",
    permissionMode: "auto",
    model: null,
    effort: null,
    serviceTier: null,
    parentSessionId: null,
    forkedFromTurnId: null,
    harnessCursor: null,
    turnCount: 0,
    contextUsage: null,
    lastError: null,
    createdAt: at,
    updatedAt: at,
  }),
  turns: [],
  pendingApprovals: [],
});

const event = (sequence: number, state: "working" | "idle") =>
  SessionStreamItem.cases.Event.make({
    envelope: new EventEnvelope({
      sequence: Sequence.make(sequence),
      occurredAt: at,
      commandId: null,
      event: DomainEvent.cases.SessionStateChanged.make({ sessionId, state, reason: null }),
    }),
  });

const sync = (sequence: number) =>
  SessionStreamItem.cases.Synchronized.make({ sequence: Sequence.make(sequence) });

const cachedEvent = event(2, "working");

const replayedEvent = event(3, "idle");

const firstItems = [snapshot, cachedEvent, sync(2)];

const linkLost = new RpcClientError({
  reason: new RpcClientDefect({ message: "link lost", cause: null }),
});

const fakeDaemon = Effect.fnUntraced(function* () {
  type Items = Queue.Queue<SessionStreamItem, RpcClientError | Cause.Done>;

  const requests = yield* Queue.unbounded<{ afterSequence: Sequence | null; items: Items }>();

  const client = {
    subscribeSession: ({ afterSequence }: typeof SubscribeSession.payloadSchema.Type) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const items = yield* Queue.unbounded<SessionStreamItem, RpcClientError | Cause.Done>();
          yield* Queue.offer(requests, { afterSequence, items });

          return Stream.fromQueue(items);
        })
      ),
  };

  return { client, requests };
});

test.each(["idle", "disconnecting", "reconnecting"] as const)(
  "%s session feed: replay the transcript but wait for fresh Synchronized",
  async (mode) => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const original = yield* fakeDaemon();
        const reconnected = yield* fakeDaemon();
        const lifetime = new AbortController();

        const feed = yield* openSessionFeed(
          {
            next: (minEpoch) =>
              Effect.succeed(
                minEpoch <= 1
                  ? { epoch: 1, client: original.client, signal: lifetime.signal }
                  : { epoch: 2, client: reconnected.client }
              ),
          },
          sessionId,
          20
        );

        const first = yield* feed.stream.pipe(
          Stream.take(mode === "idle" ? 3 : 5),
          Stream.runCollect,
          Effect.forkScoped
        );

        const initial = yield* Queue.take(original.requests);
        expect(initial.afterSequence).toBeNull();
        yield* Queue.offerAll(initial.items, firstItems);

        if (mode === "idle") {
          expect(yield* Fiber.join(first)).toEqual(firstItems);
        } else {
          // A subscriber joining a still-current upstream can reuse its readiness.
          expect(yield* feed.stream.pipe(Stream.take(3), Stream.runCollect)).toEqual(firstItems);

          if (mode === "disconnecting") lifetime.abort();
          else yield* Queue.fail(initial.items, linkLost);
        }

        // Join either before the RPC reports the loss or after the new epoch starts catch-up.
        const reconnect = mode === "reconnecting" ? yield* Queue.take(reconnected.requests) : null;
        const sawCache = yield* Deferred.make<void>();
        const sawReplay = yield* Deferred.make<void>();

        const joined = yield* feed.stream.pipe(
          Stream.tap((item) => {
            if (item === cachedEvent) return Deferred.succeed(sawCache, undefined);

            if (item === replayedEvent) return Deferred.succeed(sawReplay, undefined);

            return Effect.void;
          }),
          Stream.take(4),
          Stream.runCollect,
          Effect.forkScoped
        );

        if (mode === "disconnecting") {
          yield* Deferred.await(sawCache);
          yield* Queue.fail(initial.items, linkLost);
        }

        const expectedDaemon = mode === "idle" ? original : reconnected;
        const resumed = reconnect ?? (yield* Queue.take(expectedDaemon.requests));
        expect(resumed.afterSequence).toBe(Sequence.make(2));
        yield* Queue.offerAll(resumed.items, [cachedEvent, replayedEvent]);
        yield* Deferred.await(sawReplay);
        yield* Queue.offer(resumed.items, sync(3));

        expect(yield* Fiber.join(joined)).toEqual([snapshot, cachedEvent, replayedEvent, sync(3)]);

        if (mode !== "idle")
          expect(yield* Fiber.join(first)).toEqual([...firstItems, replayedEvent, sync(3)]);
      }).pipe(Effect.scoped, Effect.timeout("1 second"))
    );
  }
);
