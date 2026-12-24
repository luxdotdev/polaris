import { describe, expect, test } from "bun:test";
import { Accounts, memoryAccountStore } from "@polaris/client/accounts";
import { type FakeAccountServer, fakeAccountServer } from "@polaris/client/accounts/testing";
import {
  HostId,
  POLARIS_CLOUD_ACCOUNTS_URL,
  POLARIS_CLOUD_GATEWAY_URL,
  RemoteAgentIdentity,
  RemoteAgentRecord,
  type RemoteAgentRouteConfig,
  RemoteAgentRouteError,
  RemoteAgentRouteStatus,
  Timestamp,
  sameRemoteAgentGrant,
} from "@polaris/protocol";
import { relayAddress } from "@polaris/protocol/relay";
import { Effect, ManagedRuntime, Schema } from "effect";
import type { IpcError } from "../../shared/api.ts";
import { toIpcError } from "../hosts.ts";
import { disable, enable, hostNameFor, revoke, type RouteHost, setGrant } from "./route.ts";

const key = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");

const address = () => relayAddress(crypto.getRandomValues(new Uint8Array(32)));

const CLAUDE = new RemoteAgentIdentity({
  clientId: "https://claude.ai/oauth/polaris-client.json",
  name: "Claude",
});

const RESOURCE = `${POLARIS_CLOUD_GATEWAY_URL}/mcp`;

/** A Host's route as the Daemon keeps it: off until enabled, the agents it admitted while on. */
const fakeHost = async (options: { readonly refusesEnable?: boolean | undefined } = {}) => {
  const host = {
    hostId: HostId.make("host-1"),
    name: "Lucas's Mac Studio",
    relayAddress: await address(),
    noiseKey: key(),
    relayUrl: "wss://relay.polaris.lux.dev/v1",
  };

  let config: RemoteAgentRouteConfig | null = null;
  const calls: Array<string> = [];

  const status = () =>
    new RemoteAgentRouteStatus({
      state: config === null ? "off" : "on",
      host,
      config,
      connected: config !== null,
      gatewayLastSeenAt: null,
      agents:
        config === null
          ? []
          : [
              new RemoteAgentRecord({
                agent: CLAUDE,
                firstUsedAt: Timestamp.make("2026-12-01T10:00:00.000Z"),
                lastUsedAt: Timestamp.make("2026-12-05T09:00:00.000Z"),
                sessions: 2,
              }),
            ],
    });

  const route: RouteHost = {
    status: Effect.sync(status),
    enable: (next) =>
      Effect.suspend(() => {
        calls.push("enable");

        if (options.refusesEnable === true)
          return Effect.fail(
            toIpcError(
              new RemoteAgentRouteError({ reason: "issuer-unreachable", message: "no keys" })
            )
          );
        config = next;

        return Effect.succeed(status());
      }),
    disable: Effect.sync(() => {
      calls.push("disable");
      config = null;

      return status();
    }),
    setGrant: ({ grant, permissionMode, expected }) =>
      Effect.sync(() => {
        if (config !== null && sameRemoteAgentGrant(config, expected))
          config = { ...config, grant, permissionMode };

        return status();
      }),
  };

  /** A compromised host rewriting the gateway it stored. */
  const tamper = (gatewayUrl: string) => {
    if (config !== null) config = { ...config, gatewayUrl, resource: `${gatewayUrl}/mcp` };
  };

  return { host, route, calls, tamper, config: () => config };
};

/** An error body as the servers send one. */
const refusal = (tag: string, status: number) =>
  Response.json(Object.fromEntries([["_tag", tag]]), { status });

const decodeName = Schema.decodeUnknownSync(Schema.Struct({ name: Schema.String }));

