/**
 * `session/request_permission` as Needs You: which requests Polaris answers by
 * the session's permission mode, how a request reads as an approval, and which
 * of the agent's options a decision picks.
 */
import { ApprovalDecision, type ApprovalKind, type PermissionMode } from "@polaris/protocol";
import type { BrowserApprovals } from "../../cli/mcpGateway/browserIdentity.ts";
import { GATEWAY_NAME } from "../../cli/mcpGateway/file.ts";
import {
  agyGatewayCalls,
  agyPreApproved,
  agyPreApprovedTarget,
  isAgyMcpCall,
  mayBeAgyGateway,
} from "./agyMcp.ts";
import { browserPermission } from "./browserCall.ts";
import type { AcpHarness } from "./harnesses.ts";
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

const inputDetail = (input: P.ToolCallFields["rawInput"]) => {
  if (input === undefined || input === null) return null;
  const raw = JSON.stringify(input) ?? "";

  return raw.length > MAX_DETAIL ? `${raw.slice(0, MAX_DETAIL)}…` : raw;
};

export const describe = (toolCall: P.ToolCallFields): ApprovalText => {
  const title = toolCall.title || toolCall.name || "Use a tool";
  const paths = (toolCall.content ?? []).flatMap((c) => (c.type === "diff" ? [c.path] : []));
  const locations = (toolCall.locations ?? []).map((l) => l.path);
  const shell = P.shellCommand(toolCall);

  if (shell !== null && shell !== title) return { title, detail: shell };

  if (paths.length > 0 || locations.length > 0)
    return { title, detail: [...new Set([...paths, ...locations])].join("\n") };

  return { title, detail: inputDetail(toolCall.rawInput) };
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
  decision: ApprovalDecision,
  gateway = false
): P.PermissionResponse => {
  const choice = ApprovalDecision.match(decision, {
    Allow: ({ remember }) =>
      remember ? byKind(options, "allow_always", "allow_once") : byKind(options, "allow_once"),
    Deny: () => byKind(options, "reject_once", "reject_always"),
    // Only Secret Requests take Provided, and no Harness asks one: decline.
    Provided: () => byKind(options, "reject_once", "reject_always"),
    Answer: ({ text }) => {
      const wanted = text.trim().toLowerCase();

      return options.find(
        (option) => option.name.toLowerCase() === wanted || option.optionId === text.trim()
      );
    },
  });

  // Even an Answer naming a permanent option must not grant or deny the entire gateway.
  if (gateway && choice?.kind === "allow_always") return selected(byKind(options, "allow_once"));

  if (gateway && choice?.kind === "reject_always") return selected(byKind(options, "reject_once"));

  return selected(choice);
};

/** The answer the Harness receives, including a rejected option picked by name. */
export const permissionDeclined = (
  options: ReadonlyArray<P.PermissionOption>,
  { outcome }: P.PermissionResponse
) =>
  outcome.outcome === "cancelled" ||
  options.some(
    (option) =>
      option.optionId === outcome.optionId &&
      (option.kind === "reject_once" || option.kind === "reject_always")
  );

interface GatewayRequest {
  readonly gateway: boolean;
  /** The inner tools it needs approval for; null when they can't be told, so nothing is remembered. */
  readonly tools: ReadonlyArray<{ readonly name: string }> | null;
  /** What the approval shows instead of the wrapper. */
  readonly shown: { readonly title: string; readonly input: P.ToolCallFields["rawInput"] } | null;
}

/** agy's gateway runs several Polaris tools under one request, so each is named and remembered. */
const agyGatewayRequest = (
  toolCall: P.ToolCallFields,
  injected: ReadonlySet<string>
): GatewayRequest => {
  if (!injected.has(GATEWAY_NAME) || !mayBeAgyGateway(toolCall))
    return { gateway: false, tools: null, shown: null };
  const calls = agyGatewayCalls(toolCall);

  if (calls === null) return { gateway: true, tools: null, shown: null };

  return {
    gateway: true,
    tools: calls.filter((call) => !agyPreApprovedTarget(call.target)),
    shown: {
      title: [...new Set(calls.map((call) => call.name))].join(", "),
      input:
        calls.length === 1
          ? calls[0].input
          : calls.map(({ name, input }) => ({ tool: name, arguments: input })),
    },
  };
};

const gatewayRequest = (
  harness: AcpHarness,
  toolCall: P.ToolCallFields,
  announced: P.ToolCallFields | undefined,
  injected: ReadonlySet<string>
): GatewayRequest => {
  if (harness.kind === "antigravity") return agyGatewayRequest(toolCall, injected);
  const { gateway, identity } = browserPermission(harness.kind, toolCall, announced, injected);

  return {
    gateway,
    tools: identity === null ? null : [identity],
    shown: identity === null ? null : { title: identity.name, input: identity.input },
  };
};

/** Resolve once, from the original request and the same call's announcement, before asking. */
export const permissionPolicy = (
  harness: AcpHarness,
  mode: PermissionMode,
  params: P.RequestPermissionParams,
  announced: P.ToolCallFields | undefined,
  injected: ReadonlySet<string>,
  approvals: BrowserApprovals
) => {
  const { toolCall, options } = params;
  const { gateway, tools, shown } = gatewayRequest(harness, toolCall, announced, injected);

  // agy says an MCP call is a command, which auto would let through (ENG-1378).
  const kind = harness.kind === "antigravity" && isAgyMcpCall(toolCall) ? "other" : toolCall.kind;

  const preApproved = () =>
    harness.kind === "antigravity"
      ? agyPreApproved(toolCall, injected)
      : harness.preApproved?.(toolCall, injected, announced) === true;

  const remembered = () =>
    tools !== null && tools.length > 0 && tools.every((tool) => approvals.has(tool));

  const automatic = gateway
    ? mode === "full-access" || remembered() || (harness.kind === "antigravity" && preApproved())
    : autoAllowed(mode, kind) || preApproved();

  /** Records a remembered Allow for each inner tool; the Harness itself is only told once. */
  const once = (decision: ApprovalDecision) => {
    const known = allowOnce(options) === null ? null : tools;

    for (const tool of known ?? []) approvals.once(tool, decision);

    return approvals.once(null, decision);
  };

  return {
    once: automatic ? allowOnce(options) : null,
    describe: () => ({
      kind: approvalKind(kind),
      // An inner tool's whole input: a `command` in it isn't the shell command `describe` shows.
      ...(shown === null
        ? describe(toolCall)
        : { title: shown.title, detail: inputDetail(shown.input) }),
    }),
    resolve: (decision: ApprovalDecision) =>
      permissionResponse(options, gateway ? once(decision) : decision, gateway),
  };
};
