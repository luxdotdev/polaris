import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SessionId, TurnId } from "@polaris/protocol";
import { Effect, Exit, Layer, Schema, Scope } from "effect";
import { DesktopMcp } from "../desktop/index.ts";
import { fakeDeps, fakeHost, fakeRunner, NO_DESKTOP, ok } from "../desktop/testing.ts";
import type { ToolServers } from "../toolServers.ts";
import { makeAcpDriver } from "./AcpDriver.ts";
import { COPILOT } from "./harnesses.ts";
import type { Scenario } from "./testing/fakeAgent.ts";
import { collect, fakeBinary, type Received } from "./testing/harness.ts";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const sessionId = SessionId.make("ses-acp-tools");

const SIMULATOR_URL = `http://127.0.0.1:9/simulator-mcp/${"ab".repeat(32)}`;

const BROWSER = {
  command: "/opt/polaris/agent-browser",
  args: ["mcp", "--tools", "core"],
  env: { AGENT_BROWSER_CONFIG: "/home/u/.polaris/browser-sessions/ses.json" },
};

const browser: ToolServers["browser"] = { forSession: () => Effect.succeed(BROWSER) };

const simulator: ToolServers["simulator"] = {
  forSession: () =>
    Effect.succeed({
      url: SIMULATOR_URL,
      tools: [],
      call: () => Promise.resolve({ content: [], isError: true }),
    }),
};

/** The real `polaris_desktop` server over a fake agent-desktop. */
const desktopOn = async (deps: Parameters<typeof DesktopMcp.layerWith>[0]) => {
  const scope = Effect.runSync(Scope.make());
  cleanups.push(() => Effect.runPromise(Scope.close(scope, Exit.void)));
  const context = await Effect.runPromise(Layer.buildWithScope(DesktopMcp.layerWith(deps), scope));

  return Effect.runPromise(
    Effect.gen(function* () {
      return yield* DesktopMcp;
    }).pipe(Effect.provide(context))
  );
};

const open = async (scenario: Scenario, servers: ToolServers, readOnly = false) => {
  const fake = fakeBinary(scenario);
  const scope = Effect.runSync(Scope.make());

  cleanups.push(async () => {
    await Effect.runPromise(Scope.close(scope, Exit.void));
    fake.remove();
  });

  const driver = await Effect.runPromise(
    Scope.provide(
      makeAcpDriver({
        harness: COPILOT,
        binaryPath: () => fake.binary,
        listCwd: fake.dir,
        bridgeDir: join(fake.dir, "bridge"),
        ...servers,
      }),
      scope
    )
  );

  const session = await Effect.runPromise(
    Scope.provide(
      driver.open({
        sessionId,
        cwd: fake.dir,
        permissionMode: "supervised",
        model: null,
        effort: null,
        resumeCursor: null,
        readOnly,
      }),
      scope
    )
  );

  return { fake, session };
};

const decodeEntries = Schema.decodeUnknownSync(
  Schema.Array(
    Schema.Struct({
      name: Schema.String,
      command: Schema.String,
      args: Schema.Array(Schema.String),
      env: Schema.Array(Schema.Struct({ name: Schema.String, value: Schema.String })),
    })
  )
);

const decodeOutcome = Schema.decodeUnknownSync(
  Schema.Struct({
    list: Schema.Struct({
      result: Schema.Struct({ tools: Schema.Array(Schema.Struct({ name: Schema.String })) }),
    }),
    call: Schema.Struct({
      result: Schema.Struct({
        content: Schema.Array(Schema.Struct({ text: Schema.String })),
        isError: Schema.optional(Schema.Boolean),
      }),
    }),
  })
);

const sent = (received: ReadonlyArray<Received>, method: string) =>
  received.find((message) => message.method === method)?.params;

test("a session gets the Browser, the Simulator and computer use under Claude's and Codex's names, and a polaris_desktop call reaches agent-desktop through the bridge", async () => {
  const { runner, calls } = fakeRunner({
    "list-apps": ok("list-apps", {
      apps: [{ name: "TextEdit", bundle_id: "com.apple.TextEdit" }],
    }),
  });

  const { fake, session } = await open(
    {
      prompts: [
        { steps: [{ mcp: { server: "polaris_desktop", tool: "list_apps", arguments: {} } }] },
      ],
    },
    { browser, simulator, desktop: await desktopOn(fakeDeps(runner)) }
  );

  const collected = collect(session);
  await Effect.runPromise(
    session.sendTurn({
      turnId: TurnId.make("t-1"),
      prompt: "List the apps",
      attachments: [],
      model: null,
      effort: null,
    })
  );
  await collected.waitFor("TurnEnded");

  const raw = sent(fake.received(), "session/new")?.mcpServers;
  const entries = decodeEntries(raw);

  expect(entries.map((entry) => entry.name)).toEqual([
    "polaris_browser",
    "polaris_simulator",
    "polaris_desktop",
  ]);
  expect(entries[0]).toEqual({
    name: "polaris_browser",
    command: BROWSER.command,
    args: BROWSER.args,
    env: [{ name: "AGENT_BROWSER_CONFIG", value: BROWSER.env.AGENT_BROWSER_CONFIG }],
  });

  // Each loopback URL carries a token: it is in the entry's private file, not its spawn spec.
  expect(JSON.stringify(raw)).not.toContain("127.0.0.1");
  expect(entries[1]?.env).toEqual([]);
  expect(JSON.parse(readFileSync(entries[1]?.args.at(-1) ?? "", "utf8"))).toEqual({
    url: SIMULATOR_URL,
  });

  const outcome = decodeOutcome(sent(fake.received(), "fake/mcp"));

  expect(outcome.list.result.tools.map((tool) => tool.name)).toContain("snapshot");
  expect(outcome.call.result.isError).toBeUndefined();
  expect(outcome.call.result.content[0]?.text).toContain("TextEdit");
  expect(calls.some((args) => args.includes("list-apps"))).toBe(true);
});

test("a Host with no Simulator support and no desktop adds neither server", async () => {
  const { runner } = fakeRunner({});

  const { fake } = await open(
    {},
    {
      simulator: { forSession: () => Effect.succeed(null) },
      desktop: await desktopOn(
        fakeDeps(runner, { host: fakeHost({ state: Effect.succeed(NO_DESKTOP) }) })
      ),
    }
  );

  expect(sent(fake.received(), "session/new")?.mcpServers).toEqual([]);
});
