import { expect } from "bun:test";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { RemoteAgentRefused } from "@polaris/protocol";
import { sql } from "drizzle-orm";
import { Effect } from "effect";
import { postgresSuite } from "@polaris/accounts/src/testing/postgresTests.ts";
import { type FakeHost, startFakeHost } from "./testing/host.ts";
import { defaultHandlers, LEGACY_SUMMARY, SESSION } from "./testing/hosts.ts";
import { type FakeIssuer, startFakeIssuer } from "./testing/issuer.ts";
import { reserveGateway, type StartedGateway } from "./testing/gateway.ts";
import { type FakeRelay, startFakeRelay } from "./testing/relay.ts";
import { until } from "./testing/until.ts";

const { afterAll, beforeAll, test } = postgresSuite();

const reserved = reserveGateway();

let issuer: FakeIssuer;

let relay: FakeRelay;

let gw: StartedGateway;

const hosts: Array<FakeHost> = [];

beforeAll(async () => {
  issuer = await startFakeIssuer();
  relay = startFakeRelay();
  gw = await reserved.start({
    issuer: issuer.origin,
    relayUrls: [relay.url],
    linkIdleMs: 300,
    backoff: () => 20,
  });
}, 60_000);

afterAll(async () => {
  for (const host of hosts) host.stop();
  await gw.stop();
  await reserved.stop();
  await relay.stop();
  await issuer.stop();
});

const host = async (handlers = defaultHandlers) => {
  const started = await startFakeHost(relay.url, handlers);
  hosts.push(started);

  return started;
};

/** A person with their own access and registration tokens. */
const person = async () => {
  const sub = crypto.randomUUID();

  return {
    sub,
    access: await issuer.access(reserved.resource, { sub }),
    registration: await issuer.registration(reserved.resource, sub),
  };
};

const textOf = (result: Awaited<ReturnType<Client["callTool"]>>) => JSON.stringify(result.content);

test("an MCP SDK client lists the three tools and calls hosts, delegate and session through to the Host", async () => {
  const ada = await person();
  const studio = await host();
  await gw.register(ada.registration, studio, "studio");
  const client = await gw.client(ada.access);

  const listed = await client.listTools();
  expect(listed.tools.map((t) => t.name)).toEqual(["hosts", "delegate", "session"]);
  // `session` only reads, so a client need not confirm each `wait` poll; more work is `delegate`'s.
  expect(listed.tools.map((t) => t.annotations?.readOnlyHint)).toEqual([true, false, true]);
  expect(listed.tools.map((t) => t.annotations?.openWorldHint)).toEqual([true, true, true]);
  expect(Object.keys(listed.tools[2]!.inputSchema.properties ?? {})).not.toContain("reply");
  expect(Object.keys(listed.tools[1]!.inputSchema.properties ?? {})).toContain("session");
  expect(client.getInstructions()).toContain("Call hosts first");

  const listedHosts = await client.callTool({ name: "hosts", arguments: {} });
  expect(textOf(listedHosts)).toContain("studio · online · Polaris 0.9.2");
  expect(textOf(listedHosts)).toContain(
    `${SESSION.name} · ${SESSION.title} · polaris · Working for 12 min`
  );

  const delegated = await client.callTool({
    name: "delegate",
    arguments: { workspace: "polaris", prompt: "Fix the login redirect", requestId: "r1" },
  });

  expect(delegated.isError).toBeUndefined();
  expect(delegated.structuredContent).toMatchObject({
    host: "studio",
    session: { name: SESSION.name },
  });

  const read = await client.callTool({
    name: "session",
    arguments: { session: SESSION.name, wait: 1 },
  });

  expect(textOf(read)).toContain(`Started ${SESSION.name}`);
  await client.close();

  // The Host got the agent's token as sent, and each tool's input whole.
  const calls = studio.received.filter((r) => r.rpc === "remoteAgent.call");
  expect(calls.map((c) => c.tool)).toEqual(["delegate", "session"]);
  expect(calls.every((c) => c.token === ada.access)).toBe(true);
  expect(calls[0]?.input).toEqual({
    workspace: "polaris",
    prompt: "Fix the login redirect",
    requestId: "r1",
  });
});

test("tools/list works with no host registered, and hosts says how to add one", async () => {
  const client = await gw.client((await person()).access);
  expect((await client.listTools()).tools).toHaveLength(3);
  const listed = await client.callTool({ name: "hosts", arguments: {} });
  expect(textOf(listed)).toContain("No host allows remote agents yet");
  await client.close();
});

test("an unauthenticated request gets the RFC 9728 challenge naming agent offline_access", async () => {
  const response = await fetch(reserved.resource, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });

  expect(response.status).toBe(401);
  expect(response.headers.get("www-authenticate")).toBe(
    `Bearer scope="agent offline_access", resource_metadata="${reserved.origin}/.well-known/oauth-protected-resource/mcp"`
  );

  for (const path of [
    "/.well-known/oauth-protected-resource/mcp",
    "/.well-known/oauth-protected-resource",
  ])
    expect(await (await fetch(`${reserved.origin}${path}`)).json()).toEqual({
      resource: reserved.resource,
      authorization_servers: [issuer.origin],
      scopes_supported: ["agent"],
      bearer_methods_supported: ["header"],
      resource_name: "Polaris",
    });
});

