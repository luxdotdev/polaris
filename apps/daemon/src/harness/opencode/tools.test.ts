import { join } from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import { SessionId, TurnId } from "@polaris/protocol";
import { Effect, Predicate, type Schema } from "effect";
import type { ConstellationAttachment } from "../constellation/index.ts";
import type { McpToolResult } from "../../mcp/tools/shared.ts";
import type { ToolServers } from "../toolServers.ts";
import { REFUSED } from "./clientMcp.ts";
import { rule, rulesetFor } from "./mapping.ts";
import { events as eventsFor } from "./testing/events.ts";
import { FAKE_SESSION_ID, type HostedMcp } from "./testing/FakeServer.ts";
import { CWD, stopFakes, withSession } from "./testing/FakeServer.ts";
import { serverName, suffixOf } from "./tools.ts";

afterEach(stopFakes);

const ev = eventsFor(FAKE_SESSION_ID);

/** `withSession`'s Polaris session id, and the names its servers get. */
const SESSION = "5e551011-aaaa-4bbb-8ccc-000000000001";

const POLARIS = "polaris_5e551011aaaa";

const text = (value: string): McpToolResult => ({ content: [{ type: "text", text: value }] });

/** A Constellation attachment with one tool that records who it ran for. */
const attachment = (
  calls: Array<Schema.Json>,
  signals: Array<AbortSignal> = [],
  onSignal?: () => void
): ConstellationAttachment => ({
  sessionId: SessionId.make(SESSION),
  instructions: "Lead the Constellation.",
  url: "http://127.0.0.1:1/mcp/secret-token",
  tools: [
    {
      name: "claim",
      description: "Reports completed work.",
      inputSchema: { type: "object", properties: { summary: { type: "string" } } },
      annotations: { readOnlyHint: false },
      call: (input, signal) => {
        calls.push(input);

        if (signal !== undefined) {
          signals.push(signal);
          onSignal?.();
        }

        return Predicate.hasProperty(input, "wait")
          ? new Promise<McpToolResult>((resolve) =>
              signal?.addEventListener("abort", () => resolve(text("stopped")))
            )
          : Promise.resolve(text("claimed"));
      },
    },
  ],
});

const callAs = (
  server: HostedMcp,
  caller: string | null,
  args: Schema.JsonObject = { summary: "done" }
) =>
  server.request(
    "tools/call",
    caller === null
      ? { name: "claim", arguments: args }
      : { name: "claim", arguments: args, _meta: { "ai.opencode/sessionID": caller } }
  );

const hostedBy = (servers: ReadonlyArray<HostedMcp>, name: string) =>
  servers.find((server) => server.name === name)!;

const BROWSER = {
  command: process.execPath,
  args: [join(import.meta.dir, "../../cli/mcpGateway/testing/fakeServer.ts")],
  env: {},
};

