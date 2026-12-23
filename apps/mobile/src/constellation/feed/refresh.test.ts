import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import type { DaemonClient } from "@polaris/client/rpc";
import {
  AttemptId,
  Constellation,
  ConstellationEvent,
  ConstellationRejected,
  ConstellationResult,
  ConstellationStreamItem,
  Revision,
  Sequence,
  SessionId,
  TurnId,
  WorkerActivity,
  WorkerLiveness,
} from "@polaris/protocol";
import { Effect, Queue, Stream } from "effect";
import { snapshot as sessionSnapshot } from "../../thread/daemon.testing.ts";
import { blockedB3 } from "../../thread/digests.testing.ts";
import { type ConstellationSource, constellationView } from "../model.ts";
import { paperConstellation } from "../output/paper.testing.ts";
import type { Followed } from "../feed.ts";
import { observeFeed } from "../follow.testing.ts";
import { initialFeed, reduceFeed } from "./index.ts";

type Feed = typeof initialFeed;

const now = Date.parse("2026-12-15T12:00:00Z");

const original = paperConstellation(now);

const approvedGraph = paperConstellation(now, false, false, { approved: ["B3-a2"] });

const { revision, ...fields } = approvedGraph.constellation;

const approved = {
  ...approvedGraph,
  constellation: new Constellation({ ...fields, revision: Revision.make(revision + 1) }),
};

const snapshot = (source: ConstellationSource) =>
  ConstellationStreamItem.cases.Snapshot.make({
    ...source,
    sequence: Sequence.make(source.constellation.revision),
    proposals: [],
    progress: [],
    messages: [],
    digests: [],
    handovers: [],
  });

const change = (sequence: number) =>
  ConstellationStreamItem.cases.Event.make({
    envelope: {
      sequence: Sequence.make(sequence),
      occurredAt: "2026-12-15T12:00:00Z",
      commandId: null,
      event: ConstellationEvent.cases.NotificationQueued.make({
        constellationId: original.constellation.id,
        revision: Revision.make(sequence),
        notification: blockedB3,
      }),
    },
  });

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
});

const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

const advance = async (ms = 200) => {
  await flush();
  jest.advanceTimersByTime(ms);
  await flush();
};

/** The stream keeps moving while the test controls each status response independently. */
const remote = (session = (id: SessionId) => Stream.make(sessionSnapshot([], { id }))) => {
  const stream = Effect.runSync(Queue.unbounded<ConstellationStreamItem>());
  const send = (item: ConstellationStreamItem) => Queue.offerUnsafe(stream, item);
  const reads: Array<(source: ConstellationSource) => void> = [];
  const failures: Array<() => void> = [];
  const feeds: Array<Followed> = [];

  const status = () =>
    Effect.tryPromise({
      catch: () => new ConstellationRejected({ findings: [], graph: null, revision }),
      try: async () => {
        const pending = Promise.withResolvers<ConstellationSource>();
        reads.push(pending.resolve);
        failures.push(() => pending.reject(new Error("status unavailable")));
        const source = await pending.promise;

        return new ConstellationResult({
          ...source,
          summary: "",
          next: "",
          revision: source.constellation.revision,
          sequence: null,
          proposals: [],
        });
      },
    });

  const subscribe = ({ sessionId }: { sessionId: SessionId }) => session(sessionId);

  const methods = {
    // SAFETY: follow consumes the Stream, not a Queue.
    "constellation.subscribe": (() =>
      Stream.fromQueue(stream)) as DaemonClient["constellation.subscribe"],
    // SAFETY: follow consumes the status result, never discarding it.
    "constellation.status": status as DaemonClient["constellation.status"],
    // SAFETY: follow takes the first Snapshot of the session Stream.
    subscribeSession: subscribe as DaemonClient["subscribeSession"],
  };

  // SAFETY: follow uses just the Stream and Effect forms of these three RPCs.
  const client = methods as DaemonClient;

  const close = observeFeed(client, original.constellation.id, (feed) => feeds.push(feed));

  send(snapshot(original));

  const handed = () => {
    const feed = feeds.at(-1);

    if (!feed) throw new Error("No Snapshot");

    return constellationView(feed.source, now).tasks.find((t) => t.id === "B3")?.handed;
  };

  return { close, send, reads, feeds, handed, failures };
};