test("a bad, foreign or registration token is refused on /mcp, and an access token on /v1/hosts", async () => {
  const ada = await person();

  const post = (token: string) =>
    fetch(reserved.resource, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: "{}",
    });

  const wrongAudience = await issuer.access(reserved.resource, {
    sub: ada.sub,
    aud: "https://other.example/mcp",
  });

  const noScope = await issuer.access(reserved.resource, { sub: ada.sub, scope: "offline_access" });

  for (const token of ["not-a-jwt", wrongAudience, ada.registration]) {
    const response = await post(token);
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain('error="invalid_token"');
  }

  const scoped = await post(noScope);
  expect(scoped.status).toBe(403);
  expect(scoped.headers.get("www-authenticate")).toContain('error="insufficient_scope"');

  expect((await gw.hostsCall("GET", "/v1/hosts", ada.access)).status).toBe(401);
});

test("an offline Host fails at once with a fix, and nothing of the call is logged or stored", async () => {
  const ada = await person();
  const rpi = await host();
  await gw.register(ada.registration, rpi, "rpi");
  rpi.stop();
  const client = await gw.client(ada.access);
  const secret = "PROMPT-SHOULD-NEVER-BE-KEPT";

  const result = await client.callTool({
    name: "delegate",
    arguments: { host: "RPI", workspace: "polaris", prompt: secret },
  });

  await client.close();

  expect(result.isError).toBe(true);
  // A call that waited for the Host's handshake would be E-HOST-TIMEOUT.
  expect(textOf(result)).toContain(
    "E-HOST-OFFLINE: rpi is offline, or remote agents were turned off there"
  );
  expect(textOf(result)).toContain("Nothing was sent and nothing is queued");
  expect(textOf(result)).toEndWith('Next: tell the user; call again after they have."}]');

  expect(JSON.stringify(gw.lines)).not.toContain(secret);
  expect(JSON.stringify(gw.lines)).not.toContain(ada.access);
  const rows = await gw.db.execute(sql`select * from host_link`);
  expect(JSON.stringify(rows)).not.toContain(secret);

  const line = gw.lines.findLast((l) => l.event === "gateway.request" && l["tool"] === "delegate");
  expect(line).toMatchObject({ outcome: "E-HOST-OFFLINE", person: ada.sub, method: "tools/call" });
});

test("a Host that turned the route off is offline, and one that refuses the account names why", async () => {
  const ada = await person();
  const off = await host();
  await gw.register(ada.registration, off, "off");
  off.disallow();

  const refusing = await host({
    ...defaultHandlers,
    call: () => Effect.fail(new RemoteAgentRefused({ reason: "person" })),
  });

  await gw.register(ada.registration, refusing, "other");
  const client = await gw.client(ada.access);

  const offline = await client.callTool({
    name: "delegate",
    arguments: { host: "off", workspace: "w", prompt: "p" },
  });

  expect(textOf(offline)).toContain("E-HOST-OFFLINE");

  const refused = await client.callTool({
    name: "delegate",
    arguments: { host: "other", workspace: "w", prompt: "p" },
  });

  expect(textOf(refused)).toContain(
    "E-NOT-ADMITTED: other does not accept this account for remote agents (person)"
  );

  const needed = await client.callTool({
    name: "delegate",
    arguments: { workspace: "w", prompt: "p" },
  });

  expect(textOf(needed)).toContain("E-HOST-NEEDED: You have 2 hosts: off, other");

  const unknown = await client.callTool({
    name: "session",
    arguments: { host: "studoi", session: "a1b2c3d4" },
  });

  expect(textOf(unknown)).toContain(
    'E-HOST-UNKNOWN: No host is called \\"studoi\\". Yours: off, other'
  );

  const bad = await client.callTool({
    name: "session",
    arguments: { host: "off", session: "a1b2c3d4", wait: 99 },
  });

  expect(textOf(bad)).toContain("E-INPUT: wait:");
  await client.close();
});

test("a session named without host is found on the Host that lists it, and an offline Host is named", async () => {
  const ada = await person();
  const studio = await host();
  const rpi = await host();
  await gw.register(ada.registration, studio, "studio");
  await gw.register(ada.registration, rpi, "rpi");
  rpi.stop();
  const client = await gw.client(ada.access);

  const more = await client.callTool({
    name: "delegate",
    arguments: { session: SESSION.name, prompt: "Also add a test" },
  });

  expect(more.structuredContent).toMatchObject({ host: "studio" });
  expect(studio.received.findLast((r) => r.rpc === "remoteAgent.call")?.input).toEqual({
    session: SESSION.name,
    prompt: "Also add a test",
  });

  const missing = await client.callTool({ name: "session", arguments: { session: "ffff0000" } });

  expect(missing.structuredContent).toEqual({
    findings: [
      {
        code: "E-SESSION-UNKNOWN",
        message: 'No session matches "ffff0000" on rpi, studio; rpi did not answer (offline)',
        fix: "Pass a name hosts lists, and host; a prefix needs 6 or more characters. If it is on rpi, ask the user to wake it.",
      },
    ],
  });
  await client.close();
});

