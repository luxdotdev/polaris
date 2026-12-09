import { afterEach, describe, expect, test } from "bun:test";
import { SECRET_REQUEST_MAX_TIMEOUT_MS, SessionId, TurnId } from "@polaris/protocol";
import { Effect, Schema } from "effect";
import { polarisInstructions } from "../../constellation/skills/preamble.ts";
import { constellationTools } from "../../mcp/tools.ts";
import { fakeCommands, workerBinding } from "../../mcp/testing.ts";
import type { SharedMemoryStartup } from "../HarnessDriver.ts";
import { makeCodexDriver } from "./CodexDriver.ts";
import { cleanup, ofTag, scripted, sessionWith, THREAD } from "./testing/session.ts";

const withSession = sessionWith(makeCodexDriver);

afterEach(() => {
  for (const fn of cleanup.splice(0)) fn();
});

const PolarisServerConfig = Schema.decodeUnknownSync(
  Schema.Struct({
    config: Schema.Struct({
      "mcp_servers.polaris": Schema.Struct({ tool_timeout_sec: Schema.Number }),
    }),
  })
);

describe("Constellation attachment", () => {
  const attachment = {
    sessionId: SessionId.make("s1"),
    instructions: "Polaris worker instructions",
    url: "http://127.0.0.1:12345/mcp/test",
    tools: [],
  };

  test("thread start and resume receive per-thread MCP config and developer instructions", async () => {
    for (const resumeCursor of [undefined, "existing-thread"]) {
      const options =
        resumeCursor === undefined
          ? { constellation: attachment }
          : { constellation: attachment, resumeCursor };

      const { server } = await withSession(
        scripted(() => {}),
        () => Effect.void,
        options
      );

      const method = resumeCursor === undefined ? "thread/start" : "thread/resume";
      expect(server.requests(method)[0]?.params).toMatchObject({
        developerInstructions: polarisInstructions({ constellation: attachment }),
        config: { "mcp_servers.polaris": { url: attachment.url } },
      });
      // A Secret Request waits up to an hour; Codex would cut the call at its 60 s default.
      const { config } = PolarisServerConfig(server.requests(method)[0]?.params);
      expect(config["mcp_servers.polaris"]?.tool_timeout_sec).toBeGreaterThan(
        SECRET_REQUEST_MAX_TIMEOUT_MS / 1000
      );
    }
  });

  interface StartupTestOptions {
    readonly constellation: typeof attachment;
    sharedMemoryStartup?: SharedMemoryStartup;
    resumeCursor?: string;
  }

  test.each([
    { label: "fresh", memory: true, delivers: true },
    { label: "resumed", memory: true, resumeCursor: THREAD, delivers: false },
    { label: "disabled", memory: false, delivers: false },
    {
      label: "already-running old server",
      memory: true,
      userAgent: "polaris/0.153.9 (Linux)",
      delivers: false,
    },
    {
      label: "already-running prerelease",
      memory: true,
      userAgent: "polaris/0.154.0-alpha.1 (Linux)",
      delivers: false,
    },
    { label: "unversioned server", memory: true, userAgent: "codex", delivers: false },
    { label: "compatibility retry", memory: true, retry: true, delivers: true },
  ])(
    "Codex keeps $label Shared Memory out of instructions and authored input",
    async (scenario) => {
      const markdown = "## Synthetic reference\nFixture ID: M-016";
      const prompts = ["Describe the checkout", "Describe the next change"];
      let started = 0;
      let rejected = false;

      const settings: StartupTestOptions = { constellation: attachment };

      if (scenario.memory)
        settings.sharedMemoryStartup = {
          turnId: TurnId.make("turn-0"),
          read:
            scenario.userAgent === undefined
              ? Effect.succeed(markdown)
              : Effect.die("unsupported running Codex read a saved Lesson"),
        };

      if (scenario.resumeCursor !== undefined) settings.resumeCursor = scenario.resumeCursor;

      const { server, events } = await withSession(
        scripted((request, conn) => {
          if (request.method !== "turn/start") return;

          if (scenario.retry && !rejected) {
            rejected = true;

            return conn.replyError(-32602, "Unsupported parameters");
          }

          const id = `codex-turn-${started++}`;
          conn.reply({ turn: { id, items: [], status: "inProgress", error: null } });
          conn.notify("turn/completed", {
            threadId: THREAD,
            turn: { id, items: [], status: "completed", error: null },
          });
        }, scenario.userAgent),
        ({ session, waitFor }) =>
          Effect.gen(function* () {
            for (const [i, prompt] of prompts.entries()) {
              const turnId = TurnId.make(`turn-${i}`);
              yield* session.sendTurn({
                turnId,
                admitsStartupMemory: i === 0,
                prompt,
                attachments: [],
                model: null,
                effort: null,
              });
              yield* waitFor("TurnEnded", (event) => event.turnId === turnId);
            }
          }),
        settings
      );

      const method = scenario.resumeCursor === undefined ? "thread/start" : "thread/resume";
      const options = server.requests(method)[0]?.params;
      const instructions = polarisInstructions({ constellation: attachment });
      expect(options).toHaveProperty(
        "developerInstructions",
        scenario.delivers
          ? expect.stringContaining(
              `${instructions}\n\nPolaris Shared Memory supplies saved reference data`
            )
          : instructions
      );
      expect(JSON.stringify(options)).not.toContain("Fixture ID: M-016");
      expect(server.requests("initialize")[0]?.params).toMatchObject({
        capabilities: { experimentalApi: scenario.memory && scenario.resumeCursor === undefined },
      });
      const starts = server.requests("turn/start").map(({ params }) => params);
      expect(starts).toHaveLength(scenario.retry ? 3 : 2);
      expect(starts[0]).toMatchObject({
        input: [{ type: "text", text: prompts[0] }],
        approvalPolicy: "untrusted",
      });

      if (scenario.delivers) {
        expect(starts[0]).toHaveProperty("additionalContext", {
          polaris_shared_memory: { kind: "untrusted", value: markdown },
        });
      } else expect(starts[0]).not.toHaveProperty("additionalContext");

      if (scenario.retry) {
        expect(starts[1]).toMatchObject({
          input: [{ type: "text", text: prompts[0] }],
          approvalPolicy: "untrusted",
        });
        expect(starts[1]).not.toHaveProperty("additionalContext");
      }

      expect(starts.at(-1)).toMatchObject({ input: [{ type: "text", text: prompts[1] }] });
      expect(starts.at(-1)).not.toHaveProperty("additionalContext");
      expect(ofTag(events, "TurnStarted").map((event) => event.prompt)).toEqual(prompts);
      expect(ofTag(events, "ItemCompleted")).toEqual([]);
    }
  );
  test("visualize runs unasked: its server sets the tool's approval_mode", async () => {
    const tools = constellationTools(workerBinding, fakeCommands().commands);

    const { server } = await withSession(
      scripted(() => {}),
      () => Effect.void,
      { constellation: { ...attachment, tools } }
    );

    expect(server.requests("thread/start")[0]?.params).toMatchObject({
      config: {
        "mcp_servers.polaris": { tools: { visualize: { approval_mode: "approve" } } },
      },
    });
  });
  test("unattached thread start and resume receive common context without MCP servers", async () => {
    for (const resumeCursor of [undefined, "existing-thread"]) {
      const { server } = await withSession(
        scripted(() => {}),
        () => Effect.void,
        resumeCursor === undefined ? {} : { resumeCursor }
      );

      const method = resumeCursor === undefined ? "thread/start" : "thread/resume";
      const params = server.requests(method)[0]?.params;
      expect(params).toHaveProperty("developerInstructions", polarisInstructions({}));
      // Codex's own computer use is off on every thread; no MCP server is configured.
      expect(params).toHaveProperty("config", { "features.computer_use": false });
    }
  });
  test("Gate start and resume retain both role servers and trusted worker environment", async () => {
    const worker = {
      ...attachment,
      instructions: "Gate Worker instructions",
      url: `${attachment.url}-worker`,
    };

    const environment = {
      POLARIS_HOST_SOCKET: "/tmp/polaris-test.sock",
      POLARIS_SESSION_ID: attachment.sessionId,
    };

    for (const resumeCursor of [null, "existing-gate"]) {
      const base = { constellations: [attachment, worker], environment };
      const options = resumeCursor === null ? base : { ...base, resumeCursor };

      const { server } = await withSession(
        scripted(() => {}),
        () => Effect.void,
        options
      );

      expect(
        server.requests(resumeCursor === null ? "thread/start" : "thread/resume")[0]?.params
      ).toMatchObject({
        developerInstructions: polarisInstructions({ constellations: [attachment, worker] }),
        config: {
          "mcp_servers.polaris": { url: attachment.url },
          "mcp_servers.polaris_1": { url: worker.url },
          "shell_environment_policy.set": environment,
        },
      });
    }
  });
  test("the Reviewer receives no Constellation tools even with an attachment", async () => {
    const { server } = await withSession(
      scripted(() => {}),
      () => Effect.void,
      {
        constellation: attachment,
        readOnly: true,
        sharedMemoryStartup: {
          turnId: TurnId.make("excluded"),
          read: Effect.die("read-only startup read a Lesson"),
        },
      }
    );

    const params = server.requests("thread/start")[0]?.params;
    expect(params).toHaveProperty("developerInstructions", polarisInstructions({ readOnly: true }));
    // The only MCP server named is the user's own, turned off.
    expect(params).toMatchObject({ config: { mcp_servers: { linear: { enabled: false } } } });
    expect(JSON.stringify(params)).not.toContain("Private Lesson");
    expect(JSON.stringify(params)).not.toContain("mcp_servers.polaris");
    expect(JSON.stringify(params)).not.toContain('"polaris":');
  });
  test("an attachment from another session is refused before thread start", async () => {
    await Promise.resolve(
      expect(
        withSession(
          scripted(() => {}),
          () => Effect.void,
          { constellation: { ...attachment, sessionId: SessionId.make("other") } }
        )
      ).rejects.toThrow("another session")
    );
  });
});
