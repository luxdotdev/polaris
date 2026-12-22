import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { harnessEntry, SessionId, TurnId } from "@polaris/protocol";
import { Effect, Schema, Stream } from "effect";
import { HarnessEvent } from "../HarnessDriver.ts";
import { SimulatorMcp } from "../../simulator/service.ts";
import { BrowserMcp } from "../browser/index.ts";
import { DesktopMcp } from "../desktop/service.ts";
import { makeAcpDriver } from "./AcpDriver.ts";
import { ACP_HARNESSES, MUSE } from "./harnesses.ts";
import { musePreApprovalServers } from "./museMcp.ts";
import { fakeBinary } from "./testing/harness.ts";
import { scratchMuseConfig } from "./testing/museTrust.ts";

const trustedFake = (scenario: Parameters<typeof fakeBinary>[0]) => {
  const fake = fakeBinary(scenario);
  const config = scratchMuseConfig(fake.dir);
  config.trust(fake.dir);

  return {
    ...fake,
    remove: () => {
      config.restore();
      fake.remove();
    },
  };
};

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
  const fake = trustedFake({});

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
  const fake = trustedFake({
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

test.each(["refuseConfigValue", "staleConfigValue"] as const)(
  "Muse stops a working turn when a switch from full access to auto is unconfirmed (%s)",
  async (response) => {
    const fake = trustedFake({
      setup: { configOptions: [{ ...modeConfig, currentValue: "allowAll" }] },
      [response]: "onRequest",
      prompts: [{ steps: [{ waitForCancel: true }] }],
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

            yield* session.sendTurn({
              turnId: TurnId.make("working-in-full-access"),
              prompt: "Wait for the test",
              attachments: [],
              model: null,
              effort: null,
            });
            yield* Stream.runHead(
              session.events.pipe(Stream.filter(HarnessEvent.$is("TurnStarted")))
            );
            const refused = yield* Effect.flip(session.setPermissionMode("auto"));

            if (response === "staleConfigValue")
              expect(refused.message).toBe("Muse Code did not apply the auto permission mode");

            const exited = yield* Stream.runHead(
              session.events.pipe(Stream.filter(HarnessEvent.$is("Exited")))
            );

            expect(exited).toMatchObject({
              value: { error: "Muse Code did not confirm auto. Polaris stopped the turn." },
            });
          })
        ).pipe(Effect.timeout("15 seconds"))
      );
    } finally {
      fake.remove();
    }
  },
  20_000
);

// Muse ships for macOS and Linux only: a Windows .cmd shim refuses its -c JSON argv.
const posixOnly = process.platform === "win32" ? test.skip : test;

