#!/usr/bin/env bun
/**
 * The Remote Agents live rig (docs/research/remote-agents-live-check.md): the real Account
 * Server, this gateway, the relay and a throwaway Daemon on this Mac, behind two cloudflared
 * quick tunnels. Nothing is deployed; `stop` (or Ctrl-C) takes it all down.
 *
 *   bun apps/gateway/src/live/rig.ts start [--fake-github] [--harness scripted|real]
 *   bun apps/gateway/src/live/rig.ts user-session | off | stop
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AccountsConfig } from "@polaris/accounts/src/config.ts";
import * as accountsDb from "@polaris/accounts/src/db/index.ts";
import { accountServer } from "@polaris/accounts/src/server/index.ts";
import { startFakeGitHub } from "@polaris/accounts/src/testing/fakeGitHub.ts";
import { relayBinary } from "@polaris/relay/testing/binary";
import { startProcessRelay } from "@polaris/relay/testing/process";
import { Redacted, Schema } from "effect";
import type { GatewayConfig } from "../config.ts";
import * as gatewayDb from "../db/index.ts";
import { localVault } from "../keys/vault.ts";
import { stdoutLog } from "../log.ts";
import { gatewayServer } from "../server.ts";
import { launchRigDaemon, type RigHarness } from "./daemon.ts";
import { connectDesktop, registerWorkspace, startUserSession, turnOff, turnOn } from "./desktop.ts";
import { freePort, startPostgres, startTunnel } from "./services.ts";
import { signInBrowser, signInFake } from "./signIn.ts";

/** Where `start` records the running rig for the other commands; $TMPDIR is per user on macOS. */
export const STATE_FILE = join(tmpdir(), "polaris-live-rig.json");

export const RigState = Schema.Struct({
  pid: Schema.Number,
  dir: Schema.String,
  accounts: Schema.String,
  gateway: Schema.String,
  socketPath: Schema.String,
  workspaceId: Schema.String,
  /** The fake GitHub's local URL; null when the rig signs in with real GitHub. */
  fakeGitHub: Schema.NullOr(Schema.String),
  /** The bench Harness (scripted), or the Host's installed Harnesses (real). */
  harness: Schema.optionalKey(Schema.Literals(["scripted", "real"])),
});

export type RigState = typeof RigState.Type;

export const readState = (): RigState => {
  if (!existsSync(STATE_FILE))
    throw new Error(`No live rig is running (${STATE_FILE} is missing).`);

  return Schema.decodeUnknownSync(RigState)(JSON.parse(readFileSync(STATE_FILE, "utf8")));
};

/** The SDK check's client: its metadata document lives on the gateway's tunnel. */
export const rigClient = (gateway: string) => ({
  client_id: `${gateway}/rig/client.json`,
  client_name: "Live rig agent",
  client_uri: gateway,
  redirect_uris: [`${gateway}/rig/callback`],
  grant_types: ["authorization_code", "refresh_token"],
  response_types: ["code"],
  token_endpoint_auth_method: "none",
});

const RELAY = {
  port: 0,
  hostname: "127.0.0.1",
  trustProxy: false,
  maxConnections: 1_000,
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
  maxLiveActivities: 1_000,
  liveHostGoneMs: 120_000,
};

const ada = {
  id: 703,
  login: "ada",
  name: "Ada",
  emails: [{ email: "ada@example.com", primary: true, verified: true }],
};

type Handler = (request: Request) => Response | Promise<Response>;

/** A local port whose handler is set later; it answers `/healthz` so its tunnel can be checked first. */
const placeholder = () => {
  let handle: Handler = (request) =>
    new URL(request.url).pathname === "/healthz"
      ? new Response("ok")
      : new Response("starting", { status: 503 });

  const http = Bun.serve({
    port: freePort(),
    hostname: "127.0.0.1",
    idleTimeout: 75,
    fetch: (request) => handle(request),
  });

  return {
    port: http.port ?? 0,
    set: (next: Handler) => {
      handle = next;
    },
    stop: () => http.stop(true),
  };
};

const random32 = () => crypto.getRandomValues(new Uint8Array(32));