test("an unanswered status times out and backs off even with more events", async () => {
  const { close, send, reads, handed } = remote();

  try {
    await advance();
    send(change(13));
    await advance(10_000);
    send(change(14));
    await advance();
    expect(reads).toHaveLength(1);
    await advance(1000);
    expect(reads).toHaveLength(2);
    reads[1]?.(approved);
    await flush();
    reads[0]?.(original);
    await advance(30_000);
    expect(handed()).toBeNull();
    expect(reads).toHaveLength(2);
  } finally {
    close();
  }
});

test("a status read that answers after its subscription closed changes nothing", async () => {
  const { close, reads, feeds, handed } = remote();

  await advance();
  expect(reads).toHaveLength(1);
  const published = feeds.length;
  close();
  reads[0]?.(approved);
  await flush();
  expect(feeds).toHaveLength(published);
  expect(handed()).not.toBeNull();
});

test("failed reads retry without events, back off, and stop on close", async () => {
  const { close, reads, failures } = remote();

  try {
    await advance();
    failures[0]?.();
    await advance(500);
    expect(reads).toHaveLength(1);
    await advance(500);
    expect(reads).toHaveLength(2);
    failures[1]?.();
    await advance(1000);
    expect(reads).toHaveLength(2);
    await advance(1000);
    expect(reads).toHaveLength(3);
    failures[2]?.();
    await flush();
  } finally {
    close();
  }

  await advance(60_000);
  expect(reads).toHaveLength(3);
});

test("events faster than a round trip converge with one trailing status read", async () => {
  const { close, send, reads, handed } = remote();

  try {
    await advance();
    send(change(13));
    await advance();
    send(change(14));
    await advance();
    expect(reads).toHaveLength(1);
    reads[0]?.(original);
    await flush();
    expect(reads).toHaveLength(2);
    reads[1]?.(approved);
    await advance();
    expect(handed()).toBeNull();
    expect(reads).toHaveLength(2);
  } finally {
    close();
  }
});

test("five completed status reads with an approval clear the handed Claim during continuing traffic", async () => {
  const { close, send, reads, handed } = remote();

  try {
    await advance();

    for (let i = 0; i < 5; i++) {
      send(change(13 + i));
      await advance();
      reads[i]?.(approved);
      await flush();
    }

    expect(reads).toHaveLength(6);
    expect(handed()).toBeNull();
  } finally {
    close();
  }
});

const activity = (command: string, id = "A3-a1") =>
  ConstellationStreamItem.cases.LivenessChanged.make({
    attemptId: AttemptId.make(id),
    liveness: new WorkerLiveness({
      current: new WorkerActivity({
        itemId: "i1",
        turnId: TurnId.make("t1"),
        command,
        startedAt: now,
      }),
      lastOutputAt: null,
      contextPercent: null,
      queuedInput: 0,
    }),
  });

test("a delayed status keeps the newest command and branch patch on the same Attempt", async () => {
  const { close, send, reads, feeds, handed } = remote();
  const worker = () => feeds.at(-1)?.source.projections.find((p) => p.taskId === "A3");

  try {
    await advance();
    send(activity("bun install"));
    send(
      ConstellationStreamItem.cases.BranchFetched.make({
        attemptId: AttemptId.make("A3-a1"),
        branchFetched: false,
      })
    );
    send(activity("bun test"));
    await flush();
    expect(worker()?.liveness?.current?.command).toBe("bun test");
    reads[0]?.(approved);
    await flush();
    expect(handed()).toBeNull();
    expect(worker()).toMatchObject({
      liveness: { current: { command: "bun test" } },
      branchFetched: false,
    });
  } finally {
    close();
  }
});

