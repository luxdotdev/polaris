/** The ways of opening the app, each timed from the moment the user does. */
import type { ConnectionState } from "@polaris/protocol";
import { followHost } from "../../src/home/feed/follow.ts";
import { type PhoneClock, world } from "./clock.ts";
import type { LinkedPhone } from "./hosts.ts";
import type { NetworkPath } from "./path.ts";
import { comeToFront, openPhone, type Phone, watchHost } from "./phone.ts";
import { type Marks, type StageRecorder } from "./stages.ts";

export interface Bench {
  readonly linked: LinkedPhone;
  readonly path: NetworkPath;
  readonly clock: PhoneClock;
  readonly recorder: StageRecorder;
}

/** One opening of the app: until every Host was live, and what the user saw meanwhile. */
export interface Sample {
  readonly connectedMs: number;
  readonly snapshotMs: number;
  readonly shown: ReadonlyArray<ConnectionState>;
  /** Why connections and attempts ended meanwhile. */
  readonly losses: ReadonlyArray<string>;
  /** The connect's moments; only a cold start to one Host has them. */
  readonly marks: Marks | null;
}

export interface Scenario {
  readonly name: string;
  readonly run: (bench: Bench, samples: number) => Promise<ReadonlyArray<Sample>>;
}

const SECOND = 1_000;

const MINUTE = 60 * SECOND;

/** Past one ping (15 s) and its answer, as any connection older than that is. */
const SETTLED_MS = 16 * SECOND;

const WARM_UP = 3;

/** Longer than every wait the connection code has: past it, a scenario is stuck. */
const STUCK_MS = 30 * MINUTE;

/** Real time a Host gets for an answer the measurement waits for, however busy this machine is. */
const OWED_MS = 2_000;

/** Between samples the phone speaks last with acknowledgements, which nobody answers. */
const ACKNOWLEDGED_MS = 120;

/** Lets time pass until `done`, skipping waits that only the phone's own timers can end. */
const until = async (
  { clock, path, recorder }: Bench,
  done: () => boolean,
  answerMs: number,
  deadline?: number
) => {
  const stuckAt = clock.now() + STUCK_MS;

  while (!done()) {
    if (clock.now() > stuckAt) throw new Error("the Hosts never came back");
    const next = Math.min(clock.nextDue() ?? Infinity, deadline ?? Infinity);
    const wait = next - clock.now();

    const settled = !recorder.dialling() && path.quiet(clock.lastFired(), answerMs);

    if (settled && wait > 1 && Number.isFinite(wait)) clock.suspend(wait);
    else await world.sleep(1);
  }
};

const pass = (bench: Bench, ms: number) => {
  const at = bench.clock.now() + ms;

  return until(bench, () => bench.clock.now() >= at, ACKNOWLEDGED_MS, at);
};

/** Opens the app with `open` and waits until every Host is Connected with its Snapshot. */
const measure = async (
  bench: Bench,
  phone: Phone,
  started: number,
  open: () => void
): Promise<Sample> => {
  const watches = phone.connections.map((connection) => watchHost(connection, bench.clock.now));

  try {
    open();
    await until(
      bench,
      () =>
        watches.every((watch) => watch.snapshotAt() !== null) &&
        phone.connections.every((connection) => connection.status().state === "connected"),
      OWED_MS
    ).catch((error: Error) => {
      const losses = watches.flatMap((watch) => [...watch.losses()]);

      throw new Error(`${error.message}; they were lost to: ${losses.join(" | ")}`);
    });

    return {
      connectedMs: Math.max(0, ...watches.map((watch) => watch.connectedAt() - started)),
      snapshotMs: Math.max(...watches.map((watch) => (watch.snapshotAt() ?? 0) - started)),
      shown: [...new Set(watches.flatMap((watch) => [...watch.shown()]))],
      losses: [...new Set(watches.flatMap((watch) => [...watch.losses()]))],
      marks: null,
    };
  } finally {
    for (const watch of watches) watch.stop();
  }
};

const throughPath = ({ linked, path }: Bench) =>
  linked.hosts.map((host) => ({ ...host, relayUrl: path.url }));

const coldStart: Scenario = {
  name: "Cold start, keys loaded",
  run: async (bench, samples) => {
    const taken: Array<Sample> = [];
    const linked = throughPath(bench);

    // Bun compiles the handshake as it first runs; those connects don't count.
    for (let n = 0; n < WARM_UP; n += 1) {
      const phone = openPhone(bench.linked.keys, linked);

      await measure(bench, phone, bench.clock.now(), () => undefined);
      await phone.close();
    }

    for (let n = 0; n < samples; n += 1) {
      const marks = bench.recorder.begin();
      const started = bench.clock.now();
      const phone = openPhone(bench.linked.keys, linked);
      const sample = await measure(bench, phone, started, () => undefined);

      bench.recorder.end();
      taken.push({
        ...sample,
        marks:
          linked.length === 1
            ? {
                ...marks,
                connected: started + sample.connectedMs,
                snapshot: started + sample.snapshotMs,
              }
            : null,
      });
      await phone.close();
    }

    return taken;
  },
};

/** A connected app that goes away with `leave`, sleeps `awayMs`, and comes back after `wake`. */
const resume = (
  name: string,
  awayMs: number,
  leave: (bench: Bench, sample: number, samples: number) => Promise<void>,
  wake: (bench: Bench) => void = () => undefined
): Scenario => ({
  name,
  run: async (bench, samples) => {
    const taken: Array<Sample> = [];
    const phone = openPhone(bench.linked.keys, throughPath(bench));
    let seen = 0;

    // Home's own feeds, open for as long as the app is.
    const home = phone.connections.map((connection) => {
      let first = true;

      return followHost(connection, () => {
        if (first) seen += 1;
        first = false;
      });
    });

    try {
      await until(bench, () => seen === phone.connections.length, OWED_MS);

      for (let n = 0; n < samples; n += 1) {
        await pass(bench, SETTLED_MS);
        await leave(bench, n, samples);
        wake(bench);
        bench.clock.suspend(awayMs);
        taken.push(
          await measure(bench, phone, bench.clock.now(), () => comeToFront(phone.connections))
        );
      }
    } finally {
      for (const unfollow of home) unfollow();
      await phone.close();
    }

    return taken;
  },
});

const stayHealthy = async () => undefined;

const dieSilently = async ({ path }: Bench) => path.blackHole();

/** The app keeps trying for 2 to 10 s before iOS suspends it, so samples cover every retry phase. */
const failAWhile = async (bench: Bench, sample: number, samples: number) => {
  bench.path.down();
  await pass(bench, 2 * SECOND + (8 * SECOND * sample) / samples);
};

const comeBackOnline = ({ path }: Bench) => path.up();

export const COLD_START = coldStart.name;

export const SCENARIOS: ReadonlyArray<Scenario> = [
  coldStart,
  resume("Resume, healthy socket, away 30 s", 30 * SECOND, stayHealthy),
  resume("Resume, healthy socket, away 5 min", 5 * MINUTE, stayHealthy),
  resume("Resume, silently dead socket, away 30 s", 30 * SECOND, dieSilently),
  resume("Resume, silently dead socket, away 5 min", 5 * MINUTE, dieSilently),
  resume("Resume, attempts failing, away 30 s", 30 * SECOND, failAWhile, comeBackOnline),
  resume("Resume, attempts failing, away 5 min", 5 * MINUTE, failAWhile, comeBackOnline),
  resume("Resume, attempts failing, away 20 min", 20 * MINUTE, failAWhile, comeBackOnline),
];
