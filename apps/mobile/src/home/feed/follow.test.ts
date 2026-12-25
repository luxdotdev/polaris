import { expect, setDefaultTimeout, test } from "bun:test";
import type { ClientBlobs, DaemonClient } from "@polaris/client/rpc";
import { HostId, HostInfo, type HostStreamItem } from "@polaris/protocol";
import { Effect, Stream } from "effect";
import { session, snapshot, summary, synchronized } from "../fixtures.testing.ts";
import { type FollowedHost, followHost } from "./follow.ts";
import type { HostStatus, LiveHost } from "../../runtime/hostConnection.ts";
import type { HostLink } from "./link.ts";
import { eventually, WAITING_TEST_MS } from "../../waiting.testing.ts";

setDefaultTimeout(WAITING_TEST_MS);

const hostInfo = new HostInfo({
  hostId: HostId.make("h1"),
  hostname: "studio",
  platform: "darwin-arm64",
  daemonVersion: "0.0.0",
  homeDir: "/Users/lucas",
  startedAt: "2026-10-27T12:00:00.000Z",
});

/** A Host whose connection the test brings up and down, as the runtime's HostConnection would. */
const fakeLink = () => {
  const listeners = new Set<() => void>();
  let live: LiveHost | null = null;

  let status: HostStatus = {
    state: "offline",
    failure: null,
    attempt: 1,
    nextAttemptAt: null,
    host: null,
    capabilities: [],
    epoch: 0,
    latencyMs: null,
    lastSeenAt: null,
    frontAt: null,
  };

  const link: HostLink = {
    hostId: "h1",
    name: "Vega Studio",
    route: "dev-bridge",
    status: () => status,
    live: () => live,
    subscribe: (listener) => {
      listeners.add(listener);

      return () => listeners.delete(listener);
    },
  };

  const connect = (epoch: number, items: ReadonlyArray<HostStreamItem>, refusal?: Error) => {
    const stream = () =>
      refusal === undefined
        ? Stream.concat(Stream.fromIterable(items), Stream.never)
        : Stream.fail(refusal);

    // SAFETY: the feed subscribes as a Stream (AsQueue false), which is what this returns.
    const feedOnly = { subscribeHost: stream as DaemonClient["subscribeHost"] };
    // SAFETY: the host feed calls only subscribeHost; nothing else on the client is touched.
    const client = feedOnly as DaemonClient;

    live = { epoch, client, blobs, host: hostInfo, capabilities: [], shares: [] };
    status = { ...status, state: "connected", epoch };

    for (const listener of listeners) listener();
  };

  return { link, connect, waiting: () => listeners.size > 0 };
};

// The host feed reads no blobs.
const blobs: ClientBlobs = {
  offer: () => Effect.die("no blobs"),
  take: () => Effect.die("no blobs"),
  takeStream: () => Stream.die("no blobs"),
};

test("a Host that is offline when Home opens is followed once it connects", async () => {
  const { link, connect, waiting } = fakeLink();
  let latest: FollowedHost | null = null;

  const stop = followHost(link, (followed) => {
    latest = followed;
  });

  await eventually("the feed waits on the offline Host", waiting);
  expect(latest).toBeNull();

  connect(1, [
    snapshot({ sessions: [summary(session({ id: "s1", state: "working" }))] }),
    synchronized(),
  ]);
  await eventually("the feed is synchronized", () => latest?.state.synchronized === true);
  stop();

  expect(latest).not.toBeNull();
  const followed: FollowedHost = latest!;

  expect(followed.seen).toBe(true);
  expect([...followed.state.sessions.keys()]).toEqual(["s1"]);
});

test("a Daemon that refuses the feed is said in its own words, not the Cause around them", async () => {
  const { link, connect } = fakeLink();
  let latest: FollowedHost | null = null;

  const stop = followHost(link, (followed) => {
    latest = followed;
  });

  connect(1, [], new Error("this device isn't granted Home on this host"));
  await eventually("the refusal", () => latest?.error != null);
  stop();

  expect(latest).toMatchObject({
    seen: false,
    error: "this device isn't granted Home on this host",
  });
});
