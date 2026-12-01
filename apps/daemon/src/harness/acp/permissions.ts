/**
 * `session/request_permission` as Needs You: which requests Polaris answers by
 * the session's permission mode, how a request reads as an approval, and which
 * of the agent's options a decision picks.
 */
import { ApprovalDecision, type ApprovalKind, type PermissionMode } from "@polaris/protocol";
import { Option, Schema } from "effect";
import * as P from "./protocol.ts";

/** Tool kinds each permission mode lets through without asking. */
const AUTO_ALLOWED: Record<PermissionMode, ReadonlySet<P.ToolKind>> = {
  plan: new Set(["read", "search", "think"]),
  supervised: new Set(["read", "search", "think"]),
  "auto-edits": new Set(["read", "search", "think", "edit", "move"]),
  auto: new Set(["read", "search", "think", "edit", "move", "execute", "fetch"]),
  "full-access": new Set([
    "read",
    "edit",
    "delete",
    "move",
    "search",
    "execute",
    "think",
    "fetch",
    "switch_mode",
    "other",
  ]),
};

/** Whether Polaris allows this tool call itself instead of asking. */
export const autoAllowed = (mode: PermissionMode, kind: P.ToolKind | null | undefined): boolean =>
  mode === "full-access" || (kind != null && AUTO_ALLOWED[mode].has(kind));

/** A call on an MCP server's tool, as the agent names it. */
export interface McpTool {
  readonly server: string;
  readonly tool: string;
}

/** Cursor CLI's raw input for an MCP call (measured on 2026.12.01). */
const McpRawInput = Schema.Struct({ providerIdentifier: Schema.String, toolName: Schema.String });

const decodeMcpRawInput = Schema.decodeUnknownOption(McpRawInput);

/**
 * The MCP server and tool a call names: Cursor CLI's raw input, or its permission title
 * `<server>-<tool>: <tool>`. Null for anything else, so other Harnesses' calls stay asked.
 */
export const mcpTool = (toolCall: P.ToolCallFields): McpTool | null => {
  const raw = decodeMcpRawInput(toolCall.rawInput);

  if (Option.isSome(raw)) return { server: raw.value.providerIdentifier, tool: raw.value.toolName };
  const title = toolCall.title ?? "";
  const colon = title.lastIndexOf(": ");

  if (colon <= 0) return null;
  const tool = title.slice(colon + 2);
  const head = title.slice(0, colon);

  if (tool === "" || !head.endsWith(`-${tool}`)) return null;
  const server = head.slice(0, -tool.length - 1);

  return server === "" ? null : { server, tool };
};

/** A Constellation attachment's server: `polaris`, `polaris_1`, … (`constellation.ts`). */
const POLARIS_SERVER = /^polaris(?:_\d+)?$/;

/**
 * Runs without asking under every permission mode, as for Codex: a Polaris server's `visualize`
 * and `verdict`, and computer use, whose apps Polaris gates itself. Only an MCP call (kind
 * `other`) on a server this session was handed (`injected`) qualifies.
 */
export const preApproved = (toolCall: P.ToolCallFields, injected: ReadonlySet<string>): boolean => {
  if (toolCall.kind != null && toolCall.kind !== "other") return false;
  const call = mcpTool(toolCall);

  if (call === null || !injected.has(call.server)) return false;

  if (call.server === "polaris_desktop") return true;

  return POLARIS_SERVER.test(call.server) && (call.tool === "visualize" || call.tool === "verdict");
};

export const approvalKind = (kind: P.ToolKind | null | undefined): ApprovalKind => {
  if (kind === "execute") return "command";

  return kind === "edit" || kind === "delete" || kind === "move" ? "file-change" : "tool";
};

const MAX_DETAIL = 2_000;

/** One line for the approval, and what it would do. */
export interface ApprovalText {
  readonly title: string;
  readonly detail: string | null;
}

export const describe = (toolCall: P.ToolCallFields): ApprovalText => {
  const title = toolCall.title || toolCall.name || "Use a tool";
  const paths = (toolCall.content ?? []).flatMap((c) => (c.type === "diff" ? [c.path] : []));
  const locations = (toolCall.locations ?? []).map((l) => l.path);
  const shell = P.shellCommand(toolCall);

  if (shell !== null && shell !== title) return { title, detail: shell };

  if (paths.length > 0 || locations.length > 0)
    return { title, detail: [...new Set([...paths, ...locations])].join("\n") };

  if (toolCall.rawInput === undefined || toolCall.rawInput === null) return { title, detail: null };
  const raw = JSON.stringify(toolCall.rawInput) ?? "";

  return { title, detail: raw.length > MAX_DETAIL ? `${raw.slice(0, MAX_DETAIL)}…` : raw };
};

const selected = (option: P.PermissionOption | undefined): P.PermissionResponse =>
  option === undefined
    ? { outcome: { outcome: "cancelled" } }
    : { outcome: { outcome: "selected", optionId: option.optionId } };

const byKind = (
  options: ReadonlyArray<P.PermissionOption>,
  ...kinds: Array<P.PermissionOption["kind"]>
) => {
  for (const kind of kinds) {
    const found = options.find((option) => option.kind === kind);

    if (found !== undefined) return found;
  }

  return undefined;
};

/**
 * Allows once, the way Polaris answers requests its permission mode lets through; null when the
 * agent offers no once-only allow, so the request is asked instead of allowed for good.
 */
export const allowOnce = (
  options: ReadonlyArray<P.PermissionOption>
): P.PermissionResponse | null => {
  const once = byKind(options, "allow_once");

  return once === undefined ? null : selected(once);
};

/** The agent's option a decision picks; `cancelled` when it offered none that fits. */
export const permissionResponse = (
  options: ReadonlyArray<P.PermissionOption>,
  decision: ApprovalDecision
): P.PermissionResponse =>
  ApprovalDecision.match(decision, {
    // An Allow that isn't remembered never picks allow_always: with no once-only option it cancels.
    Allow: ({ remember }) =>
      selected(
        remember ? byKind(options, "allow_always", "allow_once") : byKind(options, "allow_once")
      ),
    Deny: () => selected(byKind(options, "reject_once", "reject_always")),
    // Only Secret Requests take Provided, and no Harness asks one: decline.
    Provided: () => selected(byKind(options, "reject_once", "reject_always")),
    Answer: ({ text }) => {
      const wanted = text.trim().toLowerCase();

      return selected(
        options.find(
          (option) => option.name.toLowerCase() === wanted || option.optionId === text.trim()
        )
      );
    },
  });
