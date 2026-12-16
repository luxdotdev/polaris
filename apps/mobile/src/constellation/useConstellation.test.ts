import { expect, test } from "bun:test";
import type { DaemonClient } from "@polaris/client/rpc";
import {
  ConstellationId,
  ConstellationResult,
  ConstellationStreamItem,
  Revision,
  Sequence,
} from "@polaris/protocol";
import { Effect, Stream } from "effect";
import { paperConstellation } from "./output/paper.testing.ts";
import {
  type ConstellationFeed,
  EMPTY,
  feedFor,
  follow,
  lost,
  published,
  sourceKey,
} from "./useConstellation.ts";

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
  const scoped = published(sourceKey("A", "c1"), 1, failed);

  expect(feedFor(scoped, sourceKey("A", "c1"), 1)).toBe(failed);
  expect(feedFor(scoped, sourceKey("B", "c1"), 1)).toEqual({ kind: "connecting" });
  expect(feedFor(scoped, sourceKey("A", "c2"), 1)).toEqual({ kind: "connecting" });
  expect(feedFor(scoped, null, 1)).toBe(failed);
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
  const key = sourceKey("A", "c1");
  const id = ConstellationId.make("c1");
  let scoped = EMPTY;
  const at = (epoch: number) => feedFor(scoped, key, epoch);

  const first = connection();
  const closeFirst = follow(first.client, id, (feed) => (scoped = published(key, 1, feed)));
  first.send();
  await Bun.sleep(10);
  expect(at(1)).toMatchObject({ kind: "live", asOf: null });

  // The connection drops at 11:42; the Host is back on epoch 2, its Snapshot not yet in.
  closeFirst();
  scoped = lost(scoped, key, 1, "11:42");
  const second = connection();
  const closeSecond = follow(second.client, id, (feed) => (scoped = published(key, 2, feed)));
  await Bun.sleep(10);
  expect(at(2)).toMatchObject({ kind: "live", asOf: "11:42" });

  second.send();
  await Bun.sleep(10);
  expect(at(2)).toMatchObject({ kind: "live", asOf: null });
  closeSecond();
});