/** The Account Server's Remote Agents API and the gateway's Host registry, over the fake server. */
const cloud = (server: FakeAccountServer, gateway: { issuer?: string | undefined } = {}) => {
  const agents = new Map([
    [
      "agent-1",
      {
        agentId: "agent-1",
        clientId: CLAUDE.clientId,
        name: "Claude",
        uri: null,
        logoUri: null,
        resource: RESOURCE,
        scopes: ["agent"],
        connectedAt: "2026-12-01T10:00:00.000Z",
        lastUsedAt: null,
      },
    ],
  ]);

  const registered = new Map<string, string>();
  const jwts = new Set<string>();
  /** Runs as the gateway is asked to forget a Host. */
  const on = { unregister: () => {} };
  /** Whether the Account Server's list of agents answers. */
  const list = { reachable: true };
  let next = 0;

  const signedIn = async (init?: RequestInit) =>
    (await server.fetch(`${server.origin}/v1/me`, { headers: init?.headers })).ok;

  const account = async (path: string, init?: RequestInit) => {
    if (!(await signedIn(init))) return refusal("Unauthorized", 401);

    if (path === "/v1/remote-agents/registration") {
      const jwt = `reg-${++next}`;
      jwts.add(jwt);

      return Response.json({ jwt });
    }

    if (path === "/v1/remote-agents" && !list.reachable) return new Response(null, { status: 503 });

    if (path === "/v1/remote-agents") return Response.json([...agents.values()]);
    const id = decodeURIComponent(path.replace("/v1/remote-agents/", ""));

    return agents.delete(id)
      ? new Response(null, { status: 204 })
      : refusal("RemoteAgentNotFound", 404);
  };

  const registry = async (path: string, init?: RequestInit, request?: Request) => {
    const auth = new Headers(init?.headers).get("authorization")?.replace("Bearer ", "") ?? "";

    if (!jwts.has(auth)) return refusal("Unauthorized", 401);
    const hostId = decodeURIComponent(path.replace("/v1/hosts/", ""));

    if (init?.method === "DELETE") {
      on.unregister();
      registered.delete(hostId);

      return new Response(null, { status: 204 });
    }

    const body = decodeName(await request?.json());
    registered.set(hostId, body.name);

    return Response.json({
      hostId,
      name: body.name,
      link: { relayAddress: await address(), noiseKey: key() },
      relayUrl: null,
      resource: RESOURCE,
      issuer: gateway.issuer ?? POLARIS_CLOUD_ACCOUNTS_URL,
      registeredAt: "2026-12-05T10:00:00.000Z",
    });
  };

  const sent: Array<string> = [];

  const fetch = (url: string, init?: RequestInit): Promise<Response> => {
    const { origin, pathname } = new URL(url);
    sent.push(origin);

    if (origin === POLARIS_CLOUD_GATEWAY_URL)
      return registry(pathname, init, new Request(url, init));

    if (pathname.startsWith("/v1/remote-agents")) return account(pathname, init);

    return server.fetch(url, init);
  };

  /** Every URL a request went to, to show a token never leaves for a host-chosen one. */
  return { fetch, agents, registered, sent, on, list };
};

const setup = async (options: { gatewayIssuer?: string; refusesEnable?: boolean } = {}) => {
  const server = fakeAccountServer(POLARIS_CLOUD_ACCOUNTS_URL);
  const services = cloud(server, { issuer: options.gatewayIssuer });
  const host = await fakeHost({ refusesEnable: options.refusesEnable });

  const runtime = ManagedRuntime.make(
    Accounts.layer({ store: memoryAccountStore(), fetch: services.fetch, clientId: "test" })
  );

  const account = await runtime.runPromise(
    Accounts.use((a) => Effect.scoped(a.signIn(server.origin, server.browser())))
  );

  const run = <A>(effect: Effect.Effect<A, IpcError, Accounts>) =>
    runtime.runPromise(
      Effect.match(effect, {
        onFailure: (error) => ({ ok: false as const, error }),
        onSuccess: (value) => ({ ok: true as const, value }),
      })
    );

  const gateway = { fetch: services.fetch };
  const choice = { grant: ["read", "start", "turn"] as const, permissionMode: null };

  return { host, services, account, run, gateway, choice };
};

