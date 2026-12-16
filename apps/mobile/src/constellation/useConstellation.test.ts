import { expect, jest, test } from "bun:test";
import type { DaemonClient } from "@polaris/client/rpc";
import {
  ConstellationEvent,
  ConstellationId,
  ConstellationResult,
  ConstellationStreamItem,
  Revision,
  Sequence,
  SessionId,
  TurnId,
} from "@polaris/protocol";
import { feedValue } from "@polaris/view-state";
import { Effect, Stream } from "effect";
import { blockedB3, digestOf, settledC3 } from "../thread/digests.testing.ts";
import { constellationView } from "./model.ts";
import { paperConstellation } from "./output/paper.testing.ts";
import { constellationShownOf, type Followed, lastFollowed, watchFor } from "./feed.ts";
import { initialFeed } from "./feed/index.ts";
import { follow, watchStore } from "./follow.ts";
import { observeFeed } from "./follow.testing.ts";

const source = paperConstellation(Date.parse("2026-12-15T12:00:00Z"));

const snapshot = ConstellationStreamItem.cases.Snapshot.make({
  sequence: Sequence.make(1),
  constellation: source.constellation,
  projections: source.projections,
  proposals: [],
  progress: [],
  messages: [],
  digests: [],
  handovers: [],
});

/** A client whose stream sends a Snapshot and whose follow-up status read waits until released. */
const pausedClient = () => {
  const asked = Promise.withResolvers<void>();
  const read = Promise.withResolvers<void>();

  const status = () =>
    Effect.promise(async () => {
      asked.resolve();
      await read.promise;

      return new ConstellationResult({
        summary: "",
        next: "",
        revision: Revision.make(1),
        sequence: Sequence.make(2),
        constellation: source.constellation,
        projections: source.projections,
        proposals: [],
      });
    });

  const methods = {
    // SAFETY: follow runs the subscription as a Stream (AsQueue false), which this returns.
    "constellation.subscribe": (() =>
      Stream.concat(
        Stream.make(snapshot),
        Stream.never
      )) as DaemonClient["constellation.subscribe"],
    // SAFETY: follow runs the status read as an Effect, which this returns.
    "constellation.status": status as DaemonClient["constellation.status"],
    // SAFETY: an empty session stream reads as no Lead.
    subscribeSession: (() => Stream.empty) as DaemonClient["subscribeSession"],
  };

  // SAFETY: follow calls only these three methods.
  return { client: methods as DaemonClient, asked: asked.promise, release: read.resolve };
};

test("a status read that lands after the source changed never publishes", async () => {
  const { client, asked, release } = pausedClient();
  const published: Array<Followed> = [];
  const close = observeFeed(client, ConstellationId.make("old"), (feed) => published.push(feed));

  await asked;
  close();
  release();
  await Bun.sleep(20);

  expect(published.map((f) => f.source)).toEqual([source]);
});

test("a feed from another Host or Constellation reads as connecting; an idle row keeps its last", () => {
  const store = watchStore("c1");
  const ask = store.open({ hostId: "A", constellationId: "c1", epoch: 1 });
  const value = { source, lead: null, ledger: initialFeed.ledger, asOf: null };
  store.step(ask, (f) => feedValue(f, value));

  const shown = (host: string | undefined, id: string) =>
    lastFollowed(watchFor(store.get(), host, id), id);

  expect(shown("A", "c1")).toBe(value);
  expect(shown("B", "c1")).toBeNull();
  expect(shown("A", "c2")).toBeNull();
  expect(shown(undefined, "c1")).toBe(value);
});

