import { expect, test } from "bun:test";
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
import { Effect, Stream } from "effect";
import { blockedB3, digestOf, settledC3 } from "../thread/digests.testing.ts";
import { paperConstellation } from "./output/paper.testing.ts";
import { type ConstellationFeed, feedFor, follow, sourceKey } from "./useConstellation.ts";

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
  const published: Array<ConstellationFeed> = [];
  const close = follow(client, ConstellationId.make("old"), (feed) => published.push(feed));

  await asked;
  close();
  release();
  await Bun.sleep(20);

  expect(published.map((f) => f.kind)).toEqual(["live"]);
});

test("a feed from another Host or Constellation reads as connecting; an idle row keeps its last", () => {
  const failed: ConstellationFeed = { kind: "failed", message: "gone" };
  const scoped = { key: sourceKey("A", "c1"), feed: failed };

  expect(feedFor(scoped, sourceKey("A", "c1"))).toBe(failed);
  expect(feedFor(scoped, sourceKey("B", "c1"))).toEqual({ kind: "connecting" });
  expect(feedFor(scoped, sourceKey("A", "c2"))).toEqual({ kind: "connecting" });
  expect(feedFor(scoped, null)).toBe(failed);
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

const lastLive = (published: ReadonlyArray<ConstellationFeed>) => {
  const last = published.findLast((f) => f.kind === "live");

  if (last?.kind !== "live") throw new Error("nothing live was published");

  return last;
};

test("the Snapshot's digests outlive the status read, and LeadNotified adds one with its items", async () => {
  const graph = { constellationId: ConstellationId.make("paper"), revision: Revision.make(11) };

  const published: Array<ConstellationFeed> = [];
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

  const close = follow(client, ConstellationId.make("paper"), (feed) => published.push(feed));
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
