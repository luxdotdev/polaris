/**
 * Link sockets against the real relay binary (ADR 0105): with a gateway key, every link's
 * socket proves it, so the relay counts them under the key and not the shared address.
 */
import { afterEach, expect, test } from "bun:test";
import { gatewayKeyText } from "@polaris/protocol/relay";
import { addressOf, generateRelayIdentity } from "@polaris/protocol/relay/party";
import { relayBinary } from "@polaris/relay/testing/binary";
import { type ProcessRelay, startProcessRelay } from "@polaris/relay/testing/process";
import { Option } from "effect";
import { newGatewayKey, parseGatewayKey } from "./gatewayKey.ts";
import { type DialOptions, LinkSocket, RelayDialError } from "./socket.ts";

const binary = relayBinary();

const gatewayKey = Option.getOrThrow(parseGatewayKey(newGatewayKey().secret));

let relay: ProcessRelay;

afterEach(() => relay.stop());

/** A relay allowing one socket an address, and ten to the gateway's key. */
const startRelay = () =>
  startProcessRelay(binary, {
    port: 0,
    hostname: "127.0.0.1",
    trustProxy: false,
    maxConnections: 10_000,
    maxConnectionsPerIp: 1,
    connectsPerSecondPerIp: 1_000,
    connectBurstPerIp: 1_000,
    gatewayKeys: [gatewayKeyText(gatewayKey.publicKey)],
    maxConnectionsPerGateway: 10,
    maxPeers: 16,
    messagesPerSecond: 500,
    bytesPerSecond: 8 * 1024 * 1024,
    authTimeoutMs: 5_000,
    idleTimeoutSeconds: 60,
    backpressureLimitBytes: 16 * 1024 * 1024,
    push: null,
    wakesPerMinute: 60,
    wakeBurst: 20,
    maxWakesInFlight: 256,
    maxLiveActivities: 10_000,
    liveHostGoneMs: 120_000,
  });

const ignore = { record: () => {}, unreachable: () => {}, ended: () => {} };

/** Dials `count` links, each under its own relay identity; a refused one is not retried. */
const dialLinks = async (count: number, options: Partial<DialOptions>) => {
  const host = await addressOf(generateRelayIdentity());
  const sockets: Array<LinkSocket> = [];
  const refused: Array<string> = [];

  for (let i = 0; i < count; i++) {
    const dialled = LinkSocket.dial(
      {
        url: `ws://127.0.0.1:${relay.port}/v1`,
        identity: generateRelayIdentity(),
        host,
        deadline: Date.now() + 15_000,
        backoff: () => 60_000,
        ...options,
      },
      ignore
    );

    await dialled.then(
      (socket) => sockets.push(socket),
      (error: Error) => refused.push(error instanceof RelayDialError ? error.reason : error.message)
    );
  }

  return { sockets, refused };
};

test("every link socket proves the gateway key, so one address holds more than its cap", async () => {
  relay = startRelay();
  const { sockets, refused } = await dialLinks(5, { gatewayKey });

  expect({ ready: sockets.length, refused }).toEqual({ ready: 5, refused: [] });

  for (const socket of sockets) socket.close();
  await relay.stop();
  const counted = relay.events.filter((e) => e.event === "relay.connection" && e.gateway);
  expect(counted).toHaveLength(5);
});

test("without the gateway key a link socket is an ordinary client held to the address cap", async () => {
  relay = startRelay();
  const { sockets, refused } = await dialLinks(2, {});

  expect({ ready: sockets.length, refused }).toEqual({ ready: 1, refused: ["refused"] });
  expect(relay.events).toContainEqual({ event: "relay.refused", reason: "too-many-connections" });
});
