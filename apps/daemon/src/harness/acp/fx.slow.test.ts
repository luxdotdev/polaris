/** Live smoke, opt in with POLARIS_E2E_FX=1 on a Host with a signed-in fx. */
import { expect, test } from "bun:test";
import { join } from "node:path";
import { ApprovalDecision, SessionId, TurnId, TurnItem } from "@polaris/protocol";
import { Effect, Schema, Stream } from "effect";
import { HarnessEvent } from "../HarnessDriver.ts";
import { harnessBinary } from "../availability/probe.ts";
import { DesktopMcp } from "../desktop/service.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { makeAcpDriver } from "./AcpDriver.ts";
import { polarisInstructions } from "../../constellation/skills/preamble.ts";
import { COPILOT, FX } from "./harnesses.ts";
import { collect, fakeBinary } from "./testing/harness.ts";

const promptText = Schema.decodeUnknownSync(
  Schema.Array(Schema.Struct({ type: Schema.Literal("text"), text: Schema.String }))
);

test.each([
  ["fresh fx", FX, null],
  ["resumed fx", FX, "saved-acp-session"],
  ["fresh Copilot", COPILOT, null],
] as const)(
  "ACP does not embed Shared Memory in the authored message: %s",
  async (_name, harness, resumeCursor) => {
    const fake = fakeBinary({
      initialize: {
        protocolVersion: 1,
        agentCapabilities: { sessionCapabilities: { resume: {} } },
      },
    });

    const markdown = "## Synthetic reference\nFixture ID: M-016";
    const prompts = ["Run the check", "Continue"] as const;

    try {
      const started = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const driver = yield* makeAcpDriver({ harness, binaryPath: () => fake.binary });

            const session = yield* driver.open({
              sessionId: SessionId.make("startup-memory"),
              cwd: fake.dir,
              permissionMode: "supervised",
              model: null,
              effort: null,
              resumeCursor,
              sharedMemoryStartup: {
                turnId: TurnId.make("memory-0"),
                read: Effect.succeed(markdown),
              },
            });

            const { events, waitFor } = collect(session);

            for (const [i, prompt] of prompts.entries()) {
              yield* session.sendTurn({
                turnId: TurnId.make(`memory-${i}`),
                prompt,
                attachments: [],
                model: null,
                effort: null,
              });
              yield* Effect.promise(() => waitFor("TurnEnded", i + 1));
            }

            return events.filter(HarnessEvent.$is("TurnStarted")).map((event) => event.prompt);
          })
        ).pipe(Effect.timeout("4 seconds"))
      );

      if (resumeCursor !== null) expect(fake.methods()).toContain("session/resume");

      const actual = fake
        .received()
        .flatMap((message) =>
          message.method === "session/prompt" ? [promptText(message.params?.prompt)] : []
        );

      expect(actual).toHaveLength(2);
      const [first, second] = actual;

      expect(first).toEqual([
        { type: "text", text: polarisInstructions({}) },
        { type: "text", text: prompts[0] },
      ]);
      expect(JSON.stringify(fake.received())).not.toContain("Fixture ID: M-016");
      expect(second).toEqual([{ type: "text", text: prompts[1] }]);
      expect(started).toEqual([...prompts]);
    } finally {
      fake.remove();
    }
  }
);

const binary = harnessBinary("fx", process.env);

