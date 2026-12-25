/**
 * Starts the relay binary as a process: configured through the README's variables, on a free
 * port (`PORT=0`), with its log lines read from stdout.
 */
import { readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WideEvent } from "./events.ts";

/** The relay's settings a test may change (README: Configuration). */
export interface RelayConfig {
  readonly port: number;
  readonly hostname: string;
  readonly trustProxy: boolean;
  readonly maxConnections: number;
  readonly maxConnectionsPerIp: number;
  readonly connectsPerSecondPerIp: number;
  readonly connectBurstPerIp: number;
  /** Gateway public keys, `ed25519:<base64url>` (README: Gateways); absent is none. */
  readonly gatewayKeys?: ReadonlyArray<string>;
  readonly maxConnectionsPerGateway?: number;
  /** The origins parties dial (README: Bound proofs); absent is none, as an older relay. */
  readonly origins?: ReadonlyArray<string>;
  /** Whether a proof that names no relay is taken; absent is the relay's default, `take`. */
  readonly unboundProofs?: "take" | "refuse";
  readonly maxPeers: number;
  readonly messagesPerSecond: number;
  readonly bytesPerSecond: number;
  readonly authTimeoutMs: number;
  readonly idleTimeoutSeconds: number;
  readonly backpressureLimitBytes: number;
  readonly push: { readonly url: string; readonly secret: string } | null;
  readonly wakesPerMinute: number;
  readonly wakeBurst: number;
  readonly maxWakesInFlight: number;
  readonly maxLiveActivities: number;
  /** Routine Live Activity updates a host may cause; absent is the relay's own default. */
  readonly liveUpdatesPerMinute?: number;
  readonly liveUpdateBurst?: number;
  readonly liveHostGoneMs: number;
}

/** The variables that give a relay process `config`. */
const environment = (config: RelayConfig) => ({
  PORT: String(config.port),
  POLARIS_RELAY_HOSTNAME: config.hostname,
  POLARIS_RELAY_TRUST_PROXY: String(config.trustProxy),
  POLARIS_RELAY_MAX_CONNECTIONS: String(config.maxConnections),
  POLARIS_RELAY_MAX_CONNECTIONS_PER_IP: String(config.maxConnectionsPerIp),
  POLARIS_RELAY_CONNECTS_PER_SECOND_PER_IP: String(config.connectsPerSecondPerIp),
  POLARIS_RELAY_CONNECT_BURST_PER_IP: String(config.connectBurstPerIp),
  POLARIS_RELAY_GATEWAY_KEYS: (config.gatewayKeys ?? []).join(","),
  POLARIS_RELAY_MAX_CONNECTIONS_PER_GATEWAY: String(config.maxConnectionsPerGateway ?? 1024),
  POLARIS_RELAY_ORIGINS: (config.origins ?? []).join(","),
  POLARIS_RELAY_UNBOUND_PROOFS: config.unboundProofs ?? "",
  POLARIS_RELAY_MAX_PEERS: String(config.maxPeers),
  POLARIS_RELAY_MESSAGES_PER_SECOND: String(config.messagesPerSecond),
  POLARIS_RELAY_BYTES_PER_SECOND: String(config.bytesPerSecond),
  POLARIS_RELAY_AUTH_TIMEOUT_MS: String(config.authTimeoutMs),
  POLARIS_RELAY_IDLE_TIMEOUT_SECONDS: String(config.idleTimeoutSeconds),
  POLARIS_RELAY_BACKPRESSURE_LIMIT_BYTES: String(config.backpressureLimitBytes),
  POLARIS_RELAY_PUSH_URL: config.push?.url ?? "",
  POLARIS_RELAY_PUSH_SECRET: config.push?.secret ?? "",
  POLARIS_RELAY_WAKES_PER_MINUTE: String(config.wakesPerMinute),
  POLARIS_RELAY_WAKE_BURST: String(config.wakeBurst),
  POLARIS_RELAY_MAX_WAKES_IN_FLIGHT: String(config.maxWakesInFlight),
  POLARIS_RELAY_MAX_LIVE_ACTIVITIES: String(config.maxLiveActivities),
  POLARIS_RELAY_LIVE_UPDATES_PER_MINUTE: String(config.liveUpdatesPerMinute ?? ""),
  POLARIS_RELAY_LIVE_UPDATE_BURST: String(config.liveUpdateBurst ?? ""),
  POLARIS_RELAY_LIVE_HOST_GONE_MS: String(config.liveHostGoneMs),
});

/** Also how a relay that exits at once shows: the wait never yields, so Bun can't set its `exitCode`. */
const START_TIMEOUT_MS = 30_000;

/** The whole lines of a relay's log, as the events the suite asserts on (no `time`). */
const parse = (log: string): Array<WideEvent> =>
  log
    .slice(0, log.lastIndexOf("\n") + 1)
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      // SAFETY: the relay under test writes only wide events to stdout, one JSON object a line.
      const { time: _, ...event } = JSON.parse(line) as WideEvent & { time: string };

      return event;
    });

/** How a relay ended: its exit code, and what it wrote to stderr. */
export interface Stopped {
  readonly exitCode: number;
  readonly stderr: string;
}

export interface ProcessRelay {
  readonly port: number;
  readonly events: ReadonlyArray<WideEvent>;
  readonly stop: () => Promise<Stopped>;
}

/**
 * Starts `binary` and waits, without yielding, for its start line. Its output goes to files, so
 * `events` reads everything the relay has written by the time it is asked.
 */
export const startProcessRelay = (binary: string, config: RelayConfig): ProcessRelay => {
  const log = join(tmpdir(), `polaris-relay-${crypto.randomUUID()}.log`);
  const errors = `${log}.stderr`;

  const child = Bun.spawn([binary], {
    env: { ...process.env, ...environment(config) },
    stdout: Bun.file(log),
    stderr: Bun.file(errors),
  });

  const read = () => parse(readFileSync(log, "utf8"));
  let port: number | undefined;
  const deadline = Date.now() + START_TIMEOUT_MS;

  // oxlint-disable-next-line polaris/no-capped-poll -- this never yields, so no test timeout could end it
  while (port === undefined) {
    port = read().find((event) => event.event === "relay.start")?.port;

    if (port !== undefined) break;

    if (Date.now() > deadline)
      throw new Error(`the relay did not start: ${binary}\n${readFileSync(errors, "utf8")}`);
    Bun.sleepSync(2);
  }

  let final: ReadonlyArray<WideEvent> | null = null;
  let stopped: Stopped | null = null;

  return {
    port,
    get events() {
      return final ?? read();
    },
    stop: async () => {
      if (stopped !== null) return stopped;
      child.kill("SIGTERM");
      const exitCode = await child.exited;

      // A second caller may have finished while this one waited for the exit.
      if (stopped !== null) return stopped;
      final = read();
      stopped = { exitCode, stderr: readFileSync(errors, "utf8") };

      if (stopped.stderr !== "") process.stderr.write(stopped.stderr);

      for (const file of [log, errors]) rmSync(file, { force: true });

      return stopped;
    },
  };
};
