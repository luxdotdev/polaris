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