test("mixed versions: more work reaches an older Host as its legacy reply, and session never carries one", async () => {
  const ada = await person();
  const old = await host({ ...defaultHandlers, summary: () => Effect.succeed(LEGACY_SUMMARY) });
  const current = await host();
  await gw.register(ada.registration, old, "old");
  await gw.register(ada.registration, current, "current");
  const client = await gw.client(ada.access);
  const more = { session: SESSION.name, prompt: "Also add a test", requestId: "m1" };

  const toOld = await client.callTool({ name: "delegate", arguments: { host: "old", ...more } });

  const toCurrent = await client.callTool({
    name: "delegate",
    arguments: { host: "current", ...more },
  });

  expect([toOld.isError, toCurrent.isError]).toEqual([undefined, undefined]);
  expect(
    old.received.filter((r) => r.rpc === "remoteAgent.call").map((r) => [r.tool, r.input])
  ).toEqual([["session", { session: SESSION.name, reply: "Also add a test", requestId: "m1" }]]);
  expect(
    current.received.filter((r) => r.rpc === "remoteAgent.call").map((r) => [r.tool, r.input])
  ).toEqual([["delegate", { host: "current", ...more }]]);

  // `session` is read-only: an old-style reply, or any field it doesn't list, is refused here.
  for (const [extra, message] of [
    [{ reply: "Do more" }, "reply: session reads only; reply is not an input"],
    [{ prompt: "Do more" }, "prompt: not an input of session"],
  ] as const) {
    const refused = await client.callTool({
      name: "session",
      arguments: { host: "old", session: SESSION.name, ...extra },
    });

    expect(refused.structuredContent).toMatchObject({ findings: [{ code: "E-INPUT", message }] });
  }

  expect(old.received.filter((r) => r.rpc === "remoteAgent.call")).toHaveLength(1);
  await client.close();
});

test("links opened at once retry the relay's 429 with backoff instead of failing the call", async () => {
  const ada = await person();
  const studio = await host();
  await gw.register(ada.registration, studio, "busy");
  const client = await gw.client(ada.access);

  relay.refuseNext(3);

  const result = await client.callTool({
    name: "delegate",
    arguments: { workspace: "w", prompt: "p" },
  });

  await client.close();

  expect(result.isError).toBeUndefined();
  expect(relay.refused).toBe(3);
});

test("registering a Host ID again with a new Host closes the old link; calls reach the new Host", async () => {
  const ada = await person();
  const before = await host();
  const after = await host();
  const hostId = crypto.randomUUID();
  await gw.register(ada.registration, before, "moved", hostId);
  const client = await gw.client(ada.access);
  const delegate = { name: "delegate", arguments: { workspace: "w", prompt: "p" } };

  await client.callTool(delegate);
  await gw.register(ada.registration, after, "moved", hostId);
  // Closed by the registration; an idle close would say "idle".
  await until(() =>
    gw.lines.some(
      (line) =>
        line.event === "gateway.link" &&
        line.host === hostId &&
        line.change === "closed" &&
        line.why === "error"
    )
  );
  await client.callTool(delegate);
  await client.close();

  expect(before.received).toHaveLength(1);
  expect(after.received).toHaveLength(1);
}, 60_000);

test("a body over the cap is refused before it is read in full", async () => {
  const ada = await person();
  let sent = 0;
  const chunks = 400;

  const huge = new ReadableStream<Uint8Array>(
    {
      pull: (controller) => {
        if (sent === chunks) return controller.close();

        sent++;
        controller.enqueue(new Uint8Array(64 * 1024).fill(32));
      },
    },
    { highWaterMark: 0 }
  );

  const status = await fetch(reserved.resource, {
    method: "POST",
    headers: { authorization: `Bearer ${ada.access}`, "content-type": "application/json" },
    body: huge,
  }).then(
    (response) => response.status,
    () => "closed"
  );

  expect([413, "closed"]).toContain(status);
  expect(sent).toBeLessThan(chunks);
});

test("a link closes its relay socket once idle, and the next call opens a new one", async () => {
  const ada = await person();
  const studio = await host();
  const registered = await gw.register(ada.registration, studio, "idle");
  const client = await gw.client(ada.access);

  await client.callTool({ name: "delegate", arguments: { workspace: "w", prompt: "p" } });
  expect(studio.handshakes).toBe(1);

  await until(() =>
    gw.lines.some(
      (line) =>
        line.event === "gateway.link" && line.host === registered.hostId && line.why === "idle"
    )
  );

  await client.callTool({ name: "delegate", arguments: { workspace: "w", prompt: "p" } });
  expect(studio.handshakes).toBe(2);
  await client.close();
}, 60_000);
