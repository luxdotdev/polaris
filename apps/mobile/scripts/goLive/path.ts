/**
 * The phone's network path to the relay: a TCP proxy that adds a round trip, can go silent without
 * closing, and can go down. It runs on real time, whatever the phone's clock does.
 */
import { connect, createServer, type Socket } from "node:net";
import { Predicate } from "effect";
import { world } from "./clock.ts";

/** Round trips before a wss connection carries its first byte: TCP, then TLS 1.3. */
const DIAL_ROUND_TRIPS = 2;

/** Real time without a byte or a timer after which nothing more comes, with no working connection. */
const UNREACHABLE_MS = 20;

export interface NetworkPath {
  /** The relay URL through this path. */
  readonly url: string;
  /** Every open connection goes silent both ways and stays open; new ones work. */
  readonly blackHole: () => void;
  /** Closes every connection and refuses new ones, until `up`. */
  readonly down: () => void;
  readonly up: () => void;
  /**
   * Nothing is in flight or expected, so only the phone's own timers can change anything. While a
   * connection works, the Host gets `answerMs` of real time to answer, whatever came last: the
   * relay answers a probe itself, long before a Host answers its ping.
   */
  readonly quiet: (lastTimer: number, answerMs: number) => boolean;
  readonly stop: () => void;
}

interface Pipe {
  readonly phone: Socket;
  readonly relay: Socket;
  silent: boolean;
}

export const openPath = async (relayUrl: string, roundTrip: number): Promise<NetworkPath> => {
  const target = new URL(relayUrl);
  const pipes = new Set<Pipe>();
  let refusing = false;
  let inFlight = 0;
  let lastByte = 0;

  /** One direction: hands on each step half a round trip later, in order, none before `opensAt`. */
  const lane = (pipe: Pipe, delay: number, opensAt: number) => {
    const steps: Array<() => void> = [];
    let last = 0;

    return (deliver: () => void) => {
      const now = world.now();
      const at = Math.max(last, Math.max(now, opensAt) + delay);

      last = at;
      inFlight += 1;
      steps.push(deliver);

      const arrive = () => {
        // Timers round to a millisecond and can swap: whichever fires hands on the oldest step.
        const oldest = steps.shift();

        inFlight -= 1;
        lastByte = world.now();

        if (!pipe.silent) oldest?.();
      };

      if (at <= now) arrive();
      else world.after(arrive, at - now);
    };
  };

  const server = createServer((phone) => {
    lastByte = world.now();
    phone.on("error", () => undefined);

    if (refusing) {
      phone.destroy();

      return;
    }

    const relay = connect({ host: target.hostname, port: Number(target.port) });
    const pipe: Pipe = { phone, relay, silent: false };
    const opensAt = world.now() + DIAL_ROUND_TRIPS * roundTrip;
    const up = lane(pipe, roundTrip / 2, opensAt);
    const downward = lane(pipe, roundTrip / 2, opensAt);

    pipes.add(pipe);
    phone.setNoDelay(true);
    relay.setNoDelay(true);
    relay.on("error", () => undefined);
    phone.on("data", (bytes) => up(() => relay.write(bytes)));
    relay.on("data", (bytes) => downward(() => phone.write(bytes)));
    phone.on("close", () => {
      pipes.delete(pipe);
      up(() => relay.destroy());

      // A phone that gave up on a silent path can't tell the relay: that side just goes.
      if (pipe.silent) relay.destroy();
    });
    relay.on("close", () => downward(() => phone.destroy()));
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const bound = server.address();

  if (bound === null || Predicate.isString(bound)) throw new Error("the path has no port");

  const reachable = () => [...pipes].some((pipe) => !pipe.silent);

  return {
    url: `ws://127.0.0.1:${bound.port}${target.pathname}`,
    blackHole: () => {
      for (const pipe of pipes) pipe.silent = true;
    },
    down: () => {
      refusing = true;
      // The phone has yet to hear its connections close.
      lastByte = world.now();

      for (const { phone, relay } of pipes) {
        phone.destroy();
        relay.destroy();
      }
    },
    up: () => {
      refusing = false;
    },
    quiet: (lastTimer, answerMs) =>
      inFlight === 0 &&
      world.now() - Math.max(lastByte, lastTimer) >= (reachable() ? answerMs : UNREACHABLE_MS),
    stop: () => {
      for (const { phone, relay } of pipes) {
        phone.destroy();
        relay.destroy();
      }

      server.close();
    },
  };
};
