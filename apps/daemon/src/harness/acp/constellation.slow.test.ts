import { afterEach, expect, test } from "bun:test";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { TurnId } from "@polaris/protocol";
import { Effect, Exit, Layer, Schema, Scope } from "effect";
import { polarisInstructions } from "../../constellation/skills/preamble.ts";
import type { McpBinding } from "../../mcp/binding.ts";
import { mcpHttp } from "../../mcp/http.ts";
import { WORKER_TOOL_NAMES, fakeCommands, workerBinding } from "../../mcp/testing.ts";
import { McpTokens } from "../../mcp/tokens.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { attachConstellation, type ConstellationAttachment } from "../constellation/attachment.ts";
import type { HarnessSession } from "../HarnessDriver.ts";
import { makeAcpDriver } from "./AcpDriver.ts";
import { COPILOT } from "./harnesses.ts";
import type { Scenario } from "./testing/fakeAgent.ts";
import { collect, fakeBinary, type Received } from "./testing/harness.ts";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A real loopback MCP endpoint whose Constellation commands are recorded. */
const endpoint = async () => {
  const root = newTempDir("polaris-acp-mcp-", { short: true });
  const scope = Effect.runSync(Scope.make());
  const fake = fakeCommands();
  const tokens = McpTokens.layer(join(root, "tokens.sqlite"));
  const context = await Effect.runPromise(Layer.buildWithScope(tokens, scope));

  const provide = <A, E>(effect: Effect.Effect<A, E, McpTokens | Scope.Scope>) =>
    Effect.runPromise(effect.pipe(Effect.provide(context), Scope.provide(scope)));

  const { origin } = await provide(mcpHttp(fake.commands));

  cleanups.push(async () => {
    await Effect.runPromise(Scope.close(scope, Exit.void));
    removeTempDir(root);
  });

  return {
    calls: fake.calls,
    attach: (binding: McpBinding) => provide(attachConstellation(binding, origin, fake.commands)),
  };
};

const open = async (
  scenario: Scenario,
  attachment: ConstellationAttachment,
  resumeCursor: string | null = null
) => {
  const fake = fakeBinary(scenario);
  const scope = Effect.runSync(Scope.make());
  const sessionScope = Effect.runSync(Scope.make());
  const bridgeDir = join(fake.dir, "bridge");

  cleanups.push(async () => {
    await Effect.runPromise(Scope.close(sessionScope, Exit.void));
    await Effect.runPromise(Scope.close(scope, Exit.void));
    fake.remove();
  });

  const driver = await Effect.runPromise(
    Scope.provide(
      makeAcpDriver({
        harness: COPILOT,
        binaryPath: () => fake.binary,
        listCwd: fake.dir,
        bridgeDir,
      }),
      scope
    )
  );

  const session = await Effect.runPromise(
    Scope.provide(
      driver.open({
        sessionId: attachment.sessionId,
        cwd: fake.dir,
        permissionMode: "supervised",
        model: null,
        effort: null,
        resumeCursor,
        constellations: [attachment],
      }),
      sessionScope
    )
  );

  return {
    fake,
    session,
    bridgeDir,
    close: () => Effect.runPromise(Scope.close(sessionScope, Exit.void)),
  };
};

/** What the fake agent's `mcp` step logged: its `tools/list` and `tools/call` answers. */
const decodeOutcome = Schema.decodeUnknownSync(
  Schema.Struct({
    list: Schema.Struct({
      result: Schema.Struct({ tools: Schema.Array(Schema.Struct({ name: Schema.String })) }),
    }),
    call: Schema.Struct({
      result: Schema.Struct({ content: Schema.Array(Schema.Struct({ text: Schema.String })) }),
    }),
  })
);

/** The spawn spec an agent is handed for a stdio MCP server. */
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

const sent = (received: ReadonlyArray<Received>, method: string) =>
  received.find((message) => message.method === method)?.params;

const tokenOf = (attachment: ConstellationAttachment) =>
  new URL(attachment.url).pathname.split("/").at(-1) ?? "";

const firstTurn = async (session: HarnessSession) => {
  const collected = collect(session);
  await Effect.runPromise(
    session.sendTurn({
      turnId: TurnId.make("t-1"),
      prompt: "Do the assignment",
      attachments: [],
      model: null,
      effort: null,
    })
  );
  await collected.waitFor("TurnEnded");
};

test("a stdio-only agent gets a worker's tools through the bridge: the spawn spec names a private file, never the token, and progress reaches the Constellation", async () => {
  const mcp = await endpoint();
  const attachment = await mcp.attach(workerBinding);

  // No `mcpCapabilities`: stdio is all the agent takes.
  const { fake, session, bridgeDir, close } = await open(
    { prompts: [{ steps: [{ mcp: { tool: "progress", arguments: { note: "Checks passed" } } }] }] },
    attachment
  );

  await firstTurn(session);

  const raw = sent(fake.received(), "session/new")?.mcpServers;
  const [entry, ...others] = decodeEntries(raw);
  const file = entry?.args.at(-1) ?? "";

  expect(others).toEqual([]);
  expect(entry).toMatchObject({ name: "polaris", env: [] });
  expect(entry?.args.slice(-2)).toEqual(["mcp-bridge", file]);
  expect(dirname(file)).toBe(bridgeDir);
  expect(JSON.stringify(raw)).not.toContain(tokenOf(attachment));
  expect(JSON.stringify(raw)).not.toContain("127.0.0.1");
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ url: attachment.url });

  if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);

  expect(sent(fake.received(), "session/prompt")?.prompt).toEqual([
    { type: "text", text: polarisInstructions({ constellations: [attachment] }) },
    { type: "text", text: "Do the assignment" },
  ]);

  const outcome = decodeOutcome(sent(fake.received(), "fake/mcp"));
  expect(outcome.list.result.tools.map((tool) => tool.name)).toEqual(WORKER_TOOL_NAMES);
  expect(outcome.call.result.content[0]?.text).toStartWith("Progress recorded.");
  expect(mcp.calls).toHaveLength(1);
  expect(mcp.calls[0]?.command).toMatchObject({
    constellationId: workerBinding.constellationId,
    attemptId: workerBinding.attemptId,
  });

  await close();
  expect(existsSync(file)).toBe(false);
});

test("a resumed worker gets its bridge entry again, on a file holding its URL", async () => {
  const mcp = await endpoint();
  const attachment = await mcp.attach(workerBinding);

  const { fake } = await open(
    { initialize: { protocolVersion: 1, agentCapabilities: { loadSession: true } } },
    attachment,
    "earlier"
  );

  const resumed = sent(fake.received(), "session/load");
  const [entry] = decodeEntries(resumed?.mcpServers);

  expect(resumed?.sessionId).toBe("earlier");
  expect(entry?.name).toBe("polaris");
  expect(JSON.parse(readFileSync(entry?.args.at(-1) ?? "", "utf8"))).toEqual({
    url: attachment.url,
  });
});
