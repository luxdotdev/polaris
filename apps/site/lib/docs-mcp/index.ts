import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  McpError,
  ErrorCode,
} from "@modelcontextprotocol/sdk/types.js";
import { type DocsBundle } from "@polaris/docs";
import { answerDocs, DocsInput, docsSiteDescription } from "@polaris/docs/tool";
import { Result, Schema } from "effect";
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

const decodeInput = Schema.decodeUnknownResult(Input);

const KEY = /^ {2}at \["([^"]{1,40})"\]$/;

/** `question: Expected string; qustion: not an input`: each failing field, from Effect's message lines. */
export function inputProblems(message: string): string {
  const lines = message.split("\n");
  const problems: Array<string> = [];

  for (const [index, line] of lines.entries()) {
    if (KEY.test(line)) continue;
    const field = KEY.exec(lines[index + 1] ?? "")?.[1];

    const problem =
      line === "Expected no excess property"
        ? "not an input (the inputs are question, page and version)"
        : line;

    problems.push(field === undefined ? `input: ${problem}` : `${field}: ${problem}`);
  }

  return problems.join("; ");
}

const findingResult = (finding: { code: string; message: string; fix: string }) => ({
  content: [
    { type: "text" as const, text: `${finding.code}: ${finding.message}\nFix: ${finding.fix}` },
  ],
  isError: true,
  structuredContent: { findings: [finding] },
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

    return findingResult({ code: failure.code, message: failure.message, fix: failure.fix });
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
          description: `${docsSiteDescription} This server can fetch older release docs with version.`,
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

      const parsed = decodeInput(call.params.arguments ?? {}, {
        errors: "all",
        onExcessProperty: "error",
      });

      if (Result.isFailure(parsed))
        return findingResult({
          code: "E-DOCS-INPUT",
          message: `Invalid input: ${inputProblems(parsed.failure.message)}.`,
          fix: 'Send question or page as text, exactly one, and version as text such as "0.11", e.g. {question: "How do I use Polaris?"}.',
        });

      return callDocs(resolve, parsed.success);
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
