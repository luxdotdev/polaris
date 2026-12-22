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

const plainBinding = McpBinding.cases.Plain.make({
  sessionId: leadBinding.sessionId,
  constellationId: leadBinding.constellationId,
  workspaceId: WorkspaceId.make("docs-ws"),
});

const inspectorBinding = McpBinding.cases.Inspector.make({
  sessionId: workerBinding.sessionId,
  constellationId: workerBinding.constellationId,
  attemptId: workerBinding.attemptId,
  inspectionId: "docs-inspection",
});

const question = "How do I run agents in parallel?";

const slug = "agent-tools";

const roleInput = { question, role: "lead" };

const withDocsMcp = async <E>(run: (origin: string) => Effect.Effect<void, E, McpTokens>) => {
  const root = newTempDir("pl-docs-", { short: true });

  try {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { origin } = yield* mcpHttp(fakeCommands().commands);
          yield* run(origin);
        })
      ).pipe(Effect.provide(McpTokens.layer(join(root, "mcp.sqlite"))))
    );
  } finally {
    removeTempDir(root);
  }
};

const withClient = (origin: string, binding: McpBinding, run: (client: Client) => Promise<void>) =>
  Effect.gen(function* () {
    const token = yield* (yield* McpTokens).issue(binding);
    yield* Effect.promise(async () => {
      const client = new Client({ name: "docs-test", version: "1" });

      try {
        // SAFETY: the SDK's optional sessionId differs only under exactOptionalPropertyTypes.
        await client.connect(
          new StreamableHTTPClientTransport(new URL(`${origin}/mcp/${token}`)) as Transport
        );
        await run(client);
      } finally {
        await client.close();
      }
    });
  });

type DocsInput = { question?: string; page?: string; role?: string };

const askDocs = (client: Client, input: DocsInput) =>
  client.callTool({ name: "docs", arguments: input });

const listedDocs = async (client: Client) =>
  (await client.listTools()).tools.find((tool) => tool.name === "docs");

const expectListed = async (client: Client, role: string) => {
  expect((await listedDocs(client))?.annotations, role).toMatchObject({
    readOnlyHint: true,
    openWorldHint: false,
  });
};

const expectInvalid = async (client: Client, input: DocsInput) => {
  const invalid = await askDocs(client, input);
  expect(invalid.isError).toBe(true);
  expect(body(invalid)).toContain("Fix:");
};

test("Plain docs catalog and answers over real MCP HTTP", () =>
  withDocsMcp((origin) =>
    withClient(origin, plainBinding, async (client) => {
      await expectListed(client, "Plain");
      const result = await askDocs(client, { question });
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

      const full = await askDocs(client, { page: slug });
      expect(full.isError).not.toBe(true);
      expect(body(full)).toContain(page(bundle, slug)!.markdown.slice(0, 500));
      expect(body(full).length).toBeLessThanOrEqual(8000);

      for (const args of [{ page: "agent-tols" }, { question: "zzzzzzzzxxyy" }]) {
        const error = await askDocs(client, args);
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

        if ("page" in args) expect(body(error)).toContain(slug);
      }

      for (const args of [{}, { question, page: slug }, { page: "" }, { question: " " }, roleInput])
        await expectInvalid(client, args);
    })
  ));

test("Lead and Worker can list and call docs over real MCP HTTP; Inspector cannot", () =>
  withDocsMcp((origin) =>
    Effect.gen(function* () {
      for (const binding of [leadBinding, workerBinding]) {
        yield* withClient(origin, binding, async (client) => {
          await expectListed(client, binding._tag);

          for (const input of [{ page: slug }, { question }]) {
            const result = await askDocs(client, input);
            expect(result.isError, binding._tag).not.toBe(true);
          }

          await expectInvalid(client, roleInput);
        });
      }

      yield* withClient(origin, inspectorBinding, async (client) => {
        expect(await listedDocs(client)).toBeUndefined();
        const refused = await askDocs(client, { page: slug });
        expect(refused.isError).toBe(true);
        expect(JSON.stringify(refused.content)).toContain("E-NO-TOOL");
      });
    })
  ));
