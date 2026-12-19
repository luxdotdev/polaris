import { Option, Schema } from "effect";
import { browserIdentity } from "../../cli/mcpGateway/browserIdentity.ts";
import { BROWSER_GATEWAY } from "../../cli/mcpGateway/file.ts";
import { type AcpKind, fxMcp, mcpTool } from "./harnesses.ts";
import type * as P from "./protocol.ts";

const cursorInput = Schema.decodeUnknownOption(
  Schema.Struct({
    providerIdentifier: Schema.Literal(BROWSER_GATEWAY),
    toolName: Schema.Literal("call"),
    args: Schema.Unknown,
  })
);

const gatewayCall = (fields: P.ToolCallFields, harness: AcpKind | undefined) => {
  switch (harness) {
    case "cursor": {
      const target = mcpTool(fields);

      return target?.server === BROWSER_GATEWAY && target.tool === "call";
    }

    case "fx":
      return fields.name === `mcp_${BROWSER_GATEWAY}_call`;
    case "muse":
      return fields.name === `mcp__${BROWSER_GATEWAY}__call`;
    case "copilot":
      return /^(?:mcp__polaris_browser__call|(?:mcp_)?polaris_browser[._-]call)$/.test(
        fields.name ?? fields.title ?? ""
      );
    default:
      return false;
  }
};

export const browserCall = (fields: P.ToolCallFields, harness: AcpKind | undefined) => {
  if (!gatewayCall(fields, harness)) return null;

  return browserIdentity(
    harness === "cursor" ? Option.getOrNull(cursorInput(fields.rawInput))?.args : fields.rawInput
  );
};

/** Only a verified outer identity can reuse an approval. Cursor's arguments arrive on the update. */
export const browserPermission = (
  harness: AcpKind,
  call: P.ToolCallFields,
  announced: P.ToolCallFields | undefined,
  injected: ReadonlySet<string>
) => {
  const gateway = gatewayCall(call, harness);

  const unresolved = {
    gateway:
      gateway || (harness === "copilot" && injected.has(BROWSER_GATEWAY) && call.kind === "other"),
    identity: null,
  };

  if (!gateway || call.kind !== "other" || !injected.has(BROWSER_GATEWAY) || harness === "copilot")
    return unresolved;

  if (harness === "muse") return { gateway, identity: browserCall(call, harness) };

  if (announced?.toolCallId !== call.toolCallId) return unresolved;

  if (harness === "cursor")
    return {
      gateway,
      identity: browserCall(call.rawInput === undefined ? announced : call, harness),
    };
  const target = fxMcp(announced);

  if (target?.server !== BROWSER_GATEWAY || target.tool !== "call") return unresolved;

  return { gateway, identity: browserCall(call, harness) };
};