test("a repeated unannounced fx permission request still requires user approval after denial", async () => {
  const permission = {
    toolCall: {
      toolCallId: "call",
      name: "mcp_polaris_desktop_snapshot",
      kind: "other",
      _meta: { fx: { toolCall: { mcp: { server: "polaris_desktop", tool: "snapshot" } } } },
    },
    options: [
      { optionId: "allow", name: "Allow", kind: "allow_once" },
      { optionId: "deny", name: "Deny", kind: "reject_once" },
    ],
  };

  const fake = fakeBinary({ prompts: [{ steps: [{ permission }, { permission }] }] });

  const desktop = DesktopMcp.of({
    forSession: () =>
      Effect.succeed({
        tools: [],
        instructions: "",
        callSeconds: 60,
        url: Effect.succeed("http://127.0.0.1:9/desktop"),
      }),
    bindRequests: () => Effect.void,
  });

  try {
    const events = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const driver = yield* makeAcpDriver({
            harness: FX,
            binaryPath: () => fake.binary,
            bridgeDir: join(fake.dir, "bridge"),
            desktop,
          });

          const session = yield* driver.open({
            sessionId: SessionId.make("fx-repeat"),
            cwd: fake.dir,
            permissionMode: "supervised",
            model: null,
            effort: null,
            resumeCursor: null,
          });

          yield* session.sendTurn({
            turnId: TurnId.make("fx-repeat-turn"),
            prompt: "Check tool permissions",
            attachments: [],
            model: null,
            effort: null,
          });

          return yield* session.events.pipe(
            Stream.tap((event) =>
              HarnessEvent.$is("ApprovalRequested")(event)
                ? session.respond(
                    event.requestId,
                    ApprovalDecision.cases.Deny.make({ reason: null })
                  )
                : Effect.void
            ),
            Stream.takeUntil(HarnessEvent.$is("TurnEnded")),
            Stream.runCollect
          );
        })
      ).pipe(Effect.timeout("4 seconds"))
    );

    expect(events.filter(HarnessEvent.$is("ApprovalRequested"))).toHaveLength(2);
    expect(fake.received().find((message) => message.id === 1001)?.result).toEqual({
      outcome: { outcome: "selected", optionId: "deny" },
    });
  } finally {
    fake.remove();
  }
});

test("a supervised fx Worker asks Polaris before an inherited profile MCP call", async () => {
  const toolCall = {
    toolCallId: "profile-call",
    name: "mcp_fixture_lookup",
    title: "mcp_fixture_lookup",
    kind: "other",
  };

  const fake = fakeBinary({
    oneSessionPerConnection: true,
    prompts: [
      {
        steps: [
          {
            update: {
              sessionUpdate: "tool_call",
              ...toolCall,
              status: "pending",
              _meta: { fx: { toolCall: { mcp: { server: "fixture", tool: "lookup" } } } },
            },
          },
          {
            permission: {
              toolCall,
              options: [
                { optionId: "allow", name: "Allow", kind: "allow_once" },
                { optionId: "deny", name: "Deny", kind: "reject_once" },
              ],
            },
          },
        ],
      },
    ],
  });

  try {
    const events = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const sessionId = SessionId.make("fx-profile-worker");

          const driver = yield* makeAcpDriver({
            harness: FX,
            binaryPath: () => fake.binary,
            bridgeDir: join(fake.dir, "bridge"),
          });

          const session = yield* driver.open({
            sessionId,
            cwd: fake.dir,
            permissionMode: "supervised",
            model: null,
            effort: null,
            resumeCursor: null,
            constellation: {
              sessionId,
              url: "http://127.0.0.1:9/worker",
              instructions: "",
              tools: [],
              role: "Worker",
            },
          });

          yield* session.sendTurn({
            turnId: TurnId.make("fx-profile-turn"),
            prompt: "Look up a fixture",
            attachments: [],
            model: null,
            effort: null,
          });

          return yield* session.events.pipe(
            Stream.tap((event) =>
              HarnessEvent.$is("ApprovalRequested")(event)
                ? session.respond(
                    event.requestId,
                    ApprovalDecision.cases.Deny.make({ reason: null })
                  )
                : Effect.void
            ),
            Stream.takeUntil(HarnessEvent.$is("TurnEnded")),
            Stream.runCollect
          );
        })
      ).pipe(Effect.timeout("4 seconds"))
    );

    const received = fake.received();
    expect(received.find((message) => message.method === "fake/spawn")?.params?.argv).toEqual([
      "acp",
      "--permission-mode",
      "ask",
    ]);
    expect(received.find((message) => message.method === "session/new")?.params?._meta).toEqual({
      fx: { profileMcpServers: true },
    });
    expect(events.filter(HarnessEvent.$is("ApprovalRequested"))).toMatchObject([
      { kind: "tool", title: "mcp_fixture_lookup" },
    ]);
    expect(received.find((message) => message.id === 1000)?.result).toEqual({
      outcome: { outcome: "selected", optionId: "deny" },
    });
  } finally {
    fake.remove();
  }
});

