import { expect, setDefaultTimeout, test } from "bun:test";
import type { DaemonClient } from "@polaris/client/rpc";
import { DomainEvent, SessionId, type SessionStreamItem } from "@polaris/protocol";
import { Effect, Queue, Stream } from "effect";
import { event, request, snapshot, turn } from "../thread/daemon.testing.ts";
import {
  createSessionFeed,
  followSession,
  type Loaded,
  type SessionView,
} from "./followSession.ts";
import { eventually, WAITING_TEST_MS } from "../waiting.testing.ts";

setDefaultTimeout(WAITING_TEST_MS);

const sessionId = SessionId.make("s-1");

const changed = event(2, DomainEvent.cases.ApprovalRequested.make({ request: request() }));

/** A Host whose first subscribe is the live feed and whose later ones are re-reads, answered by the test. */
const fakeHost = () => {
  let push: ((item: SessionStreamItem) => void) | null = null;
  const reads: Array<PromiseWithResolvers<SessionStreamItem>> = [];
  let subscribes = 0;

  const subscribeSession = () => {
    subscribes += 1;

    if (subscribes === 1)
      return Stream.callback<SessionStreamItem>((queue) =>
        Effect.sync(() => {
          push = (item) => void Queue.offerUnsafe(queue, item);
        })
      );

    const read = Promise.withResolvers<SessionStreamItem>();
    reads.push(read);

    return Stream.fromEffect(Effect.promise(() => read.promise));
  };

  // SAFETY: followSession subscribes as a Stream (AsQueue false), which is what this returns.
  const feedOnly = { subscribeSession: subscribeSession as DaemonClient["subscribeSession"] };
  // SAFETY: followSession calls only subscribeSession; nothing else on the client is touched.
  const client = feedOnly as DaemonClient;

  return {
    client,
    reads,
    live: () => push !== null,
    push: (item: SessionStreamItem) => push?.(item),
  };
};

/** The re-read debounce here; the app's is 150 ms. */
const DEBOUNCE_MS = 0;

const turnsOf = (view: Loaded<SessionView>) =>
  view.kind === "ready" ? view.value.turns.map((t) => String(t.id)) : view.kind;

const newest = (view: Loaded<SessionView>) => turnsOf(view).at(-1);

const following = (host: ReturnType<typeof fakeHost>) =>
  eventually("the live feed opened", () => host.live());

const reading = (host: ReturnType<typeof fakeHost>, count: number) =>
  eventually(`re-read ${count} started`, () => host.reads.length === count);

test("an older re-read that answers last never replaces a newer one", async () => {
  const host = fakeHost();
  const seen: Array<Loaded<SessionView>> = [];
  const stop = followSession(host.client, sessionId, (view) => seen.push(view), DEBOUNCE_MS);
  const shows = (id: string) => eventually(`${id} shows`, () => seen.some((v) => newest(v) === id));

  await following(host);
  host.push(snapshot([{ turn: turn(0) }]));
  host.push(changed);
  await reading(host, 1);
  host.push(changed);
  await reading(host, 2);

  host.reads[1]?.resolve(snapshot([{ turn: turn(0) }, { turn: turn(1) }]));
  await shows("t-1");
  host.reads[0]?.resolve(snapshot([{ turn: turn(9) }]));
  // A later re-read goes the same way as the stale answer, so the stale one had its chance first.
  host.push(changed);
  await reading(host, 3);
  host.reads[2]?.resolve(snapshot([{ turn: turn(0) }, { turn: turn(1) }, { turn: turn(2) }]));
  await shows("t-2");

  expect(seen.map(newest)).toEqual(["t-0", "t-1", "t-2"]);
  stop();
});

test("a re-read that answers after the Review closed sets nothing", async () => {
  /** A Review whose re-read is waiting for its answer, and what it was told. */
  const waiting = async () => {
    const host = fakeHost();
    const seen: Array<Loaded<SessionView>> = [];
    const stop = followSession(host.client, sessionId, (view) => seen.push(view), DEBOUNCE_MS);

    await following(host);
    host.push(snapshot([{ turn: turn(0) }]));
    host.push(changed);
    await reading(host, 1);

    return {
      seen,
      stop,
      answer: () => host.reads[0]?.resolve(snapshot([{ turn: turn(0) }, { turn: turn(1) }])),
    };
  };

  const closed = await waiting();
  const open = await waiting();

  closed.stop();
  closed.answer();
  open.answer();
  await eventually("the open Review shows the answer", () => open.seen.length === 2);

  expect(closed.seen.map(turnsOf)).toEqual([["t-0"]]);
  open.stop();
});

test("another session or Host reads as loading at once, and the last one's late answers never show", async () => {
  const first = fakeHost();
  const sessions = createSessionFeed(DEBOUNCE_MS);

  sessions.sync(first.client, "host-a", "s-1");
  await following(first);
  first.push(snapshot([{ turn: turn(0) }]));
  first.push(changed);
  await reading(first, 1);
  expect(turnsOf(sessions.get("host-a", "s-1"))).toEqual(["t-0"]);

  expect(sessions.get("host-a", "s-2")).toEqual({ kind: "loading" });
  const seen: Array<Loaded<SessionView>> = [];
  sessions.subscribe(() => seen.push(sessions.get("host-a", "s-2")));
  sessions.sync(first.client, "host-a", "s-2");
  first.reads[0]?.resolve(snapshot([{ turn: turn(0) }, { turn: turn(1) }]));
  first.push(snapshot([{ turn: turn(0) }, { turn: turn(1) }, { turn: turn(2) }]));
  expect(sessions.get("host-a", "s-2")).toEqual({ kind: "loading" });

  // The second subscribe after the live feed is s-2's own feed.
  await reading(first, 2);
  first.reads[1]?.resolve(snapshot([{ turn: turn(5) }]));
  await eventually("s-2's own Snapshot shows", () => seen.some((v) => v.kind === "ready"));
  expect(seen.map(turnsOf)).toEqual(["loading", ["t-5"]]);

  const other = fakeHost();
  sessions.sync(other.client, "host-b", "s-2");
  expect(sessions.get("host-b", "s-2")).toEqual({ kind: "loading" });
  sessions.dispose();
});
