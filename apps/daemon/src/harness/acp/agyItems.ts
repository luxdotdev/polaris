/**
 * Antigravity CLI's MCP calls as Turn items. A gateway `call` becomes one Tool Call per Polaris
 * tool in it, named as Codex names them, so a client shows each as it does on other Harnesses.
 */
import { McpTool, TurnItem } from "@polaris/protocol";
import { Predicate } from "effect";
import { callFrames, type CallFrame } from "../../cli/mcpGateway/callFrames.ts";
import { GATEWAY_NAME } from "../../cli/mcpGateway/file.ts";
import { agyGatewayCalls, agyMcpCall } from "./agyMcp.ts";
import type * as P from "./protocol.ts";

type ToolCall = Extract<TurnItem, { readonly _tag: "ToolCall" }>;

/** One MCP call as a single item: the user's own servers', and the gateway's search and describe. */
export const agyMcpItem = (
  fields: P.ToolCallFields,
  status: ToolCall["status"],
  text: string
): ToolCall | null => {
  const call = agyMcpCall(fields);

  if (call === null) return null;
  const { server, tool, input } = call;

  return TurnItem.cases.ToolCall.make({
    id: fields.toolCallId,
    // The gateway's own tools aren't Polaris tools, so they keep agy's name.
    name: server === GATEWAY_NAME ? (fields.name ?? tool) : `${server}.${tool}`,
    kind: "mcp",
    title: null,
    mcp: McpTool.make({ server, tool }),
    input,
    output: fields.rawOutput ?? (text === "" ? null : text),
    status,
  });
};

const frameOutput = ({ texts }: CallFrame) =>
  texts.length > 1 ? texts.map((text) => ({ type: "text", text })) : (texts[0] ?? null);

/** agy 1.6.3 saves a result's images and names their files after the last frame. */
const OFFLOADED = /(?:\n\[Resource offloaded to file:\/\/[^\n]*\])+$/;

/** Each call's frame; the images' files don't say whose they are, so only a lone call keeps them. */
const framesOf = (tools: ReadonlyArray<string>, result: string): ReadonlyArray<CallFrame> => {
  const exact = callFrames(tools, [result]);
  const files = OFFLOADED.exec(result)?.[0];

  if (exact.length > 0 || files === undefined) return exact;
  const frames = callFrames(tools, [result.slice(0, -files.length)]);
  const [only] = frames;

  return frames.length === 1 && only !== undefined
    ? [{ ...only, texts: [...only.texts, files.slice(1)] }]
    : frames;
};

/** One item per Polaris tool a gateway `call` runs; null for any other call. */
export const agyGatewayItems = (
  fields: P.ToolCallFields,
  status: ToolCall["status"],
  text: string,
  injected: ReadonlySet<string> | undefined
): ReadonlyArray<ToolCall> | null => {
  const calls = injected?.has(GATEWAY_NAME) ? agyGatewayCalls(fields) : null;

  if (calls === null) return null;
  const whole = Predicate.isString(fields.rawOutput) ? fields.rawOutput : text;
  const ended = status === "completed" || status === "failed";

  const written = calls.map((call) => call.written);
  const frames = ended ? framesOf(written, whole) : [];

  return calls.map(({ name, target, input }, index) => {
    const frame = frames[index];
    // A result that can't be split stays whole, on the first call.
    const unsplit = index === 0 && whole !== "" ? whole : null;

    return TurnItem.cases.ToolCall.make({
      id: index === 0 ? fields.toolCallId : `${fields.toolCallId}:${index + 1}`,
      name,
      kind: "mcp",
      title: null,
      mcp: McpTool.make(target),
      input,
      output: frame === undefined ? unsplit : frameOutput(frame),
      status: frame === undefined ? status : frame.ok ? "completed" : "failed",
    });
  });
};
