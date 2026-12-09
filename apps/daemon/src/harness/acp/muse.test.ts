import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { harnessEntry, SessionId, TurnId } from "@polaris/protocol";
import { Effect, Schema } from "effect";
import { SimulatorMcp } from "../../simulator/service.ts";
import { BrowserMcp } from "../browser/index.ts";
import { DesktopMcp } from "../desktop/service.ts";
import { makeAcpDriver } from "./AcpDriver.ts";
import { ACP_HARNESSES, MUSE, museMcpLaunch } from "./harnesses.ts";
import { fakeBinary } from "./testing/harness.ts";

const sessionId = SessionId.make("muse-test");

const options = { sessionId, resumeCursor: null, model: null, effort: null };

const urls = {
  polaris: "http://127.0.0.1:9/private-polaris-token",
  polaris_1: "http://127.0.0.1:9/private-polaris-second-token",
  polaris_simulator: "http://127.0.0.1:9/private-simulator-token",
  polaris_desktop: "http://127.0.0.1:9/private-desktop-token",
};

const modelChoice = (value: string) => ({ value, name: value });

const modeConfig = {
  id: "mode",
  category: "mode",
  name: "Mode",
  type: "select",
  currentValue: "promptUnmatched",
  options: ["promptUnmatched", "onRequest", "allowAll"].map(modelChoice),
};

const modelConfig = (id: string, currentValue: string, next: string) => ({
  id,
  category: "model",
  name: id,
  type: "select",
  currentValue,
  options: [currentValue, next].map(modelChoice),
});

test("Muse is registered and refuses unsupported modes before starting any process", async () => {
  expect(harnessEntry("muse")).toMatchObject({ name: "Muse Code", capability: "harness.muse" });
  expect(ACP_HARNESSES.find((harness) => harness.kind === "muse")).toBe(MUSE);
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const driver = yield* makeAcpDriver({ harness: MUSE, binaryPath: () => null });

        for (const permissionMode of ["supervised", "auto-edits", "plan"] as const) {
          const result = yield* Effect.flip(driver.open({ ...options, cwd: ".", permissionMode }));
          expect(result.message).toMatch(/^Muse Code .* Pick auto or full access\.$/);
        }
      })
    )
  );
});

test("Muse refuses a session whose ACP server cannot set its permission mode", async () => {
  const fake = fakeBinary({});

  try {
    const error = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const driver = yield* makeAcpDriver({ harness: MUSE, binaryPath: () => fake.binary });

          return yield* Effect.flip(
            driver.open({ ...options, cwd: fake.dir, permissionMode: "auto" })
          );
        })
      )
    );

    expect(error.message).toBe("Muse Code did not offer the auto permission mode");
  } finally {
    fake.remove();
  }
});

test("Muse does not send a Turn after it fails to leave full access", async () => {
  const fake = fakeBinary({
    setup: { configOptions: [{ ...modeConfig, currentValue: "allowAll" }] },
    refuseConfigValue: "onRequest",
  });

  try {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const driver = yield* makeAcpDriver({ harness: MUSE, binaryPath: () => fake.binary });

          const session = yield* driver.open({
            ...options,
            cwd: fake.dir,
            permissionMode: "full-access",
          });

          const error = yield* Effect.flip(session.setPermissionMode?.("auto") ?? Effect.void);
          expect(error.message).toBe("Muse Code rejected mode = onRequest");
          yield* Effect.flip(
            session.sendTurn({
              turnId: TurnId.make("refused-mode"),
              prompt: "Do not deliver",
              attachments: [],
              model: null,
              effort: null,
            })
          );
        })
      )
    );
    expect(fake.methods()).not.toContain("session/prompt");
  } finally {
    fake.remove();
  }
});