describe("the Daemon's tools in an OpenCode session", () => {
  test("a server is named for its session and hosted in its directory, with no token anywhere", async () => {
    const calls: Array<Schema.Json> = [];

    const { fake, result } = await withSession(
      ({ fake }) =>
        Effect.promise(async () => {
          const [server] = fake.mcp();

          return {
            hosted: fake.mcp().map((s) => [s.name, s.directory]),
            initialized: await server!.request("initialize", { protocolVersion: "2025-11-25" }),
            listed: await server!.request("tools/list"),
          };
        }),
      { open: { constellations: [attachment(calls)] } }
    );

    expect(result.hosted).toEqual([[POLARIS, CWD]]);
    expect(result.initialized).toMatchObject({
      result: { protocolVersion: "2025-11-25", capabilities: { tools: {} } },
    });
    expect(result.listed).toMatchObject({
      result: {
        tools: [
          {
            name: "claim",
            description: "Reports completed work.",
            inputSchema: { type: "object", properties: { summary: { type: "string" } } },
          },
        ],
      },
    });
    expect(JSON.stringify(fake.requests)).not.toContain("secret-token");

    // The model is told what the server is called here.
    const [put] = fake.sent(
      `PUT /api/experimental/session/${FAKE_SESSION_ID}/instructions/entries/polaris`
    );

    expect(JSON.stringify(put?.body)).toContain(`polaris is ${POLARIS}`);
    expect(JSON.stringify(put?.body)).toContain("Lead the Constellation.");
  });

  test("only the session and its Subagents may call its tools: the socket is the whole directory's", async () => {
    const calls: Array<Schema.Json> = [];

    const { result } = await withSession(
      ({ fake, emit, session, waitFor }) =>
        Effect.gen(function* () {
          const server = hostedBy(fake.mcp(), POLARIS);
          const own = yield* Effect.promise(() => callAs(server, FAKE_SESSION_ID));
          const other = yield* Effect.promise(() => callAs(server, "ses_other"));
          const unnamed = yield* Effect.promise(() => callAs(server, null));
          const stranger = yield* Effect.promise(() => callAs(server, "ses_child"));

          yield* session.sendTurn({
            turnId: TurnId.make("turn-1"),
            prompt: "delegate",
            attachments: [],
            model: null,
            effort: null,
          });
          emit(
            ev.started(),
            ...ev.toolCalled("call_s", "subagent", { agent: "general" }),
            ev.created("ses_child")
          );
          yield* waitFor("SubagentStarted");
          const child = yield* Effect.promise(() => callAs(server, "ses_child"));

          return { own, other, unnamed, stranger, child };
        }),
      { open: { constellations: [attachment(calls)] } }
    );

    const refused = { result: { content: [{ type: "text", text: REFUSED }], isError: true } };
    expect(result.own).toMatchObject({ result: text("claimed") });
    expect(result.other).toMatchObject(refused);
    expect(result.unnamed).toMatchObject(refused);
    expect(result.stranger).toMatchObject(refused);
    expect(result.child).toMatchObject({ result: text("claimed") });
    // The refused calls never reached the tool.
    expect(calls).toEqual([{ summary: "done" }, { summary: "done" }]);
  });

  test("the ruleset hides every other session's servers and opens this one's, in every mode", async () => {
    const servers: ToolServers = {
      browser: { forSession: () => Effect.succeed(BROWSER) },
      simulator: {
        forSession: () =>
          Effect.succeed({
            url: "http://127.0.0.1:1/sim/secret-token",
            tools: [
              {
                name: "simulator_tap",
                description: "Taps.",
                inputSchema: { type: "object" },
                annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
                call: () => Promise.resolve(text("tapped")),
              },
            ],
            call: () => Promise.resolve(text("tapped")),
          }),
      },
    };

    const { fake, result } = await withSession(
      ({ fake, session }) =>
        Effect.gen(function* () {
          const supervised = {
            rules: fake.rules(),
            own: fake.decide(`${POLARIS}_claim`),
            other: fake.decide("polaris_0123456789ab_claim"),
            othersBrowser: fake.decide("polaris_browser_0123456789ab_call"),
            browser: fake.decide(`${serverName("polaris_browser", SESSION)}_call`),
            simulator: fake.decide(`${serverName("polaris_simulator", SESSION)}_simulator_tap`),
          };

          yield* session.setPermissionMode("full-access");

          return {
            supervised,
            hosted: fake.mcp().map((s) => s.name),
            tapped: yield* Effect.promise(() =>
              hostedBy(fake.mcp(), serverName("polaris_simulator", SESSION)).request("tools/call", {
                name: "simulator_tap",
                arguments: {},
                _meta: { "ai.opencode/sessionID": FAKE_SESSION_ID },
              })
            ),
          };
        }),
      { deps: servers, open: { constellations: [attachment([])] } }
    );

    expect(result.hosted).toEqual([
      POLARIS,
      "polaris_browser_5e551011aaaa",
      "polaris_simulator_5e551011aaaa",
    ]);
    expect(result.supervised.rules).toEqual([
      ...rulesetFor("supervised"),
      rule("polaris_*", "deny"),
      rule(`${POLARIS}_*`, "allow"),
      rule("polaris_browser_5e551011aaaa_*", "ask"),
      rule("polaris_browser_5e551011aaaa_search", "allow"),
      rule("polaris_browser_5e551011aaaa_describe", "allow"),
      rule("polaris_simulator_5e551011aaaa_*", "ask"),
    ]);
    expect(result.supervised).toMatchObject({
      own: "allow",
      other: "deny",
      othersBrowser: "deny",
      browser: "ask",
      simulator: "ask",
    });
    expect(result.tapped).toMatchObject({ result: text("tapped") });

    // Full access asks about nothing of its own, and still shows no other session's tools.
    expect(fake.decide("polaris_browser_5e551011aaaa_call")).toBe("allow");
    expect(fake.decide("polaris_0123456789ab_claim")).toBe("deny");
  });

  test("a cancelled call stops its tool; an unknown tool or method is an error", async () => {
    const signals: Array<AbortSignal> = [];
    const started = Promise.withResolvers<void>();

    const { result } = await withSession(
      ({ fake }) =>
        Effect.promise(async () => {
          const server = hostedBy(fake.mcp(), POLARIS);
          const waiting = callAs(server, FAKE_SESSION_ID, { wait: true });

          await started.promise;
          server.notify("notifications/cancelled", { requestId: server.lastId() });

          return {
            stopped: await waiting,
            unknownTool: await server.request("tools/call", { name: "nope" }),
            unknownMethod: await server.request("resources/list"),
          };
        }),
      { open: { constellations: [attachment([], signals, () => started.resolve())] } }
    );

    expect(result.stopped).toMatchObject({ result: text("stopped") });
    expect(signals[0]?.aborted).toBe(true);
    expect(result.unknownTool).toMatchObject({ error: { code: -32602 } });
    expect(result.unknownMethod).toMatchObject({ error: { code: -32601 } });
  });

  test.skipIf(process.platform === "win32")(
    "the Browser gateway lists only three tools and refuses another session's call",
    async () => {
      const servers: ToolServers = {
        browser: {
          forSession: () => Effect.succeed(BROWSER),
        },
      };

      const { result } = await withSession(
        ({ fake }) =>
          Effect.promise(async () => {
            const server = hostedBy(fake.mcp(), serverName("polaris_browser", SESSION));

            return {
              list: await server.request("tools/list", {}),
              own: await server.request("tools/call", {
                name: "call",
                arguments: { calls: [{ tool: "polaris_browser.get_title" }] },
                _meta: { "ai.opencode/sessionID": FAKE_SESSION_ID },
              }),
              other: await server.request("tools/call", {
                name: "call",
                arguments: { calls: [{ tool: "polaris_browser.get_title" }] },
                _meta: { "ai.opencode/sessionID": "ses_other" },
              }),
            };
          }),
        { deps: servers }
      );

      expect(result.list).toMatchObject({
        result: { tools: [{ name: "search" }, { name: "describe" }, { name: "call" }] },
      });
      expect(JSON.stringify(result.own)).toContain("Fake Browser Title");
      expect(result.other).toMatchObject({ result: { isError: true } });
    },
    15_000
  );

  test("a session with no tools still hides the others'", async () => {
    const { fake } = await withSession(() => Effect.void);

    expect(fake.mcp()).toEqual([]);
    expect(fake.rules()).toEqual([...rulesetFor("supervised"), rule("polaris_*", "deny")]);
  });
});

test("a server's suffix is its session id's first twelve letters and digits", () => {
  expect(suffixOf("5E551011-AAAA-4bbb-8ccc-000000000001")).toBe("5e551011aaaa");
  expect(serverName("polaris_desktop", SESSION)).toBe("polaris_desktop_5e551011aaaa");
});
