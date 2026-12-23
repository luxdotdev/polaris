/**
 * Remote Agents end to end (ENG-1183): the real Account Server (fake GitHub), this gateway, the
 * real relay binary and a real Daemon process with the scripted Harness. The Desktop App's steps
 * turn the route on; an MCP SDK client signs in from the 401, delegates, follows and replies;
 * turning the route off cuts the agent at once.
 */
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
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { connectRpc, type DaemonClient, socketTransport } from "@polaris/client";
import {
  Command,
  CommandId,
  PersonId,
  RelayParty,
  type RemoteAgentRouteStatus,
} from "@polaris/protocol";
import { relayBinary } from "@polaris/relay/testing/binary";
import { type ProcessRelay, startProcessRelay } from "@polaris/relay/testing/process";
import { launchDaemon, TEST_USER_KEY, type TestDaemon } from "@polaris/sdk/testing";
import { Effect, Exit, Redacted, Schema, Scope } from "effect";
import { reserveGateway, type StartedGateway } from "./testing/gateway.ts";
import { stillWaiting } from "../../../tooling/test/stillWaiting.ts";

const { afterAll, beforeAll, test } = postgresSuite();

// Built as the file loads, so the hook's timeout never pays for a cold build.
const binary = postgresUnavailable() === null ? relayBinary() : "";

const TEST_DAEMON_MAIN = new URL("../../daemon/src/main.testing.ts", import.meta.url).pathname;

const ada = {
  id: 702,
  login: "ada",
  name: "Ada",
  emails: [{ email: "ada@example.com", primary: true, verified: true }],
};

const RELAY = {
  port: 0,
  hostname: "127.0.0.1",
  trustProxy: false,
  maxConnections: 10_000,
  maxConnectionsPerIp: 1_000,
  connectsPerSecondPerIp: 50,
  connectBurstPerIp: 200,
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
};

const Me = Schema.Struct({ personId: Schema.String, login: Schema.String });

const Registration = Schema.Struct({ jwt: Schema.String });

const reserved = reserveGateway();

const desktopScope = Effect.runSync(Scope.make());

let accounts: Accounts;

let relay: ProcessRelay;

let gw: StartedGateway;

let daemon: TestDaemon;

/** The Desktop App's user-access connection to the Daemon. */
let desktop: DaemonClient;

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);

beforeAll(async () => {
  accounts = await startAccounts({
    mcpResources: [reserved.resource],
    fetchClientMetadata: fakeInternet().fetchClientMetadata,
  });
  relay = startProcessRelay(binary, RELAY);
  gw = await reserved.start({
    issuer: accounts.origin,
    relayUrls: [`ws://127.0.0.1:${relay.port}/v1`],
  });
  daemon = await launchDaemon({ main: TEST_DAEMON_MAIN });

  desktop = await run(
    Scope.provide(
      Effect.gen(function* () {
        const connection = yield* connectRpc(yield* socketTransport(daemon.socketPath));

        yield* connection.client.hello({
          clientName: "end-to-end",
          clientVersion: "0.0.0",
          deviceLabel: "Desktop",
          capabilities: [],
          userKey: Redacted.make(TEST_USER_KEY),
        });

        return connection.client;
      }),
      desktopScope
    )
  );
}, 180_000);

afterAll(async () => {
  await run(Scope.close(desktopScope, Exit.void));
  await daemon?.stop();
  await gw?.stop();
  await reserved.stop();
  await relay?.stop();
  await accounts?.stop();
});

const until = async <A>(read: () => Promise<A>, done: (a: A) => boolean, what: string) => {
  const arrived = stillWaiting(() => what);

  for (;;) {
    const value = await read();

    if (done(value)) {
      arrived();

      return value;
    }

    await Bun.sleep(50);
  }
};

/** Steps 1 to 5 of "Turning the route on" in the README, as the Desktop App takes them. */
const turnOn = async (session: string) => {
  await run(desktop["relayRoute.setUrl"]({ url: `ws://127.0.0.1:${relay.port}/v1` }));
  const { host } = await run(desktop["remoteAgents.status"]());
  const me = await readJson(await accounts.call("GET", "/v1/me", { token: session }), Me);

  const registration = await accounts.call("POST", "/v1/remote-agents/registration", {
    token: session,
    body: { resource: reserved.resource },
  });

  const { jwt } = await readJson(registration, Registration);

  const put = await gw.hostsCall("PUT", `/v1/hosts/${host.hostId}`, jwt, {
    name: "studio",
    relayAddress: host.relayAddress,
    noiseKey: host.noiseKey,
    relayUrl: host.relayUrl,
  });

  expect(put.status).toBe(200);

  const answered = await readJson(
    put,
    Schema.Struct({
      name: Schema.String,
      link: RelayParty,
      resource: Schema.String,
      issuer: Schema.String,
    })
  );

  // The Desktop App refuses a gateway that names another issuer or resource.
  expect([answered.issuer, answered.resource]).toEqual([accounts.origin, reserved.resource]);

  await run(
    desktop["remoteAgents.enable"]({
      gatewayUrl: reserved.origin,
      resource: answered.resource,
      account: {
        issuer: answered.issuer,
        personId: PersonId.make(me.personId),
        login: me.login,
        name: "Ada",
      },
      grant: ["read", "start", "turn"],
      link: answered.link,
      hostName: answered.name,
      permissionMode: null,
    })
  );

  await until(
    () => run(desktop["remoteAgents.status"]()),
    (status: RemoteAgentRouteStatus) => status.connected,
    "the route connecting"
  );
};

