import { expect, test } from "bun:test";
import { askFor, feedStart, type FeedState } from "@polaris/view-state";
import { Option } from "effect";
import { ConstellationShown, constellationShownOf, type FeedInput, type Followed } from "./feed.ts";
import { follow, watchStore } from "./follow.ts";
import { initialFeed } from "./feed/index.ts";
import {
  answer,
  type FakeHost,
  fakeHost,
  leadSnapshot,
  settle,
  sourceNamed,
} from "./follow.testing.ts";

const A: FeedInput = { hostId: "mac", constellationId: "c1", epoch: 1 };

const shownName = (store: ReturnType<typeof watchStore>) =>
  Option.getOrNull(store.get().feed.value)?.source.constellation.name ?? null;

const open = (host: FakeHost, store: ReturnType<typeof watchStore>, input = A) =>
  follow(host.client, store.open(input), store.step, host.later, host.deadline);

/** A Snapshot, then the status read its burst asks for. */
const snapshotRead = async (host: FakeHost, name: string) => {
  host.snapshot(sourceNamed(name));
  await settle();
  host.fire();
  await settle();
};

test("an older subscription's late read never lands over the newer one's", async () => {
  const host = fakeHost();
  const store = watchStore("c1");
  const closeOld = open(host, store);
  await settle();
  await snapshotRead(host, "old");
  // Without cleanup between them, as when a reconnect's effect runs before the old one is gone.
  const closeNew = open(host, store, { ...A, epoch: 2 });
  await settle();
  await snapshotRead(host, "new");
  expect(host.statusReads).toHaveLength(2);

  answer(host.statusReads[0], sourceNamed("old, late"));
  await settle();
  expect(shownName(store)).toBe("new");
  // The newer one's own read still lands, so a late one had the same way in.
  answer(host.statusReads[1], sourceNamed("new, read"));
  await settle();
  expect(shownName(store)).toBe("new, read");
  closeOld();
  closeNew();
});

test("a slow lead read never overwrites a newer one", async () => {
  const host = fakeHost();
  const store = watchStore("c1");
  const lead = () => Option.getOrNull(store.get().feed.value)?.lead?.model;
  const close = open(host, store);
  await settle();

  for (const read of [0, 1]) {
    await snapshotRead(host, "c");
    answer(host.statusReads[read], sourceNamed("c"));
    await settle();
  }

  expect(host.leadReads).toHaveLength(2);
  answer(host.leadReads[1], leadSnapshot("newer"));
  await settle();
  expect(lead()).toBe("newer");
  answer(host.leadReads[0], leadSnapshot("older"));
  await settle();
  expect(lead()).toBe("newer");
  close();
});

const followedNow = (store: ReturnType<typeof watchStore>) =>
  Option.getOrNull(store.get().feed.value);

const staleLine = (store: ReturnType<typeof watchStore>) => {
  const shown = constellationShownOf(store.get(), A, "connected");

  return ConstellationShown.$is("Live")(shown) ? shown.stale : null;
};

test("a Host slower than the first time limit gets longer ones until it answers, then keeps it (ENG-1681)", async () => {
  const host = fakeHost();
  const store = watchStore("c1");
  const close = open(host, store);
  await settle();
  await snapshotRead(host, "snapshot");

  for (const _ of [0, 1]) {
    host.expire();
    await settle();
    host.fire();
    await settle();
  }

  expect(host.limits).toEqual([10_000, 20_000, 40_000]);
  answer(host.statusReads[2], sourceNamed("read"));
  await settle();
  expect(shownName(store)).toBe("read");

  await snapshotRead(host, "later");
  expect(host.limits.at(-1)).toBe(40_000);
  close();
});

test("while its reads go unanswered the feed says so, until one lands (ENG-1681)", async () => {
  const host = fakeHost();
  const store = watchStore("c1");
  const close = open(host, store);
  await settle();
  await snapshotRead(host, "snapshot");
  expect(staleLine(store)).toBeNull();

  host.expire();
  await settle();
  expect(followedNow(store)?.source.constellation.name).toBe("snapshot");
  expect(staleLine(store)).toBe("Updates delayed · Polaris keeps trying");

  host.fire();
  await settle();
  answer(host.statusReads[1], sourceNamed("read"));
  await settle();
  expect(staleLine(store)).toBeNull();
  close();
});

test("a refusal ends the watch with the Host's words, and a reconnect asks again", async () => {
  const host = fakeHost();
  const store = watchStore("c1");

  open(host, store);
  await settle();
  host.reject("This constellation was archived");
  await settle();

  const ended = store.get().feed.end.pipe(Option.flatten, Option.getOrNull);

  expect(ended).toBe("This constellation was archived");
  store.open({ ...A, epoch: 2 });
  expect(Option.isNone(store.get().feed.end)).toBe(true);
});

test("opening another constellation starts empty; a reconnect keeps the last one", () => {
  const store = watchStore("c1");
  const ask = store.open(A);

  const followed: Followed = {
    source: sourceNamed("A"),
    lead: null,
    ledger: initialFeed.ledger,
    asOf: null,
    behind: false,
  };

  store.step(ask, (f: FeedState<Followed, string>) => ({ ...f, value: Option.some(followed) }));
  store.open({ ...A, epoch: 2 });
  expect(shownName(store)).toBe("A");
  store.open({ hostId: "mac", constellationId: "c2", epoch: 2 });
  expect(shownName(store)).toBeNull();
  expect(askFor(store.get(), { hostId: "mac", constellationId: "c2", epoch: 2 }).feed).toEqual(
    feedStart()
  );
});
