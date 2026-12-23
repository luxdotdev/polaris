/**
 * How Antigravity CLI names an MCP call. Since 1.5.27 every one is its `call_mcp_tool`, with kind
 * `execute` and the server, tool and arguments in the raw input; 1.5.21 sent `mcp_<server>_<tool>`.
 */
import { Option, Schema } from "effect";
import {
  GATEWAY_NAME,
  GATEWAY_TOOLS,
  parseTarget,
  type Target,
} from "../../cli/mcpGateway/file.ts";
import type * as P from "./protocol.ts";

const WRAPPER = "call_mcp_tool";

const GATEWAY_PREFIX = `mcp_${GATEWAY_NAME}_`;

const Arguments = Schema.Record(Schema.String, Schema.Json);

const decodeWrapped = Schema.decodeUnknownOption(
  Schema.Struct({
    ServerName: Schema.NonEmptyString,
    ToolName: Schema.NonEmptyString,
    Arguments: Schema.optional(Arguments),
  })
);

const decodeGatewayCalls = Schema.decodeUnknownOption(
  Schema.Struct({
    calls: Schema.NonEmptyArray(
      Schema.Struct({ tool: Schema.String, arguments: Schema.optional(Arguments) })
    ),
  })
);

/** Whether this is agy's own MCP tool, whatever kind it says it is. */
export const isAgyMcpCall = (call: P.ToolCallFields) => call.name === WRAPPER;

export interface AgyMcpCall extends Target {
  readonly input: unknown;
}

/** The MCP server and tool behind `call_mcp_tool`; null for any other call or an unread input. */
export const agyMcpCall = (call: P.ToolCallFields): AgyMcpCall | null => {
  if (!isAgyMcpCall(call)) return null;

  return Option.match(decodeWrapped(call.rawInput), {
    onNone: () => null,
    onSome: ({ ServerName, ToolName, Arguments }) => ({
      server: ServerName,
      tool: ToolName,
      input: Arguments ?? {},
    }),
  });
};

/** A call on the Polaris gateway's own `search`, `describe` or `call`, under either naming. */
export const agyGatewayTool = (call: P.ToolCallFields): AgyMcpCall | null => {
  const wrapped = agyMcpCall(call);

  if (wrapped !== null) return wrapped.server === GATEWAY_NAME ? wrapped : null;
  const tool = Object.values(GATEWAY_TOOLS).find((name) => call.name === GATEWAY_PREFIX + name);

  return tool === undefined ? null : { server: GATEWAY_NAME, tool, input: call.rawInput };
};

export interface AgyGatewayCall {
  /** The name as agy wrote it, which the gateway repeats in its result. */
  readonly written: string;
  /** `server.tool`, whichever form agy used. */
  readonly name: string;
  readonly target: Target;
  readonly input: Schema.JsonObject;
}

/** Every tool a gateway `call` runs; null when it isn't one, or any entry can't be read. */
export const agyGatewayCalls = (
  call: P.ToolCallFields
): readonly [AgyGatewayCall, ...ReadonlyArray<AgyGatewayCall>] | null => {
  const gateway = agyGatewayTool(call);

  if (gateway?.tool !== GATEWAY_TOOLS.call) return null;
  const decoded = Option.getOrNull(decodeGatewayCalls(gateway.input));

  const [first, ...rest] = (decoded?.calls ?? []).flatMap((entry) => {
    const target = parseTarget(entry.tool);

    return target === null || !/^[A-Za-z0-9_.-]+$/.test(target.tool)
      ? []
      : [
          {
            written: entry.tool,
            name: `${target.server}.${target.tool}`,
            target,
            input: entry.arguments ?? {},
          },
        ];
  });

  return first === undefined || rest.length + 1 !== decoded?.calls.length ? null : [first, ...rest];
};

/** Whether a request may reach the Polaris gateway: a request it can't rule out counts. */
export const mayBeAgyGateway = (call: P.ToolCallFields) => {
  const wrapped = agyMcpCall(call);

  if (wrapped !== null) return wrapped.server === GATEWAY_NAME;

  return isAgyMcpCall(call) || !call.name?.trim() || call.name.startsWith(GATEWAY_PREFIX);
};

/** What Polaris allows itself, as for Codex: `visualize`, and computer use, which gates its apps. */
export const agyPreApprovedTarget = ({ server, tool }: Target) =>
  server === "polaris_desktop" || (/^polaris(?:_\d+)?$/.test(server) && tool === "visualize");

/**
 * Through agy's gateway, `search` and `describe` only read; `call` is allowed when every call in
 * it targets a pre-approved tool. agy's `call_mcp_tool` says kind `execute`, its older names `other`.
 */
export const agyPreApproved = (
  toolCall: P.ToolCallFields,
  injected: ReadonlySet<string>
): boolean => {
  const mcpKind =
    toolCall.kind == null ||
    toolCall.kind === "other" ||
    (toolCall.kind === "execute" && isAgyMcpCall(toolCall));

  if (!mcpKind || !injected.has(GATEWAY_NAME)) return false;
  const tool = agyGatewayTool(toolCall)?.tool;

  if (tool === GATEWAY_TOOLS.search || tool === GATEWAY_TOOLS.describe) return true;

  return agyGatewayCalls(toolCall)?.every((call) => agyPreApprovedTarget(call.target)) === true;
};