const readGitHub = (fake: ReturnType<typeof startFakeGitHub> | undefined) => {
  if (fake !== undefined)
    return {
      clientId: fake.clientId,
      clientSecret: Redacted.make(fake.clientSecret),
      webUrl: fake.url,
      apiUrl: `${fake.url}/api/v3`,
    };

  const clientId = process.env["GITHUB_CLIENT_ID"];
  const secretFile = process.env["GITHUB_CLIENT_SECRET_FILE"];

  const secret =
    process.env["GITHUB_CLIENT_SECRET"] ??
    (secretFile === undefined ? undefined : readFileSync(secretFile, "utf8").trim());

  if (clientId === undefined || secret === undefined)
    throw new Error(
      "Set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET (or GITHUB_CLIENT_SECRET_FILE) for the dev GitHub OAuth app, or pass --fake-github."
    );

  return {
    clientId,
    clientSecret: Redacted.make(secret),
    webUrl: "https://github.com",
    apiUrl: "https://api.github.com",
  };
};

const cleanups: Array<() => void | Promise<void>> = [];

let stopping = false;

const teardown = async (code: number) => {
  if (stopping) return;
  stopping = true;
  console.log("\nStopping the live rig…");

  for (const cleanup of cleanups.toReversed()) {
    try {
      await cleanup();
    } catch (error) {
      console.error(`cleanup failed: ${String(error)}`);
    }
  }

  console.log("Stopped: tunnels, Daemon, gateway, relay, Account Server and Postgres.");
  process.exit(code);
};

const startServices = async (dir: string, fakeGitHub: boolean) => {
  const pg = await startPostgres(dir, ["accounts", "gateway"]);
  cleanups.push(pg.stop);

  const accountsPort = placeholder();
  const gatewayPort = placeholder();
  cleanups.push(accountsPort.stop, gatewayPort.stop);

  const [accountsTunnel, gatewayTunnel] = await Promise.all([
    startTunnel(accountsPort.port, join(dir, "tunnel-accounts.log")),
    startTunnel(gatewayPort.port, join(dir, "tunnel-gateway.log")),
  ]);

  cleanups.push(accountsTunnel.stop, gatewayTunnel.stop);
  const accounts = accountsTunnel.origin;
  const gateway = gatewayTunnel.origin;

  const fake = fakeGitHub ? startFakeGitHub() : undefined;

  if (fake !== undefined) {
    fake.signInAs(ada);
    cleanups.push(fake.stop);
  }

  const accountsConn = accountsDb.openDatabase(pg.url("accounts"));
  cleanups.push(accountsConn.close);
  await accountsDb.migrateDatabase(accountsConn.db);

  const accountsConfig: AccountsConfig = {
    origin: accounts,
    databaseUrl: Redacted.make(pg.url("accounts")),
    secret: Redacted.make(Buffer.from(random32()).toString("base64")),
    github: readGitHub(fake),
    port: accountsPort.port,
    trustedOrigins: [],
    mcpResources: [`${gateway}/mcp`],
  };

  const auth = accountServer(accountsConfig, accountsConn.db);
  cleanups.push(auth.dispose);
  accountsPort.set(auth.fetch);

  const relay = startProcessRelay(relayBinary(), RELAY);
  cleanups.push(async () => {
    await relay.stop();
  });
  const relayUrl = `ws://127.0.0.1:${relay.port}/v1`;

  const gatewayConn = gatewayDb.openDatabase(pg.url("gateway"));
  cleanups.push(gatewayConn.close);
  await gatewayDb.migrateDatabase(gatewayConn.db);

  const gatewayConfig: GatewayConfig = {
    origin: gateway,
    resource: `${gateway}/mcp`,
    issuer: accounts,
    relayUrls: [relayUrl],
    databaseUrl: Redacted.make(pg.url("gateway")),
    kmsKey: Redacted.make(""),
    port: gatewayPort.port,
  };

  const served = gatewayServer({
    config: gatewayConfig,
    db: gatewayConn.db,
    vault: await localVault(random32()),
    log: stdoutLog,
  });

  cleanups.push(served.close);
  const client = rigClient(gateway);

  gatewayPort.set((request) =>
    new URL(request.url).pathname === "/rig/client.json"
      ? Response.json(client, { headers: { "cache-control": "public, max-age=60" } })
      : served.fetch(request)
  );

  return { accounts, gateway, relayUrl, fakeUrl: fake?.url ?? null };
};

