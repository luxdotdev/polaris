import { createSdkMcpServer, tool, type Options } from "@anthropic-ai/claude-agent-sdk";
import { ListToolsRequestSchema, CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { Schema } from "effect";
import type { BoundTool } from "../../mcp/tools.ts";
import { McpCallMeta } from "../../mcp/tools/shared.ts";
import { z } from "zod";
import type { ConstellationAttachment } from "../constellation/attachment.ts";
import { closedResult, missingToolFinding } from "../../mcp/revocation.ts";
import { polarisInstructions } from "../../constellation/skills/preamble.ts";

/** The SDK supplies cancellation in its handler context. */
const HandlerContext = Schema.Struct({
  signal: Schema.optionalKey(Schema.instanceOf(AbortSignal)),
  _meta: Schema.optional(McpCallMeta),
});

const namesOf = (tools: ReadonlyArray<BoundTool>) => tools.map((tool) => tool.name).join("\n");

export const callClaudeTool = (
  bound: BoundTool,
  input: Schema.Json,
  extra: typeof HandlerContext.Type
) => bound.call(input, extra.signal, extra._meta);

export const claudeConstellationOptions = (
  attachments: ReadonlyArray<ConstellationAttachment>
): Partial<Options> => ({
  systemPrompt: {
    type: "preset",
    preset: "claude_code",
    append: polarisInstructions({ constellations: attachments }),
  },
  // Plan mode ignores the wildcard rule; only a tool's exact name lets it run unasked there.
  allowedTools: attachments.flatMap((attachment, index) => {
    const server = `mcp__polaris${index === 0 ? "" : `_${index}`}`;

    return [
      `${server}__*`,
      ...attachment.tools
        .filter((t) => t.name === "visualize" || t.name === "verdict")
        .map((t) => `${server}__${t.name}`),
    ];
  }),
  mcpServers: Object.fromEntries(
    attachments.map((attachment, index) => {
      const name = `polaris${index === 0 ? "" : `_${index}`}`;

      const server = createSdkMcpServer({
        name,
        version: "1",
        tools: attachment.tools.map((bound) => {
          const schema = z.fromJSONSchema(bound.sdkInputSchema ?? bound.inputSchema);

          if (!(schema instanceof z.ZodObject))
            throw new Error("Polaris tool input must be an object");

          return tool(
            bound.name,
            bound.description,
            schema.shape,
            async (input, extra) => ({
              ...(await callClaudeTool(
                bound,
                Schema.decodeUnknownSync(Schema.Json)(input),
                Schema.decodeUnknownSync(HandlerContext)(extra)
              )),
            }),
            bound.annotations === undefined ? undefined : { annotations: bound.annotations }
          );
        }),
      });

      if (attachment.listTools !== undefined) {
        const listTools = attachment.listTools;
        let listed = namesOf(attachment.tools);

        // A binding that changed since the last list (a new Attempt, a revocation) asks for a fresh one.
        const current = async () => {
          const tools = await listTools();

          if (namesOf(tools) !== listed) {
            listed = namesOf(tools);
            server.instance.sendToolListChanged();
          }

          return tools;
        };

        server.instance.server.setRequestHandler(ListToolsRequestSchema, async () => {
          const tools = await listTools();
          listed = namesOf(tools);

          return {
            tools: tools.map(({ name, description, inputSchema, annotations }) => ({
              name,
              description,
              inputSchema,
              annotations,
            })),
          };
        });
        server.instance.server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
          const bound = (await current()).find((entry) => entry.name === request.params.name);

          if (bound === undefined)
            return attachment.refuse === undefined
              ? closedResult(missingToolFinding(request.params.name, []))
              : { ...(await attachment.refuse(request.params.name)) };

          const result = await callClaudeTool(
            bound,
            Schema.decodeUnknownSync(Schema.Json)(request.params.arguments ?? {}),
            Schema.decodeUnknownSync(HandlerContext)(extra)
          );

          // A call that rebinds this session (a plan start) lists its new tools at once.
          await current();

          return { ...result };
        });
      }

      return [name, server];
    })
  ),
});