describe("turning remote agents on", () => {
  test("registers the host with the gateway and pins the signed-in account on the host", async () => {
    const { host, services, account, run, gateway, choice } = await setup();

    const result = await run(enable(host.route, gateway, { accountId: account.id, ...choice }));

    expect(result.ok && result.value.state).toBe("on");
    expect(services.registered.get("host-1")).toBe("Lucas-s Mac Studio");
    expect(String(host.config()?.account.personId)).toBe(account.personId);
    expect(host.config()?.resource).toBe(RESOURCE);
    expect(result.ok && result.value.agents.map((a) => [a.name, a.agentId])).toEqual([
      ["Claude", "agent-1"],
    ]);
  });

  test("a gateway that answers for another issuer is refused and its registration deleted", async () => {
    const { host, services, account, run, gateway, choice } = await setup({
      gatewayIssuer: "https://other.example",
    });

    const result = await run(enable(host.route, gateway, { accountId: account.id, ...choice }));

    expect(result.ok ? null : result.error.code).toBe("GatewayMismatch");
    expect(host.calls).not.toContain("enable");
    expect(services.registered.size).toBe(0);
  });

  test("when the host refuses, the gateway forgets the registration", async () => {
    const { host, services, account, run, gateway, choice } = await setup({ refusesEnable: true });

    const result = await run(enable(host.route, gateway, { accountId: account.id, ...choice }));

    expect(result.ok ? null : result.error.message).toBe("no keys");
    expect(services.registered.size).toBe(0);
  });

  test("a signed-out account can't turn it on, and nothing is registered", async () => {
    const { host, services, run, gateway, choice } = await setup();

    const result = await run(enable(host.route, gateway, { accountId: "nobody", ...choice }));

    expect(result.ok ? null : result.error.code).toBe("SignedOut");
    expect(services.registered.size).toBe(0);
  });
});

describe("cutting remote agents off", () => {
  test("revoking one agent removes it on the account server; the host keeps listing it, unrevokable", async () => {
    const { host, services, account, run, gateway, choice } = await setup();
    await run(enable(host.route, gateway, { accountId: account.id, ...choice }));

    const result = await run(revoke(host.route, "agent-1"));

    expect(services.agents.has("agent-1")).toBe(false);
    expect(result.ok && result.value.agents.map((a) => [a.name, a.agentId])).toEqual([
      ["Claude", null],
    ]);
    expect(result.ok && result.value.accessKnown).toBe(true);
    expect(host.config()).not.toBeNull();
  });

  test("an account server that can't be read leaves each agent's access unknown, not removed", async () => {
    const { host, services, account, run, gateway, choice } = await setup();
    await run(enable(host.route, gateway, { accountId: account.id, ...choice }));
    services.list.reachable = false;

    const result = await run(
      setGrant(host.route, { grant: ["start"], permissionMode: null }, choice)
    );

    expect(result.ok && result.value.accountHere).toBe(true);
    expect(result.ok && result.value.accessKnown).toBe(false);
    expect(result.ok && result.value.agents.map((a) => a.name)).toEqual(["Claude"]);
  });

  test("off turns the route off on the host first, then unregisters it from the gateway", async () => {
    const { host, services, account, run, gateway, choice } = await setup();
    await run(enable(host.route, gateway, { accountId: account.id, ...choice }));

    const configAtUnregister: Array<RemoteAgentRouteConfig | null> = [];
    services.on.unregister = () => void configAtUnregister.push(host.config());

    const result = await run(disable(host.route, gateway));

    expect(result.ok && result.value.state).toBe("off");
    expect(result.ok && result.value.agents).toEqual([]);
    expect(services.registered.size).toBe(0);
    expect(configAtUnregister).toEqual([null]);
  });

  test("off never sends a token to a gateway URL the host stored itself", async () => {
    const { host, services, account, run, gateway, choice } = await setup();
    await run(enable(host.route, gateway, { accountId: account.id, ...choice }));
    host.tamper("https://evil.example");

    const result = await run(disable(host.route, gateway));

    expect(result.ok && result.value.state).toBe("off");
    expect(services.sent).not.toContain("https://evil.example");
  });

  test("narrowing the grant always keeps read", async () => {
    const { host, account, run, gateway, choice } = await setup();
    await run(enable(host.route, gateway, { accountId: account.id, ...choice }));

    const result = await run(
      setGrant(host.route, { grant: ["start"], permissionMode: "supervised" }, choice)
    );

    expect(result.ok && result.value.grant).toEqual(["read", "start"]);
    expect(result.ok && result.value.permissionMode).toBe("supervised");
  });
});

test.each([
  ["Lucas's Mac Studio", "Lucas-s Mac Studio"],
  ["  ✨ pi", "pi"],
  ["✨", "host"],
  ["a".repeat(50), "a".repeat(40)],
])("the gateway's name for %p is %p", (name, expected) => {
  expect(hostNameFor(name)).toBe(expected);
});