posixOnly(
  "Muse gives each session its own ACP process and selects modes and the exact model option",
  async () => {
    const fake = trustedFake({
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

            yield* session.setPermissionMode("full-access");

            const second = yield* driver.open({
              ...options,
              sessionId: SessionId.make("second-muse-test"),
              cwd: fake.dir,
              permissionMode: "auto",
            });

            for (const [i, working] of [session, second].entries()) {
              yield* working.sendTurn({
                turnId: TurnId.make(`working-${i}`),
                prompt: `Turn ${i}`,
                attachments: [],
                model: null,
                effort: null,
              });

              const ended = yield* Stream.runHead(
                working.events.pipe(Stream.filter(HarnessEvent.$is("TurnEnded")))
              );

              expect(ended).toMatchObject({ value: { status: "completed" } });
            }

            const seen = fake.received();
            const spawns = seen.filter(({ method }) => method === "fake/spawn");
            expect(spawns).toHaveLength(3);
            expect(new Set(spawns.map(({ params }) => params?.pid)).size).toBe(3);
            const [listing, working] = spawns.map(({ params }) => params?.argv);
            expect(listing).toEqual(["acp"]);
            expect(
              seen
                .filter(({ method }) => method === "session/new")
                .map(({ params }) => params?.mcpServers)
            ).toEqual([[], [], []]);
            expect(
              seen
                .filter(({ method }) => method === "session/set_config_option")
                .map(({ params }) => [params?.configId, params?.value])
            ).toEqual([
              ["mode", "onRequest"],
              ["model", "next"],
              ["mode", "allowAll"],
              ["mode", "onRequest"],
            ]);

            const argv = Schema.decodeUnknownSync(Schema.Array(Schema.String))(working);
            expect(argv.slice(0, 2)).toEqual(["acp", "--trust-workspace"]);
            expect(argv.join(" ")).not.toContain("127.0.0.1");
            expect(argv.join(" ")).not.toContain("/private path/config.json");
            expect(argv.join(" ")).not.toContain("POLARIS_ACP_MCP_");

            const browserArgs = serverArgs(argv, "polaris_browser");
            const launchFile = browserArgs.at(-1) ?? "";
            expect(browserArgs.at(-2)).toBe("mcp-gateway");
            expect(statSync(launchFile).mode & 0o777).toBe(0o600);
            expect(JSON.parse(readFileSync(launchFile, "utf8"))).toEqual({
              name: "polaris_browser",
              backends: [
                {
                  name: "polaris_browser",
                  command: "/browser path",
                  args: ["mcp"],
                  env: { AGENT_BROWSER_CONFIG: "/private path/config.json" },
                },
              ],
            });

            for (const [name, url] of Object.entries(urls)) {
              const args = serverArgs(argv, name);
              expect(args.at(-2)).toBe("mcp-bridge");
              expect(readFileSync(args.at(-1) ?? "", "utf8")).toBe(`${JSON.stringify({ url })}\n`);
            }
          })
        )
      );
    } finally {
      fake.remove();
    }
  }
);

const serverArgs = (argv: ReadonlyArray<string>, name: string) => {
  const prefix = `mcpServers.${name}.args=`;
  const override = argv.find((arg) => arg.startsWith(prefix));

  return Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Array(Schema.String)))(
    override?.slice(prefix.length)
  );
};

test.each(["polaris-desktop", "polaris_desktop_", "polaris_desktop"])(
  "Muse does not pre-approve a flattened name shared with user server %s",
  async (userServer) => {
    const fake = fakeBinary({});
    const previous = process.env.XDG_CONFIG_HOME;
    process.env.XDG_CONFIG_HOME = fake.dir;

    try {
      mkdirSync(join(fake.dir, "muse"));
      writeFileSync(
        join(fake.dir, "muse", "settings.json"),
        JSON.stringify({
          mcpServers: { [userServer]: { command: "fixture" } },
        })
      );

      const eligible = await Effect.runPromise(
        musePreApprovalServers(["polaris", "polaris_desktop"])
      );

      const preApproved = (name: string) =>
        MUSE.preApproved?.({ toolCallId: "call", name, kind: "other" }, eligible);

      expect(preApproved("mcp__polaris_desktop__snapshot")).toBe(false);
      expect(preApproved("mcp__polaris__visualize")).toBe(true);
    } finally {
      if (previous === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = previous;
      fake.remove();
    }
  }
);

test.each([
  ["mcp__polaris_desktop__snapshot", "other", true],
  ["mcp__polaris__visualize", "other", true],
  ["mcp__polaris_1__verdict", "other", true],
  ["mcp__polaris_2__verdict", "other", false],
  ["mcp__polaris__progress", "other", false],
  ["mcp__polaris_browser__search", "other", true],
  ["mcp__polaris_browser__describe", "other", true],
  ["mcp__polaris_browser__call", "other", false],
  ["mcp__polaris_browser__visualize", "other", false],
  ["mcp__polaris_desktop__snapshot", "execute", false],
  ["mcp__polaris__visualize", undefined, false],
  ["mcp__polaris_desktop__snapshot__extra", "other", false],
  ["mcp__polaris_desktop___snapshot", "other", false],
  ["mcp_polaris_visualize", "other", false],
] as const)("Muse pre-approval for %s (kind %s)", (name, kind, expected) => {
  const injected = new Set(["polaris", "polaris_1", "polaris_desktop", "polaris_browser"]);
  expect(MUSE.preApproved?.({ toolCallId: "id", name, kind }, injected)).toBe(expected);
  expect(MUSE.preApproved?.({ toolCallId: "id", name, kind }, new Set())).toBe(false);
});
