/** Coming back to the front, a Host is live again soon, whatever it was doing before (ENG-1821). */
import { afterEach, expect, setDefaultTimeout, setSystemTime, spyOn, test } from "bun:test";
import { ConnectFailure } from "@polaris/client/failures";
import { Effect } from "effect";
import { AppState } from "react-native";
import { mount } from "../hookHarness.testing.ts";
import { eventually, WAITING_TEST_MS } from "../waiting.testing.ts";
import { CheckAlive } from "./CheckAlive.tsx";
import { fakeDaemon } from "./fakeDaemon.testing.ts";
import {
  type HostConnection,
  type HostConnectionOptions,
  openHostConnection,
  STALE_ATTEMPT_MS,
} from "./hostConnection.ts";
import * as hosts from "./hosts.tsx";

setDefaultTimeout(WAITING_TEST_MS);

const HOUR_MS = 3_600_000;

const unreachable = new ConnectFailure({ kind: "transient", reason: "unreachable", detail: "no" });

const refused = new ConnectFailure({
  kind: "needs-attention",
  reason: "auth-failed",
  detail: "no",
});

const missing = new ConnectFailure({
  kind: "needs-attention",
  reason: "daemon-not-running",
  detail: "no",
});

const open: HostConnection[] = [];

afterEach(async () => {
  setSystemTime();
  await Promise.all(open.splice(0).map((connection) => connection.close()));
});

type Answer = "live" | "hangs" | ConnectFailure;

/** A Host whose attempts answer in order; waits outlast the test, so only the front ends them. */
const connect = (
  answers: ReadonlyArray<Answer>,
  options: Partial<Pick<HostConnectionOptions, "isAway" | "aliveTimeoutMs">> = {}
) => {
  const seen = { attempts: 0, fronts: 0 };
  const daemons: Array<ReturnType<typeof fakeDaemon>> = [];

  const connection = openHostConnection({
    hostId: "host-a",
    name: "Pi 4",
    policy: { initialDelayMs: 600_000, jitter: 0 },
    transport: {
      route: "relay",
      cameToFront: () => {
        seen.fronts += 1;
      },
      open: Effect.suspend(() => {
        const answer = answers[seen.attempts] ?? "hangs";

        seen.attempts += 1;

        if (answer === "hangs") return Effect.never;

        if (answer !== "live") return Effect.fail(answer);
        const daemon = fakeDaemon();

        daemons.push(daemon);

        return daemon.open;
      }),
    },
    ...options,
  });

  open.push(connection);

  return { connection, seen, daemons };
};

const suspend = (ms: number) => setSystemTime(Date.now() + ms);

test("a Host in a backoff is tried at once, and one failure after an hour away isn't Offline", async () => {
  const { connection, seen } = connect([unreachable, unreachable]);

  await eventually("the backoff", () => connection.status().nextAttemptAt !== null);
  suspend(HOUR_MS);
  connection.checkAlive();
  await eventually("the second failure", () => connection.status().nextAttemptAt !== null);

  expect(seen.attempts).toBe(2);
  expect(connection.status()).toMatchObject({ state: "reconnecting", attempt: 1 });
});

test("an Offline Host is tried at once, and reads Reconnecting meanwhile", async () => {
  const { connection, seen } = connect([unreachable, unreachable, "live"]);

  await eventually("the backoff", () => connection.status().nextAttemptAt !== null);
  suspend(HOUR_MS);
  connection.retryNow();
  await eventually("Offline", () => connection.status().state === "offline");
  connection.checkAlive();

  expect(connection.status()).toMatchObject({ state: "reconnecting", nextAttemptAt: null });
  await eventually("a live connection", () => connection.live() !== null);
  expect(seen.attempts).toBe(3);
});

test("a failure that lands before the app is at the front again doesn't flash Offline", async () => {
  const { connection } = connect([unreachable, unreachable], { isAway: () => true });

  await eventually("the backoff", () => connection.status().nextAttemptAt !== null);
  suspend(HOUR_MS);
  connection.retryNow();
  await eventually("the second failure", () => connection.status().nextAttemptAt !== null);

  expect(connection.status().state).toBe("reconnecting");
});