const start = async (fakeGitHub: boolean, harness: RigHarness) => {
  if (existsSync(STATE_FILE))
    throw new Error(`A live rig may be running already (${STATE_FILE}); run stop first.`);

  const dir = mkdtempSync("/tmp/pl-live-");
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));

  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => void teardown(0));

  const services = await startServices(dir, fakeGitHub);

  const daemon = await launchRigDaemon(harness);

  cleanups.push(daemon.stop);
  const desktop = await connectDesktop(daemon.socketPath);
  cleanups.push(desktop.close);

  const workspaceId = await registerWorkspace(desktop.client, dir);

  printUrls(services.accounts, services.gateway, services.fakeUrl !== null);

  const session =
    services.fakeUrl === null
      ? await signInBrowser(services.accounts)
      : await signInFake(services.accounts, services.fakeUrl);

  const login = await turnOn(desktop.client, { ...services, session });

  const state: RigState = {
    pid: process.pid,
    dir,
    accounts: services.accounts,
    gateway: services.gateway,
    socketPath: daemon.socketPath,
    workspaceId,
    fakeGitHub: services.fakeUrl,
    harness,
  };

  writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), { mode: 0o600, flag: "wx" });
  cleanups.push(() => rmSync(STATE_FILE, { force: true }));

  console.log(
    `\nReady. Remote Agents are on for the Host "studio" (Workspace polaris), pinned to ${login}.`
  );
  console.log(`Connector URL: ${services.gateway}/mcp`);

  if (harness === "real")
    console.log("Harness: real. Sessions run your installed Harnesses and spend your model usage.");
  console.log("Stop with Ctrl-C or: bun apps/gateway/src/live/rig.ts stop\n");
};

const printUrls = (accounts: string, gateway: string, fake: boolean) => {
  console.log(`\nAccount Server (issuer): ${accounts}`);
  console.log(`Gateway:                 ${gateway}`);
  console.log(`Connector URL:           ${gateway}/mcp`);

  if (!fake)
    console.log(
      `Set the dev GitHub OAuth app's callback URL to:\n  ${accounts}/api/auth/callback/github`
    );
};

const withDesktop = async (
  action: (state: RigState, desktop: Awaited<ReturnType<typeof connectDesktop>>) => Promise<void>
) => {
  const state = readState();
  const desktop = await connectDesktop(state.socketPath);

  try {
    await action(state, desktop);
  } finally {
    await desktop.close();
  }
};

const stop = async () => {
  const { pid } = readState();
  process.kill(pid, "SIGTERM");
  const deadline = Date.now() + 60_000;

  while (existsSync(STATE_FILE) && Date.now() < deadline) await Bun.sleep(200);

  console.log(existsSync(STATE_FILE) ? `The rig (pid ${pid}) did not stop in 60 s.` : "Stopped.");
};

const harnessFlag = (flags: ReadonlyArray<string>): RigHarness => {
  const at = flags.indexOf("--harness");

  if (at === -1) return "scripted";
  const value = flags[at + 1];

  if (value === "scripted" || value === "real") return value;
  throw new Error(`--harness takes scripted or real, not ${value ?? "nothing"}.`);
};

const main = async (command: string | undefined, flags: ReadonlyArray<string>) => {
  switch (command) {
    case "start":
      return start(flags.includes("--fake-github"), harnessFlag(flags));
    case "user-session":
      return withDesktop(async (state, desktop) => {
        const id = await startUserSession(desktop.client, state.workspaceId);
        console.log(`Started ${id} as the user; a Remote Agent may read it but not send it work.`);
      });
    case "off":
      return withDesktop(async (_, desktop) => {
        await turnOff(desktop.client);
        console.log("Remote Agents are off on studio.");
      });
    case "stop":
      return stop();
    default:
      console.log(
        "Usage: rig.ts start [--fake-github] [--harness scripted|real] | user-session | off | stop"
      );
  }
};

if (import.meta.main) {
  const [command, ...flags] = process.argv.slice(2);

  await main(command, flags).catch(async (error: Error) => {
    console.error(error.message);

    if (command === "start") await teardown(1);
    process.exit(1);
  });

  if (command !== "start") process.exit(0);
}
