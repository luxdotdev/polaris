import { newTempDir, removeTempDir } from "../platform/tempDir.testing.ts";
import { expect, test } from "bun:test";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { Effect, Schema } from "effect";
import { mcpHttp } from "./http.ts";
import { ConstellationId, SessionId, WorkspaceId } from "@polaris/protocol";
import { McpBinding } from "./binding.ts";
import { McpTokens } from "./tokens.ts";
import { WORKER_TOOL_NAMES, fakeCommands, workerBinding } from "./testing.ts";
import { attachConstellation } from "../harness/constellation/attachment.ts";
import { claudeConstellationOptions } from "../harness/claude/constellation.ts";

const Coded = Schema.Struct({
  structuredContent: Schema.Struct({
    findings: Schema.Array(Schema.Struct({ code: Schema.String })),
  }),
});

const decodeCoded = Schema.decodeUnknownSync(Coded);

/** The first finding's code on a tool result. */
const codeOf = (result: typeof Coded.Type) => result.structuredContent.findings[0]?.code;

const withServer = async (
  body: (origin: string, token: string, tokens: McpTokens["Service"]) => Promise<void>
) => {
  const root = newTempDir("polaris-mcp-http-", { short: true });

  try {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const tokens = yield* McpTokens;
          const token = yield* tokens.issue(workerBinding);
          const { origin } = yield* mcpHttp(fakeCommands().commands);
          yield* Effect.promise(() => body(origin, token, tokens));
        })
      ).pipe(Effect.provide(McpTokens.layer(join(root, "tokens.sqlite"))))
    );
  } finally {
    removeTempDir(root);
  }
};

