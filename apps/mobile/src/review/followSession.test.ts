import { expect, test } from "bun:test";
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

const sessionId = SessionId.make("s-1");

const changed = event(2, DomainEvent.cases.ApprovalRequested.make({ request: request() }));

/** A Host whose first subscribe is the live feed and whose later ones are re-reads, answered by the test. */
const fakeHost = () => {
  let push: (item: SessionStreamItem) => void = () => undefined;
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

  return { client, reads, push: (item: SessionStreamItem) => push(item) };
};

/** The re-read debounce here; the app's is 150 ms. */
const DEBOUNCE_MS = 10;

/** Past the debounce, so the burst's re-read has started. */
const afterDebounce = () => new Promise((resolve) => setTimeout(resolve, DEBOUNCE_MS * 3));

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

const turnsOf = (view: Loaded<SessionView>) =>
  view.kind === "ready" ? view.value.turns.map((t) => String(t.id)) : view.kind;

test("an older re-read that answers last never replaces a newer one", async () => {
  const host = fakeHost();
  let shown: Loaded<SessionView> = { kind: "loading" };
  const stop = followSession(host.client, sessionId, (view) => (shown = view), DEBOUNCE_MS);

  await settle();
  host.push(snapshot([{ turn: turn(0) }]));
  host.push(changed);
  await afterDebounce();
  host.push(changed);
  await afterDebounce();
  expect(host.reads.length).toBe(2);

  host.reads[1]?.resolve(snapshot([{ turn: turn(0) }, { turn: turn(1) }]));
  await settle();
  host.reads[0]?.resolve(snapshot([{ turn: turn(0) }]));
  await settle();

  expect(turnsOf(shown)).toEqual(["t-0", "t-1"]);
  stop();
});

test("a re-read that answers after the Review closed sets nothing", async () => {
  const host = fakeHost();
  const seen: Array<Loaded<SessionView>> = [];
  const stop = followSession(host.client, sessionId, (view) => seen.push(view), DEBOUNCE_MS);

  await settle();
  host.push(snapshot([{ turn: turn(0) }]));
  host.push(changed);
  await afterDebounce();
  stop();

  host.reads[0]?.resolve(snapshot([{ turn: turn(0) }, { turn: turn(1) }]));
  await settle();

  expect(seen.map(turnsOf)).toEqual([["t-0"]]);
});

test("another session or Host reads as loading at once, and the last one's late answers never show", async () => {
  const first = fakeHost();
  const sessions = createSessionFeed(DEBOUNCE_MS);

  sessions.sync(first.client, "host-a", "s-1");
  await settle();
  first.push(snapshot([{ turn: turn(0) }]));
  first.push(changed);
  await afterDebounce();
  expect(turnsOf(sessions.get("host-a", "s-1"))).toEqual(["t-0"]);

  expect(sessions.get("host-a", "s-2")).toEqual({ kind: "loading" });
  sessions.sync(first.client, "host-a", "s-2");
  first.reads[0]?.resolve(snapshot([{ turn: turn(0) }, { turn: turn(1) }]));
  first.push(snapshot([{ turn: turn(0) }, { turn: turn(1) }, { turn: turn(2) }]));
  await settle();
  expect(sessions.get("host-a", "s-2")).toEqual({ kind: "loading" });

  const other = fakeHost();
  sessions.sync(other.client, "host-b", "s-2");
  expect(sessions.get("host-b", "s-2")).toEqual({ kind: "loading" });
  sessions.dispose();
});