/** Each connection's stream: a Snapshot once `send` is called, else nothing yet. */
const connection = () => {
  const ready = Promise.withResolvers<void>();

  const methods = {
    // SAFETY: follow runs the subscription as a Stream (AsQueue false), which this returns.
    "constellation.subscribe": (() =>
      Stream.concat(
        Stream.fromEffect(Effect.promise(() => ready.promise)).pipe(Stream.as(snapshot)),
        Stream.never
      )) as DaemonClient["constellation.subscribe"],
    // SAFETY: the status read after a Snapshot never answers here; the Snapshot alone publishes.
    "constellation.status": (() => Effect.never) as DaemonClient["constellation.status"],
    // SAFETY: an empty session stream reads as no Lead.
    subscribeSession: (() => Stream.empty) as DaemonClient["subscribeSession"],
  };

  // SAFETY: follow calls only these three methods.
  return { client: methods as DaemonClient, send: ready.resolve };
};

test("after a reconnect the last feed reads 'as of' the drop until the new Snapshot", async () => {
  const store = watchStore("c1");
  const start = (epoch: number) => store.open({ hostId: "A", constellationId: "c1", epoch });
  const current = () => constellationShownOf(store.get(), store.get().ask.input, "connected");
  const first = connection();
  const ask = start(1);
  const closeFirst = follow(first.client, ask, store.step);
  first.send();
  await Bun.sleep(10);
  expect(current()).toMatchObject({ followed: { asOf: null }, stale: null });

  // The Host is back on epoch 2, its Snapshot not yet in.
  closeFirst();
  store.lost(ask, "11:42");
  const second = connection();
  const closeSecond = follow(second.client, start(2), store.step);
  await Bun.sleep(10);
  expect(current()).toMatchObject({ followed: { asOf: "11:42" }, stale: "As of 11:42" });

  second.send();
  await Bun.sleep(10);
  expect(current()).toMatchObject({ followed: { asOf: null }, stale: null });
  closeSecond();
});

/** A Host that sends `items` after its Snapshot; the status read has no digests, as a real one. */
const streamingClient = (items: ReadonlyArray<ConstellationStreamItem>, onStatus: () => void) => {
  const status = () =>
    Effect.sync(onStatus).pipe(
      Effect.as(
        new ConstellationResult({
          summary: "",
          next: "",
          revision: Revision.make(12),
          sequence: Sequence.make(5),
          constellation: source.constellation,
          projections: source.projections,
          proposals: [],
        })
      )
    );

  const methods = {
    // SAFETY: follow runs the subscription as a Stream (AsQueue false), which this returns.
    "constellation.subscribe": (() =>
      Stream.concat(
        Stream.fromIterable(items),
        Stream.never
      )) as DaemonClient["constellation.subscribe"],
    // SAFETY: follow runs the status read as an Effect, which this returns.
    "constellation.status": status as DaemonClient["constellation.status"],
    // SAFETY: an empty session stream reads as no Lead.
    subscribeSession: (() => Stream.empty) as DaemonClient["subscribeSession"],
  };

  // SAFETY: follow calls only these three methods.
  return methods as DaemonClient;
};

const event = (sequence: number, value: ConstellationEvent) =>
  ConstellationStreamItem.cases.Event.make({
    envelope: {
      sequence: Sequence.make(sequence),
      occurredAt: "2026-12-15T11:51:00.000Z",
      commandId: null,
      event: value,
    },
  });

/** Polls in short steps until `done` holds, so the test waits only as long as the code takes. */
const until = async (done: () => boolean) => {
  for (let n = 0; n < 400 && !done(); n++) await Bun.sleep(5);
};

const lastLive = (published: ReadonlyArray<Followed>) => {
  const last = published.at(-1);

  if (last === undefined) throw new Error("nothing live was published");

  return last;
};

