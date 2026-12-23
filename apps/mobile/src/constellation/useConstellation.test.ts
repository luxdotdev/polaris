import { expect, setDefaultTimeout, test } from "bun:test";
import type { DaemonClient } from "@polaris/client/rpc";
import {
  ConstellationEvent,
  ConstellationId,
  ConstellationResult,
  ConstellationStreamItem,
  Revision,
  Sequence,
  SessionId,
  StallAudit,
  TurnId,
} from "@polaris/protocol";
import { feedValue } from "@polaris/view-state";
import { Effect, Stream } from "effect";
import { blockedB3, digestOf, settledC3 } from "../thread/digests.testing.ts";
import { paperConstellation } from "./output/paper.testing.ts";
import { constellationShownOf, type Followed, lastFollowed, watchFor } from "./feed.ts";
import { initialFeed } from "./feed/index.ts";
import { follow, watchStore } from "./follow.ts";
import { observeFeed } from "./follow.testing.ts";
import { eventually, WAITING_TEST_MS } from "../waiting.testing.ts";

setDefaultTimeout(WAITING_TEST_MS);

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

test("a feed from another Host or Constellation reads as connecting; an idle row keeps its last", () => {
  const store = watchStore("c1");
  const ask = store.open({ hostId: "A", constellationId: "c1", epoch: 1 });
  const value = { source, lead: null, ledger: initialFeed.ledger, asOf: null, behind: false };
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

  const showsAsOf = (asOf: string | null) =>
    eventually(`a feed as of ${asOf}`, () => lastFollowed(store.get(), "c1")?.asOf === asOf);

  const first = connection();
  const ask = start(1);
  const closeFirst = follow(first.client, ask, store.step);
  first.send();
  await showsAsOf(null);
  expect(current()).toMatchObject({ followed: { asOf: null }, stale: null });

  // The Host is back on epoch 2, its Snapshot not yet in.
  closeFirst();
  store.lost(ask, "11:42");
  const second = connection();
  const closeSecond = follow(second.client, start(2), store.step);
  expect(current()).toMatchObject({ followed: { asOf: "11:42" }, stale: "As of 11:42" });

  second.send();
  await showsAsOf(null);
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
          audit: new StallAudit({ key: "k", working: [], gates: [], lead: true }),
        })
      ),
    ],
    () => {
      beforeStatus = published.length;
    }
  );

  const close = observeFeed(client, ConstellationId.make("paper"), (feed) => published.push(feed));
  // The debounced status read publishes its graph last; the digests must survive it.
  await eventually(
    "the status read publishes",
    () => beforeStatus !== null && published.length > beforeStatus
  );
  close();
  expect(beforeStatus).not.toBeNull();

  const { ledger } = lastLive(published);

  expect(ledger.digests.map((d) => [d.turnId, d.items.map((n) => n.id), d.at])).toEqual([
    ["t1", ["n1"], "2026-12-15T11:41:00.000Z"],
    ["t2", ["n2"], "2026-12-15T11:51:00.000Z"],
  ]);
  expect(ledger.digests.map((d) => d.audit?.lead ?? null)).toEqual([null, true]);
});
