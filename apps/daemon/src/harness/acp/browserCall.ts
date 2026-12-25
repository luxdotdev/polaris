import { Option, Schema } from "effect";
import { browserIdentity } from "../../cli/mcpGateway/browserIdentity.ts";
import { BROWSER_GATEWAY } from "../../cli/mcpGateway/file.ts";
import { type AcpKind, fxMcp, mcpTool } from "./harnesses.ts";
import * as P from "./protocol.ts";

const cursorInput = Schema.decodeUnknownOption(
  Schema.Struct({
    providerIdentifier: Schema.Literal(BROWSER_GATEWAY),
    toolName: Schema.Literal("call"),
    args: Schema.Unknown,
  })
);

const isRecord = Schema.is(Schema.Record(Schema.String, Schema.Unknown));

const isList = Schema.is(Schema.Array(Schema.Unknown));

/** How deep a wrapper's own fields are looked through for the gateway's. */
const DEEPEST = 6;

/** Whether an input holds the gateway's `calls`, however a wrapper nests it. */
const hasCalls = (input: P.ToolCallFields["rawInput"], depth = 0): boolean =>
  (isRecord(input) || isList(input)) &&
  ((isRecord(input) && isList(input.calls)) ||
    depth >= DEEPEST ||
    Object.values(input).some((value) => hasCalls(value, depth + 1)));

const mentionsBrowser = (fields: P.ToolCallFields) =>
  /polaris[^a-z0-9]*browser/i.test(`${fields.name ?? ""} ${fields.title ?? ""}`);

const discovery = (harness: AcpKind, call: P.ToolCallFields) => {
  switch (harness) {
    case "cursor": {
      const target = mcpTool(call);

      return (
        target?.server === BROWSER_GATEWAY &&
        (target.tool === "search" || target.tool === "describe")
      );
    }

    case "fx":
      return /^mcp_polaris_browser_(search|describe)$/.test(call.name ?? "");
    case "muse":
      return /^mcp__polaris_browser__(search|describe)$/.test(call.name ?? "");
    default:
      return false;
  }
};

/** Kinds of a built-in file tool, which names the files it touches. */
const FILE_KINDS: ReadonlySet<P.ToolKind> = new Set(["read", "edit", "delete", "move", "search"]);

/** A shell command, or a file tool that names its files; the kind must agree with the input. */
const nativeCall = (call: P.ToolCallFields) =>
  (call.kind === "execute" && P.shellCommand(call) !== null) ||
  (call.kind != null &&
    FILE_KINDS.has(call.kind) &&
    ((call.locations ?? []).length > 0 || (call.content ?? []).some((c) => c.type === "diff")));

const Text = Schema.NonEmptyString;

const namesFile = Schema.is(
  Schema.Union([
    Schema.Struct({ path: Text }),
    Schema.Struct({ file_path: Text }),
    Schema.Struct({ filePath: Text }),
  ])
);

const searches = Schema.is(
  Schema.Union([
    Schema.Struct({ pattern: Text }),
    Schema.Struct({ query: Text }),
    Schema.Struct({ glob: Text }),
  ])
);

const fetches = Schema.is(Schema.Struct({ url: Text }));

/**
 * A built-in tool of Cursor CLI, fx or Muse Code: its kind and its own input agree. Cursor's shell
 * request carries no input, only the command as its title (measured on 2026.12.01).
 */
const builtIn = (harness: AcpKind, call: P.ToolCallFields) => {
  if (nativeCall(call)) return true;

  switch (call.kind) {
    case "execute":
      return harness === "cursor" && /^`[^]+`$/.test(call.title ?? "");
    case "read":
    case "edit":
    case "delete":
    case "move":
      return namesFile(call.rawInput);
    case "search":
      return namesFile(call.rawInput) || searches(call.rawInput);
    case "fetch":
      return fetches(call.rawInput);
    default:
      return false;
  }
};

/** Muse Code's name for a tool of another MCP server; the caller has ruled the Browser's out. */
const otherMuseServer = (harness: AcpKind, call: P.ToolCallFields) =>
  harness === "muse" && /^mcp__(?!_)(?:(?!__).)+__[^_].*$/.test(call.name ?? "");

/** A possible wrapper needs a one-shot response, even when its identity isn't good enough to display. */
const possibleGateway = (
  harness: AcpKind,
  call: P.ToolCallFields,
  announced: P.ToolCallFields | undefined
) => {
  const known = announced && (harness === "cursor" ? mcpTool(announced) : fxMcp(announced));
  const cursor = harness === "cursor" && mcpTool(call);

  if (known?.server === BROWSER_GATEWAY && known.tool === "call") return true;

  if (cursor && cursor.server === BROWSER_GATEWAY && cursor.tool === "call") return true;

  if (discovery(harness, call)) return false;

  if (hasCalls(call.rawInput) || hasCalls(announced?.rawInput)) return true;

  if (mentionsBrowser(call) || (announced && mentionsBrowser(announced))) return true;

  // Copilot's gateway request was never measured, so only a recognized built-in tool isn't one.
  if (harness === "copilot") return !nativeCall(call);

  const target = known || cursor;

  // Only a request known to be something else may be remembered by the Harness (V-491).
  if (target) return target.server === BROWSER_GATEWAY;

  return !otherMuseServer(harness, call) && !builtIn(harness, call);
};

/** Only verified identities can replace the raw call or reuse a remembered approval. */
export const verifiedBrowserCall = (
  harness: AcpKind | undefined,
  call: P.ToolCallFields,
  announced: P.ToolCallFields | undefined,
  injected: ReadonlySet<string> | undefined
) => {
  if (!injected?.has(BROWSER_GATEWAY)) return null;

  if (harness === "muse" && call.name === `mcp__${BROWSER_GATEWAY}__call`)
    return browserIdentity(call.rawInput);

  if (announced?.toolCallId !== call.toolCallId) return null;

  if (harness === "cursor") {
    const target = mcpTool(call);

    if (target?.server !== BROWSER_GATEWAY || target.tool !== "call") return null;
    const input = Option.getOrNull(cursorInput(announced.rawInput));

    if (!input) return null;

    return browserIdentity(
      call.rawInput === undefined ? input.args : Option.getOrNull(cursorInput(call.rawInput))?.args
    );
  }

  if (harness !== "fx" || call.name !== `mcp_${BROWSER_GATEWAY}_call`) return null;
  const target = fxMcp(announced);

  return target?.server === BROWSER_GATEWAY && target.tool === "call"
    ? browserIdentity(call.rawInput)
    : null;
};

export const browserPermission = (
  harness: AcpKind,
  call: P.ToolCallFields,
  announced: P.ToolCallFields | undefined,
  injected: ReadonlySet<string>
) => {
  const gateway =
    (injected.has(BROWSER_GATEWAY) || mentionsBrowser(call)) &&
    possibleGateway(harness, call, announced);

  const identity =
    gateway && call.kind === "other"
      ? verifiedBrowserCall(harness, call, announced, injected)
      : null;

  return { gateway, identity };
};
