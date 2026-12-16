import { expect, test } from "bun:test";
import { askFor, feedStart, type FeedState } from "@polaris/view-state";
import { Option } from "effect";
import type { FeedInput, Followed } from "./feed.ts";
import { follow, watchStore } from "./follow.ts";
import { initialFeed } from "./feed/index.ts";
import { answer, fakeHost, leadSnapshot, settle, sourceNamed } from "./follow.testing.ts";

const A: FeedInput = { hostId: "mac", constellationId: "c1", epoch: 1 };

const shownName = (store: ReturnType<typeof watchStore>) =>
  Option.getOrNull(store.get().feed.value)?.source.constellation.name ?? null;

test("a status read that answers after its subscription closed changes nothing", async () => {
  const host = fakeHost();
  const store = watchStore("c1");
  const close = follow(host.client, store.open(A), store.step);
  await settle();

  host.snapshot(sourceNamed("first"));
  await settle(200);
  close();
  answer(host.statusReads[0], sourceNamed("after close"));
  await settle();

  expect(shownName(store)).toBe("first");
});

test("an older subscription's late read never lands over the newer one's", async () => {
  const host = fakeHost();
  const store = watchStore("c1");
  const closeOld = follow(host.client, store.open(A), store.step);
  await settle();

  host.snapshot(sourceNamed("old"));
  await settle(200);
  // Without cleanup between them, as when a reconnect's effect runs before the old one is gone.
  follow(host.client, store.open({ ...A, epoch: 2 }), store.step);
  await settle();
  host.snapshot(sourceNamed("new"));
  await settle();
  answer(host.statusReads[0], sourceNamed("old, late"));
  await settle();

  expect(shownName(store)).toBe("new");
  closeOld();
});

test("a slow lead read never overwrites a newer one", async () => {
  const host = fakeHost();
  const store = watchStore("c1");

  follow(host.client, store.open(A), store.step);
  await settle();
  host.snapshot(sourceNamed("c"));
  await settle(200);
  answer(host.statusReads[0], sourceNamed("c"));
  await settle();
  host.snapshot(sourceNamed("c"));
  await settle(200);
  answer(host.statusReads[1], sourceNamed("c"));
  await settle();
  answer(host.leadReads[1], leadSnapshot("newer"));
  await settle();
  answer(host.leadReads[0], leadSnapshot("older"));
  await settle();

  expect(Option.getOrNull(store.get().feed.value)?.lead?.model).toBe("newer");
});

test("a refusal ends the watch with the Host's words, and a reconnect asks again", async () => {
  const host = fakeHost();
  const store = watchStore("c1");

  follow(host.client, store.open(A), store.step);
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