test("fx startup reports the credential setup step on a credential storage refusal", async () => {
  const fake = fakeBinary({
    initializeError: { code: -32600, message: "Saved credential storage is unavailable." },
  });

  try {
    const error = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const driver = yield* makeAcpDriver({ harness: FX, binaryPath: () => fake.binary });

          return yield* Effect.flip(
            driver.open({
              sessionId: SessionId.make("fx-refused"),
              cwd: fake.dir,
              permissionMode: "supervised",
              model: null,
              effort: null,
              resumeCursor: null,
            })
          );
        })
      )
    );

    expect(error.message).toContain("Run fx login on this host");
  } finally {
    fake.remove();
  }
});

test.each([
  { method: "session/resume", agentCapabilities: { sessionCapabilities: { resume: {} } } },
  { method: "session/load", agentCapabilities: { loadSession: true } },
])(
  "a reopened fx worker retains profile MCP servers through $method",
  async ({ method, agentCapabilities }) => {
    const fake = fakeBinary({ initialize: { protocolVersion: 1, agentCapabilities } });
    const sessionId = SessionId.make("fx-reopened-worker");

    try {
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const driver = yield* makeAcpDriver({
              harness: FX,
              binaryPath: () => fake.binary,
              bridgeDir: join(fake.dir, "bridge"),
            });

            yield* driver.open({
              sessionId,
              cwd: fake.dir,
              permissionMode: "auto",
              model: null,
              effort: null,
              resumeCursor: "saved-session",
              constellation: {
                sessionId,
                url: "http://127.0.0.1:9/worker",
                instructions: "",
                tools: [],
                role: "Worker",
              },
            });
          })
        )
      );

      expect(fake.received().find((message) => message.method === method)?.params).toMatchObject({
        sessionId: "saved-session",
        _meta: { fx: { profileMcpServers: true } },
        mcpServers: [{ name: "polaris", env: [] }],
      });
    } finally {
      fake.remove();
    }
  }
);

test.skipIf(process.env.POLARIS_E2E_FX !== "1" || binary === null)(
  "signed-in fx lists Models and runs a supervised Turn",
  async () => {
    const cwd = newTempDir("polaris-fx-e2e-", { short: true });

    try {
      const { probe, events } = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const driver = yield* makeAcpDriver({
              harness: FX,
              binaryPath: () => binary,
              listCwd: cwd,
              bridgeDir: join(cwd, "bridge"),
            });

            const probe = yield* driver.probe;

            if (driver.listModels === undefined) throw new Error("fx cannot list Models");
            const models = yield* driver.listModels;
            const model = models.find((candidate) => candidate.isDefault)?.id;

            if (model === undefined) throw new Error("fx did not list a default Model");

            const session = yield* driver.open({
              sessionId: SessionId.make("fx-smoke"),
              cwd,
              permissionMode: "supervised",
              model,
              effort: null,
              resumeCursor: null,
            });

            yield* session.sendTurn({
              turnId: TurnId.make("fx-smoke-turn"),
              prompt: "Reply with the single word pong. Do not call tools.",
              attachments: [],
              model,
              effort: null,
            });

            const events = yield* session.events.pipe(
              Stream.takeUntil(HarnessEvent.$is("TurnEnded")),
              Stream.runCollect
            );

            return { probe, events };
          })
        ).pipe(Effect.timeout("90 seconds"))
      );

      expect(probe.available).toBe(true);
      expect(events.find(HarnessEvent.$is("TurnEnded"))).toMatchObject({ status: "completed" });

      const replies = events
        .filter(HarnessEvent.$is("ItemCompleted"))
        .map((event) => event.item)
        .filter(TurnItem.guards.AssistantMessage);

      expect(replies.at(-1)?.text.trim().toLowerCase()).toMatch(/^pong[.!]?$/);
    } finally {
      removeTempDir(cwd);
    }
  },
  100_000
);