test("Codex's stateless HTTP endpoint works with a real MCP client; revocation cuts access", () =>
  withServer(async (origin, token, tokens) => {
    const client = new Client({ name: "c1-test", version: "1" });

    try {
      // SAFETY: SDK transport has the same runtime contract; its sessionId getter's undefined differs only under exactOptionalPropertyTypes.
      const transport = new StreamableHTTPClientTransport(
        new URL(`${origin}/mcp/${token}`)
      ) as Transport;

      await client.connect(transport);
      const list = await client.listTools();
      expect(list.tools.map((tool) => tool.name)).toEqual(WORKER_TOOL_NAMES);

      const result = await client.callTool({
        name: "progress",
        arguments: { note: "Checks passed" },
      });

      expect(result.isError).not.toBe(true);

      const denied = await client.callTool({
        name: "progress",
        arguments: { role: "lead", note: "forged" },
      });

      expect(denied.isError).toBe(true);
      const missing = await client.callTool({ name: "dispatch", arguments: {} });

      expect(missing.isError).toBe(true);
      expect(codeOf(decodeCoded(missing))).toBe("E-NO-TOOL");
      expect(JSON.stringify(missing.content)).toContain("claim");

      await Effect.runPromise(tokens.revokeAttempt(workerBinding.attemptId, "sent-back"));
      // A closed binding keeps its transport and says why, rather than a bare 401.
      expect((await client.listTools()).tools).toEqual([]);

      const late = await client.callTool({ name: "claim", arguments: {} });

      expect(late.isError).toBe(true);
      expect(codeOf(decodeCoded(late))).toBe("E-SENT-BACK");
      expect(
        (
          await fetch(`${origin}/mcp/${"1".repeat(64)}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: "{}",
          })
        ).status
      ).toBe(401);
    } finally {
      await client.close();
    }
  }));

test("HTTP refuses idle streams, invalid Origin, bad tokens and malformed JSON", () =>
  withServer(async (origin, token) => {
    const url = `${origin}/mcp/${token}`;
    expect((await fetch(url)).status).toBe(405);
    expect((await fetch(url, { method: "DELETE" })).status).toBe(405);
    expect(
      (await fetch(url, { method: "POST", headers: { origin: "https://evil.example" } })).status
    ).toBe(403);
    expect((await fetch(`${origin}/mcp/${"0".repeat(64)}`)).status).toBe(401);
    expect((await fetch(url, { method: "POST", body: "{}" })).status).toBe(415);

    const malformed = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{",
    });

    expect(await malformed.json()).toMatchObject({ error: { code: -32700 } });

    const notify = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    });

    expect(notify.status).toBe(202);
  }));

test("Claude's in-process server exposes valid schemas and bound handlers; revoke on handover or settle", async () => {
  const root = newTempDir("polaris-mcp-claude-", { short: true });

  try {
    await Effect.runPromise(
      Effect.gen(function* () {
        const tokens = yield* McpTokens;

        const attachment = yield* attachConstellation(
          workerBinding,
          "http://127.0.0.1:12345",
          fakeCommands().commands
        );

        const server = claudeConstellationOptions([attachment]).mcpServers?.polaris;

        if (server === undefined || server.type !== "sdk") throw new Error("Missing SDK server");
        const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
        const client = new Client({ name: "c1-test", version: "1" });
        yield* Effect.promise(async () => {
          try {
            await server.instance.connect(serverTransport);
            await client.connect(clientTransport);
            const list = await client.listTools();
            expect(list.tools.find((tool) => tool.name === "claim")?.inputSchema).toHaveProperty(
              "properties.receipts"
            );
            expect(
              (await client.callTool({ name: "progress", arguments: { note: "Ready" } })).isError
            ).not.toBe(true);
            const missing = await client.callTool({ name: "dispatch", arguments: {} });
            expect(codeOf(decodeCoded(missing))).toBe("E-NO-TOOL");

            const changed = Promise.withResolvers<void>();
            let notifications = 0;
            client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
              notifications += 1;
              changed.resolve();
            });
            await Effect.runPromise(tokens.revokeAttempt(workerBinding.attemptId, "accepted"));

            const late = await client.callTool({ name: "progress", arguments: { note: "Late" } });
            expect(late.isError).toBe(true);
            expect(codeOf(decodeCoded(late))).toBe("E-ACCEPTED");
            await Effect.runPromise(
              Effect.promise(() => changed.promise).pipe(Effect.timeout("10 seconds"))
            );
            expect((await client.listTools()).tools).toEqual([]);
            expect(notifications).toBe(1);
          } finally {
            await client.close();
            await server.instance.close();
          }
        });
      }).pipe(Effect.provide(McpTokens.layer(join(root, "tokens.sqlite"))))
    );
  } finally {
    removeTempDir(root);
  }
});

test("a stable listener moves off a port another process holds, and keeps the new one", async () => {
  const root = newTempDir("polaris-mcp-port-", { short: true });

  try {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const squatter = yield* Effect.acquireRelease(
            Effect.sync(() =>
              Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() })
            ),
            (server) => Effect.promise(() => server.stop(true))
          );

          const tokens = yield* McpTokens;
          yield* tokens.listenPort.record(squatter.port!);

          const { origin } = yield* mcpHttp(fakeCommands().commands, { patience: 0 });
          const moved = Number(new URL(origin).port);
          expect(moved).not.toBe(squatter.port);
          expect(yield* tokens.listenPort.read).toBe(moved);
        })
      ).pipe(Effect.provide(McpTokens.layer(join(root, "tokens.sqlite"))))
    );
  } finally {
    removeTempDir(root);
  }
});

test("the listener serves the Navigator's answer and escalate, no longer pending", async () => {
  const root = newTempDir("polaris-mcp-nav-", { short: true });
  const fake = fakeCommands();

  const binding = McpBinding.cases.Navigator.make({
    sessionId: SessionId.make("navigator"),
    constellationId: ConstellationId.make("c1"),
    workspaceId: WorkspaceId.make("ws"),
  });

  try {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const token = yield* (yield* McpTokens).issue(binding);
          const { origin } = yield* mcpHttp(fake.commands);

          yield* Effect.promise(async () => {
            const client = new Client({ name: "nav-test", version: "1" });

            try {
              // SAFETY: SDK transport has the same runtime contract; its sessionId getter's undefined differs only under exactOptionalPropertyTypes.
              const transport = new StreamableHTTPClientTransport(
                new URL(`${origin}/mcp/${token}`)
              ) as Transport;

              await client.connect(transport);

              const question = { task: "A1", questionId: "base" };

              const results = [
                await client.callTool({ name: "escalate", arguments: question }),
                await client.callTool({
                  name: "answer",
                  arguments: { ...question, text: "Use main" },
                }),
              ];

              expect(results.map((r) => r.isError === true)).toEqual([false, false]);
            } finally {
              await client.close();
            }
          });
        })
      ).pipe(Effect.provide(McpTokens.layer(join(root, "tokens.sqlite"))))
    );
  } finally {
    removeTempDir(root);
  }

  expect(fake.calls.map((c) => c.command._tag)).toEqual(["Escalate", "Answer"]);
});
