import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { ConnectFailure } from "@polaris/client/failures";
import { Effect } from "effect";
import { type HostConnection, type HostTransport, openHostConnection } from "./hostConnection.ts";
import { eventually, WAITING_TEST_MS } from "../waiting.testing.ts";

setDefaultTimeout(WAITING_TEST_MS);

const refused = new ConnectFailure({
  kind: "needs-attention",
  reason: "auth-failed",
  detail: "no",
});

const unreachable = new ConnectFailure({ kind: "transient", reason: "unreachable", detail: "no" });

/** A transport whose attempts answer in order: each failure, then attempts that never answer. */
const scripted = (failures: ReadonlyArray<ConnectFailure>) => {
  let opened = 0;

  const transport: HostTransport = {
    route: "relay",
    open: Effect.suspend(() => {
      const failure = failures[opened];

      opened += 1;

      return failure === undefined ? Effect.never : Effect.fail(failure);
    }),
  };

  return { transport, opened: () => opened };
};

const open: HostConnection[] = [];

afterEach(async () => {
  await Promise.all(open.splice(0).map((connection) => connection.close()));
});

const connect = (failures: ReadonlyArray<ConnectFailure>, initialDelayMs: number) => {
  const script = scripted(failures);

  const connection = openHostConnection({
    hostId: "host-a",
    name: "Pi 4",
    transport: script.transport,
    policy: { initialDelayMs, jitter: 0 },
  });

  open.push(connection);

  return { connection, opened: script.opened };
};

/** What subscribers last heard; useHostStatus re-renders only when the status changes. */
const heard = (connection: HostConnection) => {
  const seen = { status: connection.status() };

  connection.subscribe(() => {
    seen.status = connection.status();
  });

  return seen;
};

test("Retry now from Needs Attention reads Reconnecting at once, and subscribers hear it", async () => {
  const { connection, opened } = connect([refused], 60_000);
  const seen = heard(connection);

  await eventually("Needs Attention", () => connection.status().state === "needs-attention");
  connection.retryNow();

  expect(connection.status().state).toBe("reconnecting");
  expect(seen.status.state).toBe("reconnecting");
  await eventually("the second attempt", () => opened() === 2);
  expect(seen.status).toMatchObject({
    state: "reconnecting",
    nextAttemptAt: null,
  });
});

test("Retry now during a backoff drops the countdown before the attempt starts", async () => {
  const { connection, opened } = connect([unreachable], 60_000);
  const seen = heard(connection);

  await eventually("the backoff", () => connection.status().nextAttemptAt !== null);
  connection.retryNow();

  expect(seen.status.nextAttemptAt).toBeNull();
  await eventually("the second attempt", () => opened() === 2);
  expect(connection.status().nextAttemptAt).toBeNull();
});

test("once a backoff runs out, the attempt in flight shows no countdown", async () => {
  const { connection, opened } = connect([unreachable], 5);
  const seen = heard(connection);

  await eventually("the second attempt", () => opened() === 2);

  expect(connection.status()).toMatchObject({ state: "reconnecting", nextAttemptAt: null });
  expect(seen.status.nextAttemptAt).toBeNull();
});

test("after close, nothing is heard and Retry now starts no attempt", async () => {
  const { connection, opened } = connect([refused], 60_000);
  let calls = 0;

  connection.subscribe(() => {
    calls += 1;
  });
  await eventually("Needs Attention", () => connection.status().state === "needs-attention");
  // The same Host left open: once its Retry now has tried, the closed one's would have too.
  const control = connect([refused], 60_000);

  await eventually(
    "the open one's Needs Attention",
    () => control.connection.status().state === "needs-attention"
  );
  await connection.close();
  const before = calls;

  connection.retryNow();
  control.connection.retryNow();
  await eventually("the open one's second attempt", () => control.opened() === 2);

  expect(calls).toBe(before);
  expect(opened()).toBe(1);
  expect(connection.live()).toBeNull();
});
