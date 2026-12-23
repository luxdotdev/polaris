import { expect } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { type Accounts, readJson, startAccounts } from "@polaris/accounts/src/testing/harness.ts";
import { postgresSuite, postgresUnavailable } from "@polaris/accounts/src/testing/postgresTests.ts";
import {
  fakeInternet,
  memoryProvider,
  personBrowser,
} from "@polaris/accounts/src/testing/remoteAgents.ts";
import { relayBinary } from "@polaris/relay/testing/binary";
import { type ProcessRelay, startProcessRelay } from "@polaris/relay/testing/process";
import { Schema } from "effect";
import { type FakeHost, startFakeHost } from "./testing/host.ts";
import { defaultHandlers } from "./testing/hosts.ts";
import { reserveGateway, type StartedGateway } from "./testing/gateway.ts";

const { afterAll, beforeAll, test } = postgresSuite();

// Built as the file loads, so the hook's timeout never pays for a cold build.
const binary = postgresUnavailable() === null ? relayBinary() : "";

const ada = {
  id: 701,
  login: "ada",
  name: "Ada",
  emails: [{ email: "ada@example.com", primary: true, verified: true }],
};

/** The relay's defaults, with a small connect burst so opening several links at once hits 429. */
const RELAY = {
  port: 0,
  hostname: "127.0.0.1",
  trustProxy: false,
  maxConnections: 10_000,
  maxConnectionsPerIp: 1_000,
  connectsPerSecondPerIp: 2,
  connectBurstPerIp: 2,
  maxPeers: 4,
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
};

const HOSTS = 4;

const reserved = reserveGateway();

let accounts: Accounts;

let relay: ProcessRelay;

let gw: StartedGateway;

const hosts: Array<FakeHost> = [];

beforeAll(async () => {
  accounts = await startAccounts({
    mcpResources: [reserved.resource],
    fetchClientMetadata: fakeInternet().fetchClientMetadata,
  });
  relay = startProcessRelay(binary, RELAY);
  const relayUrl = `ws://127.0.0.1:${relay.port}/v1`;
  gw = await reserved.start({
    issuer: accounts.origin,
    relayUrls: [relayUrl],
    // The real wait is random, and one past a call's deadline reads its Host as offline.
    backoff: () => 100,
  });

  for (let i = 0; i < HOSTS; i++) hosts.push(await startFakeHost(relayUrl, defaultHandlers));
}, 120_000);

afterAll(async () => {
  for (const host of hosts) host.stop();
  await gw?.stop();
  await reserved.stop();
  await relay?.stop();
  await accounts?.stop();
});

test("an SDK agent signs in from the gateway's challenge, then reaches hosts over the real relay, retrying its 429s", async () => {
  // The Desktop App registers each Host with a registration token from the Account Server.
  const { token: session } = await accounts.signIn(ada);

  const registration = await accounts.call("POST", "/v1/remote-agents/registration", {
    token: session,
    body: { resource: reserved.resource },
  });

  const { jwt } = await readJson(registration, Schema.Struct({ jwt: Schema.String }));

  for (const [i, host] of hosts.entries()) await gw.register(jwt, host, `host-${i}`);

  // The agent meets the 401, signs in at the Account Server, and asks for a refresh token.
  const sdk = memoryProvider();

  const first = new StreamableHTTPClientTransport(new URL(reserved.resource), {
    authProvider: sdk.provider,
  });

  const refused = await new Client({ name: "sdk", version: "0.0.0" }).connect(first).then(
    () => "connected",
    (error: Error) => error.constructor.name
  );

  expect(refused).toBe("UnauthorizedError");
  expect(new URL(sdk.state.authorizationUrl ?? "").searchParams.get("scope")).toBe(
    "agent offline_access"
  );

  accounts.github.signInAs(ada);

  const back = await personBrowser(accounts.origin, accounts.github.url).authorize(
    sdk.state.authorizationUrl ?? ""
  );

  await first.finishAuth(new URL(back.url).searchParams.get("code") ?? "");
  expect(sdk.state.tokens?.refresh_token).toBeString();

  const tooFast = () =>
    relay.events.filter((e) => e.event === "relay.refused" && e.reason === "connecting-too-fast")
      .length;

  const before = tooFast();
  const client = new Client({ name: "sdk", version: "0.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(reserved.resource), { authProvider: sdk.provider })
  );
  const listed = await client.callTool({ name: "hosts", arguments: {} });

  expect(listed.structuredContent).toMatchObject({
    hosts: hosts.map((_, i) => ({ name: `host-${i}`, online: true })),
  });
  expect(tooFast()).toBeGreaterThan(before);

  const delegated = await client.callTool({
    name: "delegate",
    arguments: { host: "host-2", workspace: "polaris", prompt: "Fix it" },
  });

  await client.close();

  expect(delegated.isError).toBeUndefined();
  const call = hosts[2]?.received.find((r) => r.rpc === "remoteAgent.call");
  expect(call?.token).toBe(sdk.state.tokens?.access_token);
}, 60_000);