test("a new Snapshot supersedes the read and its buffered patches even on the same connection", async () => {
  const { close, send, reads, feeds, handed } = remote();

  try {
    await advance();
    send(activity("bun test"));
    // Equal revisions: this must be the Snapshot barrier, not a graph revision comparison.
    send(snapshot(approvedGraph));
    await flush();
    expect(handed()).toBeNull();
    const count = feeds.length;
    reads[0]?.(original);
    await flush();
    expect(reads).toHaveLength(2);
    expect(feeds).toHaveLength(count);
    reads[1]?.(approved);
    await flush();
    expect(feeds.length).toBeGreaterThan(count);
    expect(handed()).toBeNull();
    expect(feeds.at(-1)?.source.projections.find((p) => p.taskId === "A3")?.liveness).toBeNull();
  } finally {
    close();
  }
});

test("a delayed read never replays an old Attempt's activity onto its replacement", async () => {
  const { close, send, reads, feeds } = remote();
  const worker = () => feeds.at(-1)?.source.projections.find((p) => p.taskId === "B3");

  try {
    await advance();
    send(activity("bun test", "B3-a2"));
    await flush();
    expect(worker()?.liveness?.current?.command).toBe("bun test");
    reads[0]?.(paperConstellation(now, true));
    await flush();
    expect(worker()).toMatchObject({ latestAttemptId: "B3-a0", liveness: null });
  } finally {
    close();
  }
});

test("a trailing read at an older graph revision cannot restore an approved Claim", async () => {
  const { close, send, reads, handed } = remote();

  try {
    await advance();
    send(change(13));
    await flush();
    reads[0]?.(approved);
    await flush();
    expect(handed()).toBeNull();
    expect(reads).toHaveLength(2);
    reads[1]?.(original);
    await flush();
    expect(handed()).toBeNull();
  } finally {
    close();
  }
});

test("an answer at an older graph revision still ends the wait: the Host is answering (ENG-1681)", () => {
  const read = (state: Feed, source: ConstellationSource | null) =>
    reduceFeed(reduceFeed(state, { kind: "start" }), { kind: "status", source });

  const shown = reduceFeed(initialFeed, { kind: "item", item: snapshot(approved) });
  const unanswered = read(shown, null);
  expect(unanswered.behind).toBe(true);

  const answered = read(unanswered, original);
  expect(answered.behind).toBe(false);
  expect(answered.source).toEqual(shown.source);
});

for (const handover of [false, true]) {
  test(
    handover
      ? "a handover invalidates an outstanding Lead response"
      : "slow Lead responses advance during continuing status reads",
    async () => {
      const old = Promise.withResolvers<void>();
      const next = Promise.withResolvers<void>();
      const pending = [old, next];

      const { close, send, reads, feeds, handed } = remote((id) => {
        const wait = pending.shift();

        return Stream.fromEffect(
          Effect.promise(async () => {
            await wait?.promise;

            return sessionSnapshot([], { id, model: wait === old ? "first" : "next" });
          })
        );
      });

      try {
        await advance();
        reads[0]?.(original);
        await flush();
        send(change(13));
        await advance();
        reads[1]?.(
          handover
            ? {
                ...approved,
                constellation: new Constellation({
                  ...fields,
                  revision: Revision.make(revision + 1),
                  leadSessionId: SessionId.make("other"),
                }),
              }
            : approved
        );
        await flush();
        old.resolve();
        await flush();
        expect(feeds.at(-1)?.lead?.model ?? null).toBe(handover ? null : "first");
        // The late Lead lands beside the approval, never over it.
        expect(handed()).toBeNull();
        next.resolve();
        await flush();
        expect(feeds.at(-1)?.lead?.model).toBe("next");
      } finally {
        close();
      }
    }
  );
}
