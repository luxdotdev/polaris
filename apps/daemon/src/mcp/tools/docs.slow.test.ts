import { expect, test } from "bun:test";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { WorkspaceId } from "@polaris/protocol";
import { loadBundle, search, page } from "@polaris/docs";
import { Effect, Schema } from "effect";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { VERSION } from "../../service/platform.ts";
import { McpBinding } from "../binding.ts";
import { mcpHttp } from "../http.ts";
import { McpTokens } from "../tokens.ts";
import { fakeCommands, leadBinding, workerBinding } from "../testing.ts";

const bundle = loadBundle(
  await Bun.file(
    new URL("../../../../../packages/docs/dist/docs-bundle.json", import.meta.url)
  ).text()
);

const TextResult = Schema.Struct({
  content: Schema.Array(Schema.Struct({ type: Schema.Literal("text"), text: Schema.String })),
});

const body = (result: Awaited<ReturnType<Client["callTool"]>>) =>
  Schema.decodeUnknownSync(TextResult)(result)
    .content.map((entry) => entry.text)
    .join("\n");

const bindings = [
  McpBinding.cases.Plain.make({
    sessionId: leadBinding.sessionId,
    constellationId: leadBinding.constellationId,
    workspaceId: WorkspaceId.make("docs-ws"),
  }),
  leadBinding,
  workerBinding,
  McpBinding.cases.Inspector.make({
    sessionId: workerBinding.sessionId,
    constellationId: workerBinding.constellationId,
    attemptId: workerBinding.attemptId,
    inspectionId: "docs-inspection",
  }),
];

for (const binding of bindings) {
  test(`${binding._tag} docs catalog and answers over real MCP HTTP`, async () => {
    const root = newTempDir("pl-docs-", { short: true });

    try {
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const tokens = yield* McpTokens;
            const token = yield* tokens.issue(binding);
            const { origin } = yield* mcpHttp(fakeCommands().commands);
            const client = new Client({ name: "docs-test", version: "1" });
            yield* Effect.promise(async () => {
              try {
                // SAFETY: the SDK's optional sessionId differs only under exactOptionalPropertyTypes.
                await client.connect(
                  new StreamableHTTPClientTransport(new URL(`${origin}/mcp/${token}`)) as Transport
                );

                const listed = (await client.listTools()).tools.find(
                  (tool) => tool.name === "docs"
                );

                if (McpBinding.isAnyOf(["Inspector"])(binding)) {
                  expect(listed).toBeUndefined();

                  const refused = await client.callTool({
                    name: "docs",
                    arguments: { page: "agent-tools" },
                  });

                  expect(refused.isError).toBe(true);
                  expect(JSON.stringify(refused.content)).toContain("E-NO-TOOL");

                  return;
                }

                expect(listed?.annotations).toMatchObject({
                  readOnlyHint: true,
                  openWorldHint: false,
                });
                const question = "How do I run agents in parallel?";
                const result = await client.callTool({ name: "docs", arguments: { question } });
                expect(result.isError).not.toBe(true);
                const answer = body(result);
                expect(answer.startsWith(`Polaris docs ${VERSION}\n`)).toBe(true);
                expect(answer.length).toBeLessThanOrEqual(8000);
                const sections = search(bundle, question, { limit: 5 });
                expect(sections).toHaveLength(5);
                let last = -1;

                for (const section of sections) {
                  const position = answer.indexOf(`## ${section.title} — ${section.heading}`);

                  if (position === -1) {
                    expect(answer).toContain("Cut:");
                    break;
                  }

                  expect(position).toBeGreaterThan(last);
                  expect(answer).toContain(section.url);
                  last = position;
                }

                const full = await client.callTool({
                  name: "docs",
                  arguments: { page: "agent-tools" },
                });

                expect(full.isError).not.toBe(true);
                expect(body(full)).toContain(page(bundle, "agent-tools")!.markdown.slice(0, 500));
                expect(body(full).length).toBeLessThanOrEqual(8000);

                for (const args of [{ page: "agent-tols" }, { question: "zzzzzzzzxxyy" }]) {
                  const error = await client.callTool({ name: "docs", arguments: args });
                  expect(error.isError).toBe(true);

                  const findings = Schema.decodeUnknownSync(
                    Schema.Struct({
                      findings: Schema.Array(
                        Schema.Struct({
                          code: Schema.String,
                          message: Schema.NonEmptyString,
                          fix: Schema.String,
                        })
                      ),
                    })
                  )(error.structuredContent).findings;

                  expect(findings[0]?.code).toStartWith("E-DOCS-");
                  expect(findings[0]?.fix).toContain("Close slugs:");

                  if ("page" in args) expect(body(error)).toContain("agent-tools");
                }

                for (const args of [
                  {},
                  { question, page: "agent-tools" },
                  { page: "" },
                  { question: " " },
                  { question, role: "lead" },
                ]) {
                  const invalid = await client.callTool({ name: "docs", arguments: args });
                  expect(invalid.isError).toBe(true);
                  expect(body(invalid)).toContain("Fix:");
                }
              } finally {
                await client.close();
              }
            });
          })
        ).pipe(Effect.provide(McpTokens.layer(join(root, "mcp.sqlite"))))
      );
    } finally {
      removeTempDir(root);
    }
  });
}
