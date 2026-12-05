import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  McpError,
  ErrorCode,
} from "@modelcontextprotocol/sdk/types.js";
import { type DocsBundle } from "@polaris/docs";
import { answerDocs, DocsInput, docsDescription } from "@polaris/docs/tool";
import { Option, Schema } from "effect";
import { DocsVersionError } from "./versions";

const Input = Schema.Struct({
  ...DocsInput.fields,
  version: Schema.optionalKey(
    Schema.String.check(Schema.isMaxLength(80)).annotate({
      description:
        'Docs version: omit or use "latest" for this site build; use a minor line such as "0.11" for its latest released patch.',
    })
  ),
});

async function callDocs(
  resolve: (version?: string) => Promise<DocsBundle>,
  input: typeof Input.Type
) {
  try {
    const bundle = await resolve(input.version);
    const answer = answerDocs(bundle, input);

    const result = {
      content: [{ type: "text" as const, text: answer.text }],
      isError: answer.isError,
    };

    if (answer.structured) return { ...result, structuredContent: answer.structured };

    return result;
  } catch (error) {
    const failure =
      error instanceof DocsVersionError
        ? error
        : new DocsVersionError(
            "E-DOCS-UNAVAILABLE",
            "The docs bundle could not be loaded.",
            "Retry shortly."
          );

    const finding = { code: failure.code, message: failure.message, fix: failure.fix };

    return {
      content: [
        { type: "text" as const, text: `${finding.code}: ${finding.message}\nFix: ${finding.fix}` },
      ],
      isError: true,
      structuredContent: { findings: [finding] },
    };
  }
}

/** Mount the public read-only tool without auth, sessions or idle streams. */
export function createDocsHandler(resolve: (version?: string) => Promise<DocsBundle>) {
  return async (request: Request): Promise<Response> => {
    if (request.method !== "POST")
      return new Response("Method not allowed.", {
        status: 405,
        headers: { Allow: "POST" },
      });

    const server = new McpServer(
      { name: "Polaris Docs", version: "1.0.0" },
      {
        capabilities: { tools: {} },
      }
    );

    server.server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [
        {
          name: "docs",
          description: `${docsDescription} This server can fetch older release docs with version.`,
          inputSchema: { ...Schema.toJsonSchemaDocument(Input).schema, type: "object" },
          annotations: { readOnlyHint: true, openWorldHint: true },
        },
      ],
    }));
    server.server.setRequestHandler(CallToolRequestSchema, async (call) => {
      if (call.params.name !== "docs")
        throw new McpError(
          ErrorCode.InvalidParams,
          "Unknown tool. Fix: call tools/list and use docs."
        );

      const parsed = Schema.decodeUnknownOption(Input)(call.params.arguments ?? {});

      return callDocs(
        resolve,
        Option.getOrElse(parsed, () => ({}))
      );
    });

    const transport = new WebStandardStreamableHTTPServerTransport({
      enableJsonResponse: true,
    });

    try {
      await server.connect(transport);

      return await transport.handleRequest(request);
    } finally {
      await server.close();
    }
  };
}