const text = (result: Awaited<ReturnType<Client["callTool"]>>) =>
  // SAFETY: the gateway answers every tool with text content only.
  (result.content as Array<{ text: string }>).map((part) => part.text).join("\n");

/** A git repository registered as the Workspace `polaris`, as the Desktop App adds one. */
const registerWorkspace = async () => {
  const repo = mkdtempSync(join("/tmp", "pl-e2e-repo-"));
  const git = (...args: Array<string>) => Bun.spawnSync(["git", ...args], { cwd: repo });

  git("init", "-q");
  git("config", "user.email", "e2e@example.com");
  git("config", "user.name", "End to end");
  writeFileSync(join(repo, "README.md"), "hello\n");
  git("add", "-A");
  git("commit", "-qm", "init");

  await run(
    desktop.dispatch({
      commandId: CommandId.make(crypto.randomUUID()),
      command: Command.cases.RegisterWorkspace.make({ path: repo, name: "polaris" }),
    })
  );

  return repo;
};

const Delegated = Schema.Struct({
  host: Schema.String,
  session: Schema.Struct({ name: Schema.String, yours: Schema.Boolean }),
});

test("an MCP client signs in, delegates to a real Daemon, follows and sends more work; off cuts it", async () => {
  const { token: browserSession } = await accounts.signIn(ada);
  const repo = await registerWorkspace();
  await turnOn(browserSession);

  // The agent meets the gateway's 401 and signs in at the Account Server as Ada.
  const sdk = memoryProvider();

  const first = new StreamableHTTPClientTransport(new URL(reserved.resource), {
    authProvider: sdk.provider,
  });

  const refused = await new Client({ name: "sdk", version: "0.0.0" }).connect(first).then(
    () => "connected",
    (error: Error) => error.constructor.name
  );

  expect(refused).toBe("UnauthorizedError");
  accounts.github.signInAs(ada);

  const back = await personBrowser(accounts.origin, accounts.github.url).authorize(
    sdk.state.authorizationUrl ?? ""
  );

  await first.finishAuth(new URL(back.url).searchParams.get("code") ?? "");

  const agent = new Client({ name: "sdk", version: "0.0.0" });
  await agent.connect(
    new StreamableHTTPClientTransport(new URL(reserved.resource), { authProvider: sdk.provider })
  );

  try {
    const listed = await agent.callTool({ name: "hosts", arguments: {} });

    expect(listed.isError).toBeFalsy();
    expect(listed.structuredContent).toMatchObject({
      hosts: [{ name: "studio", online: true, summary: { workspaces: [{ name: "polaris" }] } }],
    });

    const delegated = await agent.callTool({
      name: "delegate",
      arguments: { workspace: "polaris", prompt: "Fix the redirect", worktree: false },
    });

    expect(delegated.isError, text(delegated)).toBeFalsy();
    const { session } = Schema.decodeUnknownSync(Delegated)(delegated.structuredContent);
    expect(session.yours).toBe(true);

    const followed = await agent.callTool({
      name: "session",
      arguments: { session: session.name, wait: 30 },
    });

    expect(followed.isError, text(followed)).toBeFalsy();
    expect(text(followed)).toContain(`${session.name} on studio is Idle`);
    expect(text(followed)).toContain("Fix the redirect");

    const sent = await agent.callTool({
      name: "delegate",
      arguments: { session: session.name, prompt: "Also add a test" },
    });

    expect(sent.isError, text(sent)).toBeFalsy();

    const replied = await agent.callTool({
      name: "session",
      arguments: { session: session.name, wait: 30 },
    });

    expect(text(replied)).toContain("Also add a test");
    expect(text(replied)).toContain("is Idle");

    const relisted = await agent.callTool({ name: "hosts", arguments: {} });

    expect(relisted.structuredContent).toMatchObject({
      hosts: [{ summary: { sessions: [{ name: session.name, yours: true, state: "idle" }] } }],
    });

    // The Host records the agent by the name its client metadata gave.
    const on = await run(desktop["remoteAgents.status"]());
    expect(on.agents.map((a) => [a.agent.name, a.sessions])).toEqual([["Example agent", 1]]);

    // Off, Host first: every call after it fails, and nothing reaches the session.
    await run(desktop["remoteAgents.disable"]());

    const cut = await agent.callTool({
      name: "delegate",
      arguments: { session: session.name, prompt: "One more thing" },
    });

    expect(cut.isError).toBe(true);
    expect(text(cut)).toContain("E-HOST-OFFLINE");
  } finally {
    await agent.close();
    rmSync(repo, { recursive: true, force: true });
  }
}, 120_000);