test("a Host without its Daemon is re-checked; one that refused this iPhone waits for the user", async () => {
  const recheck = connect([missing]);
  const manual = connect([refused]);

  const waiting = ({ connection }: typeof recheck) =>
    connection.status().state === "needs-attention";

  await eventually("both to need attention", () => waiting(recheck) && waiting(manual));
  manual.connection.checkAlive();
  recheck.connection.checkAlive();
  await eventually("the re-check", () => recheck.seen.attempts === 2);

  expect(manual.connection.status().state).toBe("needs-attention");
  expect(manual.connection.status().frontAt).toBeNumber();
  expect(manual.seen.attempts).toBe(1);
});

test("an attempt hung since before the suspension starts over", async () => {
  const { connection, seen } = connect(["hangs", "live"]);

  await eventually("the first attempt", () => seen.attempts === 1);
  suspend(STALE_ATTEMPT_MS);
  connection.checkAlive();
  await eventually("a live connection", () => connection.live() !== null);

  // The attempt given up is no failure: nothing waited, nothing was counted.
  expect(seen.attempts).toBe(2);
  expect(connection.status()).toMatchObject({ state: "connected", attempt: 0, failure: null });
});

test("a live connection that answers is kept, and its route is told each time", async () => {
  const { connection, seen } = connect(["live"], { aliveTimeoutMs: 60_000 });

  await eventually("a live connection", () => connection.live() !== null);
  const before = connection.live();
  expect(connection.status().frontAt).toBeNull();

  for (let flip = 0; flip < 5; flip += 1) connection.checkAlive();

  expect(seen).toEqual({ attempts: 1, fronts: 5 });
  expect(connection.status().frontAt).toBeNumber();
  expect(connection.live()).toBe(before);
});

test("a live connection whose Host went silent on a good route is dropped and tried again", async () => {
  const { connection, seen, daemons } = connect(["live", "live"], { aliveTimeoutMs: 20 });

  await eventually("the first round trip", () => connection.status().latencyMs !== null);
  daemons[0]?.die();
  connection.checkAlive();
  await eventually("the next connection", () => (connection.live()?.epoch ?? 0) > 1);

  expect(seen.attempts).toBe(2);
});

test("a suspension with the pong still on its way isn't the Host's silence", async () => {
  const { connection, seen, daemons } = connect(["live"], { aliveTimeoutMs: 200 });

  await eventually("the first round trip", () => connection.status().latencyMs !== null);
  const [daemon] = daemons;
  const before = daemon?.pings() ?? 0;

  daemon?.hold();
  connection.checkAlive();
  await eventually("the ping", () => daemon?.pings() === before + 1);
  // The wait for the pong ends as the app wakes, before anything the Host sent is read.
  suspend(30_000);
  await eventually("another ping", () => daemon?.pings() === before + 2 || seen.attempts > 1);
  daemon?.release();

  expect(seen.attempts).toBe(1);
  expect(connection.live()?.epoch).toBe(1);
});

test("only coming from the background asks the Hosts, shared ones too; Control Centre doesn't", () => {
  let hear: (state: "active" | "background" | "inactive") => void = () => undefined;

  const listening = spyOn(AppState, "addEventListener").mockImplementation((_type, listener) => {
    // SAFETY: CheckAlive listens to "change", whose listener takes the app's state.
    hear = listener as typeof hear;

    return { remove: () => undefined };
  });

  const own = connect(["hangs"]);
  const shared = connect(["hangs"]);

  const registry = spyOn(hosts, "useHostRegistry").mockReturnValue({
    hosts: [own.connection],
    shared: [shared.connection],
    addHost: () => undefined,
    removeHost: () => undefined,
  });

  try {
    mount(CheckAlive);

    for (let i = 0; i < 3; i += 1) for (const state of ["inactive", "active"] as const) hear(state);
    expect([own.seen.fronts, shared.seen.fronts]).toEqual([0, 0]);

    for (const state of ["inactive", "background", "inactive", "active", "active"] as const)
      hear(state);
    expect([own.seen.fronts, shared.seen.fronts]).toEqual([1, 1]);
  } finally {
    listening.mockRestore();
    registry.mockRestore();
  }
});