test("Muse gives each session its own ACP process and selects modes and the exact model option", async () => {
  const fake = fakeBinary({
    oneSessionPerConnection: true,
    setup: {
      configOptions: [
        modeConfig,
        modelConfig("other_model", "other", "next"),
        modelConfig("model", "default", "next"),
      ],
    },
  });

  const attach = (url: string) => ({
    sessionId,
    url,
    instructions: "",
    tools: [],
    role: "Plain" as const,
  });

  const browser = BrowserMcp.of({
    forSession: () =>
      Effect.succeed({
        command: "/browser path",
        args: ["mcp"],
        env: { AGENT_BROWSER_CONFIG: "/private path/config.json" },
      }),
  });

  const simulator = SimulatorMcp.of({
    forSession: () =>
      Effect.succeed({
        url: urls.polaris_simulator,
        tools: [],
        call: async () => ({ content: [] }),
      }),
  });

  const desktop = DesktopMcp.of({
    bindRequests: () => Effect.void,
    forSession: () =>
      Effect.succeed({
        url: Effect.succeed(urls.polaris_desktop),
        tools: [],
        instructions: "",
        callSeconds: 60,
      }),
  });

  try {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const driver = yield* makeAcpDriver({
            harness: MUSE,
            binaryPath: () => fake.binary,
            listCwd: fake.dir,
            bridgeDir: join(fake.dir, "bridge"),
            browser,
            simulator,
            desktop,
          });

          const models = yield* driver.listModels ?? Effect.succeed([]);
          expect(models.map((model) => model.id)).toEqual(["default", "next"]);

          const session = yield* driver.open({
            ...options,
            cwd: fake.dir,
            permissionMode: "auto",
            model: "next",
            constellations: [attach(urls.polaris), attach(urls.polaris_1)],
          });

          yield* session.setPermissionMode?.("full-access") ?? Effect.void;

          const seen = fake.received();
          const spawns = seen.filter(({ method }) => method === "fake/spawn");
          expect(spawns).toHaveLength(2);
          const [listing, working] = spawns.map(({ params }) => params?.argv);
          expect(listing).toEqual(["acp", "--trust-workspace"]);
          expect(
            seen
              .filter(({ method }) => method === "session/new")
              .map(({ params }) => params?.mcpServers)
          ).toEqual([[], []]);
          expect(
            seen
              .filter(({ method }) => method === "session/set_config_option")
              .map(({ params }) => [params?.configId, params?.value])
          ).toEqual([
            ["mode", "onRequest"],
            ["model", "next"],
            ["mode", "allowAll"],
          ]);

          // cmd.exe rewrites quoting in the test's .cmd shim, not in Muse's native argv.
          if (process.platform === "win32") return;
          const argv = Schema.decodeUnknownSync(Schema.Array(Schema.String))(working);
          expect(argv.slice(0, 2)).toEqual(["acp", "--trust-workspace"]);
          expect(argv.join(" ")).not.toContain("127.0.0.1");
          expect(argv).toContain('mcpServers.polaris_browser.command="/browser path"');
          expect(argv).toContain('mcpServers.polaris_browser.args=["mcp"]');
          expect(argv).toContain(
            'mcpServers.polaris_browser.env.AGENT_BROWSER_CONFIG="${POLARIS_ACP_MCP_2_0}"'
          );

          for (const [name, url] of Object.entries(urls)) {
            const prefix = `mcpServers.${name}.args=`;
            const override = argv.find((arg) => arg.startsWith(prefix));

            const args = Schema.decodeUnknownSync(
              Schema.fromJsonString(Schema.Array(Schema.String))
            )(override?.slice(prefix.length));

            expect(args.at(-2)).toBe("mcp-bridge");
            expect(readFileSync(args.at(-1) ?? "", "utf8")).toBe(`${JSON.stringify({ url })}\n`);
          }
        })
      )
    );
  } finally {
    fake.remove();
  }
});

test("Muse encodes browser env without its value on argv", () => {
  const value = "secret env canary";

  const { args, env } = museMcpLaunch([
    {
      name: "polaris_browser",
      command: "/browser path",
      args: ['with "quotes"'],
      env: [{ name: "TEST", value }],
    },
  ]);

  expect(args).toEqual([
    "-c",
    'mcpServers.polaris_browser.command="/browser path"',
    "-c",
    `mcpServers.polaris_browser.args=${JSON.stringify(['with "quotes"'])}`,
    "-c",
    'mcpServers.polaris_browser.env.TEST="${POLARIS_ACP_MCP_0_0}"',
  ]);
  expect(env.POLARIS_ACP_MCP_0_0).toBe(value);
});

test.each([
  ["mcp__polaris_desktop__snapshot", "other", true],
  ["mcp__polaris__visualize", "other", true],
  ["mcp__polaris_1__verdict", "other", true],
  ["mcp__polaris_2__verdict", "other", false],
  ["mcp__polaris__progress", "other", false],
  ["mcp__polaris_browser__visualize", "other", false],
  ["mcp__polaris_desktop__snapshot", "execute", false],
  ["mcp__polaris__visualize", undefined, false],
  ["mcp__polaris_desktop__snapshot__extra", "other", false],
  ["mcp_polaris_visualize", "other", false],
] as const)("Muse pre-approval for %s (kind %s)", (name, kind, expected) => {
  const injected = new Set(["polaris", "polaris_1", "polaris_desktop", "polaris_browser"]);
  expect(MUSE.preApproved?.({ toolCallId: "id", name, kind }, injected)).toBe(expected);
  expect(MUSE.preApproved?.({ toolCallId: "id", name, kind }, new Set())).toBe(false);
});
