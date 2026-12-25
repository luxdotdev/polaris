import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import type { ClientBlobs, DaemonClient } from "@polaris/client/rpc";
import { HostId, HostInfo } from "@polaris/protocol";
import { Effect, Stream } from "effect";
import type { HostConnection, HostStatus } from "../../runtime/hostConnection.ts";
import { eventually, WAITING_TEST_MS } from "../../waiting.testing.ts";
import { type CacheFiles, createHomeCache, recordName } from "../cache/homeCache.ts";
import { recordText } from "../cache/record.ts";
import {
  AT,
  commandApproval,
  minutesAgo,
  session,
  snapshot,
  summary,
  synchronized,
  workspace,
} from "../fixtures.testing.ts";
import { buildHome } from "../model/home.ts";
import { applyHostItem, emptyHostFeed } from "./fold.ts";
import { type FollowedHostsStore, followedHostsStore } from "./followedHosts.ts";
import { shownHostsOf } from "./shownHosts.ts";
import { homeHostsOf } from "./useFollowedHosts.ts";

setDefaultTimeout(WAITING_TEST_MS);

const items = [
  snapshot({
    workspaces: [workspace("w1", "polaris")],
    sessions: [
      summary(session({ id: "asks", state: "needs-you" }), [
        commandApproval("asks", "r1", "bun test", minutesAgo(5)),
      ]),
      summary(session({ id: "works", state: "working", updatedAt: minutesAgo(1) })),
      summary(session({ id: "ended", updatedAt: minutesAgo(30) })),
    ],
  }),
  synchronized(),
];

const blobs: ClientBlobs = {
  offer: () => Effect.die("no blobs"),
  take: () => Effect.die("no blobs"),
  takeStream: () => Stream.die("no blobs"),
};

/** A Host whose first attempt is on its way until `answer`. */
const openingHost = (hostId: string, teammate: HostConnection["teammate"] = null) => {
  const listeners = new Set<() => void>();
  let live: ReturnType<HostConnection["live"]> = null;

  let status: HostStatus = {
    state: "reconnecting",
    failure: null,
    attempt: 0,
    nextAttemptAt: null,
    host: null,
    capabilities: [],
    epoch: 0,
    latencyMs: null,
    lastSeenAt: null,
    frontAt: null,
  };

  const connection: HostConnection = {
    hostId,
    name: hostId,
    route: "relay",
    teammate,
    status: () => status,
    live: () => live,
    subscribe: (listener) => {
      listeners.add(listener);

      return () => listeners.delete(listener);
    },
    run: () => Promise.reject(new Error("not used")),
    retryNow: () => {},
    checkAlive: () => {},
    close: () => Promise.resolve(),
  };

  const change = (next: Partial<HostStatus>) => {
    status = { ...status, ...next };

    for (const listener of listeners) listener();
  };

  const subscribeHost = () => Stream.concat(Stream.fromIterable(items), Stream.never);
  // SAFETY: the feed subscribes as a Stream (AsQueue false), which is what this returns.
  const feedOnly = { subscribeHost: subscribeHost as DaemonClient["subscribeHost"] };
  // SAFETY: the host feed calls only subscribeHost; nothing else on the client is touched.
  const client = feedOnly as DaemonClient;

  const host = new HostInfo({
    hostId: HostId.make(hostId),
    hostname: "vega-studio",
    platform: "darwin-arm64",
    daemonVersion: "0.0.0",
    homeDir: "/Users/sam",
    startedAt: AT,
  });

  return {
    connection,
    fail: () => change({ attempt: 1 }),
    answer: () => {
      live = { epoch: 1, client, blobs, host, capabilities: [], shares: [] };
      change({ state: "connected", epoch: 1, host });
    },
  };
};

const phone = (kept: ReadonlyArray<string> = []) => {
  const state = items.reduce(applyHostItem, emptyHostFeed);

  const texts = new Map(
    kept.map((id) => [
      recordName(id),
      recordText(id, { name: "vega-studio", state }, Date.now()) ?? "",
    ])
  );

  const files: CacheFiles = {
    read: async (name) => texts.get(name) ?? null,
    write: async (name, text) => void texts.set(name, text),
    remove: async (name) => void texts.delete(name),
    list: async () => [...texts.keys()],
  };

  return { texts, cache: createHomeCache(files) };
};

const screen = (store: FollowedHostsStore) => buildHome(shownHostsOf(store.snapshot()), null);

const outside = (store: FollowedHostsStore) => buildHome(homeHostsOf(store.snapshot()), null);

const places = (store: FollowedHostsStore) =>
  Object.values(screen(store).sections).map((rows) => rows.map(({ key, since }) => [key, since]));

const stores: FollowedHostsStore[] = [];

const following = (cache: Parameters<typeof followedHostsStore>[0]) => {
  const store = followedHostsStore(cache);

  stores.push(store);

  return store;
};

afterEach(() => {
  for (const store of stores.splice(0)) store.follow([]);
});

test("a cold start draws the last launch's rows before any connection, then the live ones in place", async () => {
  const studio = openingHost("studio");
  const store = following(phone(["studio"]).cache);

  store.follow([studio.connection]);
  expect(screen(store).empty).toBe("loading");
  await eventually("the kept rows", () => screen(store).empty === null);

  const cold = screen(store);
  const before = places(store);

  expect(before.map((rows) => rows.length)).toEqual([1, 1, 1]);
  expect(cold).toMatchObject({ needsYou: 0, working: 0, updating: true, attention: null });
  // Shown, but with nothing to answer and nothing for the widgets or the Live Activity.
  expect(cold.sections.needsYou.map((row) => [row.stale, row.approval])).toEqual([[true, null]]);
  expect(outside(store).sections).toEqual({ needsYou: [], working: [], recent: [] });

  studio.answer();
  await eventually("the live rows", () => screen(store).needsYou === 1);

  expect(places(store)).toEqual(before);
  expect(screen(store)).toMatchObject({
    working: 1,
    updating: false,
    confirmed: true,
    attention: null,
  });
  expect(screen(store).sections.needsYou[0]?.approval?.id).toBeDefined();
});

test("a Host whose first attempt fails is named over the rows it left", async () => {
  const studio = openingHost("studio");
  const store = following(phone(["studio"]).cache);

  store.follow([studio.connection]);
  await eventually("the kept rows", () => screen(store).empty === null);
  studio.fail();

  expect(screen(store)).toMatchObject({
    attention: "vega-studio reconnecting",
    updating: false,
    confirmed: false,
    empty: null,
  });
});

test("what a feed brings is kept for the next launch, but never a Teammate's Host", async () => {
  const mine = openingHost("studio");

  const theirs = openingHost("shared", {
    personId: "p1",
    role: "commenter",
    ownerName: "Robin",
  });

  const { cache, texts } = phone();
  const store = following(cache);

  store.follow([mine.connection, theirs.connection]);
  mine.answer();
  theirs.answer();
  await eventually("both feeds", () => screen(store).needsYou === 2);
  await cache.flush();

  expect([...texts.keys()]).toEqual([recordName("studio")]);
});