test("the Snapshot's digests outlive the status read, and LeadNotified adds one with its items", async () => {
  const graph = { constellationId: ConstellationId.make("paper"), revision: Revision.make(11) };

  const published: Array<Followed> = [];
  let beforeStatus: number | null = null;

  const client = streamingClient(
    [
      ConstellationStreamItem.cases.Snapshot.make({
        ...snapshot,
        digests: [digestOf("t1", [settledC3])],
      }),
      event(
        2,
        ConstellationEvent.cases.NotificationQueued.make({ ...graph, notification: blockedB3 })
      ),
      event(
        3,
        ConstellationEvent.cases.LeadNotified.make({
          ...graph,
          leadSessionId: SessionId.make("lead"),
          items: ["n2"],
          turnId: TurnId.make("t2"),
        })
      ),
    ],
    () => {
      beforeStatus = published.length;
    }
  );

  const close = observeFeed(client, ConstellationId.make("paper"), (feed) => published.push(feed));
  // The debounced status read publishes its graph last; the digests must survive it.
  await until(() => beforeStatus !== null && published.length > beforeStatus);
  close();
  expect(beforeStatus).not.toBeNull();

  const { ledger } = lastLive(published);

  expect(ledger.digests.map((d) => [d.turnId, d.items.map((n) => n.id), d.at])).toEqual([
    ["t1", ["n1"], "2026-12-15T11:41:00.000Z"],
    ["t2", ["n2"], "2026-12-15T11:51:00.000Z"],
  ]);
});

for (const delayed of ["status", "Lead"]) {
  test(`a late ${delayed} read cannot publish over a newer approval`, async () => {
    const approved = paperConstellation(Date.parse("2026-12-15T12:00:00Z"), false, false, {
      approved: ["B3-a2"],
    });

    const release = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    const feeds: Array<Followed> = [];

    const change = event(
      2,
      ConstellationEvent.cases.NotificationQueued.make({
        constellationId: source.constellation.id,
        revision: Revision.make(12),
        notification: blockedB3,
      })
    );

    let reads = 0;

    const status = () =>
      Effect.promise(async () => {
        const n = ++reads;

        if (n === 1 && delayed === "status") {
          jest.useFakeTimers();
          started.resolve();
          await release.promise;
        }

        return new ConstellationResult({
          summary: "",
          next: "",
          revision: Revision.make(11 + n),
          sequence: Sequence.make(n),
          proposals: [],
          ...(n === 1 ? source : approved),
        });
      });

    const session = () => {
      if (reads !== 1) return Stream.empty;
      started.resolve();

      return Stream.fromEffect(Effect.promise(() => release.promise)).pipe(Stream.drain);
    };

    const subscribe = () =>
      Stream.concat(
        Stream.make(snapshot),
        Stream.fromEffect(Effect.promise(() => started.promise)).pipe(Stream.as(change))
      );

    const methods = {
      // SAFETY: follow consumes the Stream form of this subscription.
      "constellation.subscribe": subscribe as DaemonClient["constellation.subscribe"],
      // SAFETY: follow consumes the Effect result, never discarding it.
      "constellation.status": status as DaemonClient["constellation.status"],
      // SAFETY: an empty session stream reads as no Lead.
      subscribeSession: session as DaemonClient["subscribeSession"],
    };

    // SAFETY: follow calls only these three methods.
    const client = methods as DaemonClient;

    const close = observeFeed(client, source.constellation.id, (feed) => feeds.push(feed));

    const handed = () =>
      constellationView(lastLive(feeds).source, 0).tasks.find((t) => t.id === "B3")?.handed;

    try {
      if (delayed === "status") {
        await started.promise;

        // The next event cannot start a competing read, even past the burst window.
        try {
          for (let i = 0; i < 20; i++) await Promise.resolve();
          jest.advanceTimersByTime(200);
          expect(reads).toBe(1);
        } finally {
          jest.useRealTimers();
        }

        release.resolve();
      }

      await until(() => reads === 2 && handed() === null);
      expect(handed()).toBeNull();
      const count = feeds.length;
      release.resolve();
      await Bun.sleep(20);
      expect(handed()).toBeNull();
      expect(feeds).toHaveLength(count);
    } finally {
      release.resolve();
      close();
    }
  });
}
