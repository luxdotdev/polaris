import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { ConstellationId, SessionId, WorkspaceId } from "@polaris/protocol";
import { Effect, Schema } from "effect";
import { McpBinding } from "../../mcp/binding.ts";
import { mcpHttp } from "../../mcp/http.ts";
import { fakeCommands, LEAD_TOOL_NAMES } from "../../mcp/testing.ts";
import { McpTokens } from "../../mcp/tokens.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { attachConstellation } from "../constellation/attachment.ts";
import { makeCodexDriver } from "./CodexDriver.ts";
import { cleanup, scripted, sessionWith } from "./testing/session.ts";

const withSession = sessionWith(makeCodexDriver);

const decodeServer = Schema.decodeUnknownSync(
  Schema.Struct({
    config: Schema.Struct({ "mcp_servers.polaris": Schema.Struct({ url: Schema.String }) }),
  })
);

const plain = McpBinding.cases.Plain.make({
  sessionId: SessionId.make("s1"),
  constellationId: ConstellationId.make("c1"),
  workspaceId: WorkspaceId.make("ws"),
});

afterEach(() => {
  for (const fn of cleanup.splice(0)) fn();
});

test("a Codex thread can dispatch from its initial MCP catalog once plan makes it Lead", async () => {
  const root = newTempDir("pcx-lead-", { short: true });
  cleanup.push(() => removeTempDir(root));
  const fake = fakeCommands();

  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { origin } = yield* mcpHttp(fake.commands);
        const attachment = yield* attachConstellation(plain, origin, fake.commands, "off");
        const tokens = yield* McpTokens;

        yield* Effect.promise(() =>
          withSession(
            scripted(() => {}),
            ({ server }) =>
              Effect.promise(async () => {
                const { config } = decodeServer(server.requests("thread/start")[0]?.params);
                const client = new Client({ name: "fake-codex", version: "1" });

                // SAFETY: SDK transport fits at runtime; its sessionId getter differs under exactOptionalPropertyTypes.
                const transport = new StreamableHTTPClientTransport(
                  new URL(config["mcp_servers.polaris"].url)
                ) as Transport;

                try {
                  await client.connect(transport);
                  const { tools } = await client.listTools();
                  expect(tools.map((t) => t.name)).toEqual(
                    LEAD_TOOL_NAMES.filter((name) => name !== "visualize")
                  );

                  const dispatch = {
                    name: "dispatch",
                    arguments: { tasks: [{ taskId: "A1", worker: { session: "helper" } }] },
                  };

                  expect(await client.callTool(dispatch)).toMatchObject({
                    isError: true,
                    structuredContent: { findings: [{ code: "E-START-FIRST" }] },
                  });
                  expect(fake.calls).toEqual([]);

                  expect(
                    (
                      await client.callTool({
                        name: "plan",
                        arguments: {
                          start: { name: "Demo", settings: { navigator: false } },
                          operations: [],
                        },
                      })
                    ).isError
                  ).not.toBe(true);
                  // Use the same initial catalog and transport, with no relist or reconnect.
                  expect((await client.callTool(dispatch)).isError).not.toBe(true);
                  expect(fake.calls[1]?.command._tag).toBe("Dispatch");
                  expect(fake.calls[1]).toMatchObject({
                    binding: { sessionId: plain.sessionId },
                    command: { constellationId: plain.constellationId },
                  });

                  await Effect.runPromise(tokens.revokeSession(plain.sessionId));
                  expect(await client.callTool(dispatch)).toMatchObject({
                    isError: true,
                    structuredContent: { findings: [{ code: "E-SESSION-ARCHIVED" }] },
                  });
                  expect(fake.calls).toHaveLength(2);
                } finally {
                  await client.close();
                }
              }),
            { constellation: attachment }
          )
        );
      })
    ).pipe(Effect.provide(McpTokens.layer(join(root, "tokens.sqlite"))))
  );
});
