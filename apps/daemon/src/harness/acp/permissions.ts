/**
 * `session/request_permission` as Needs You: which requests Polaris answers by
 * the session's permission mode, how a request reads as an approval, and which
 * of the agent's options a decision picks.
 */
import { ApprovalDecision, type ApprovalKind, type PermissionMode } from "@polaris/protocol";
import type { BrowserApprovals } from "../../cli/mcpGateway/browserIdentity.ts";
import { browserCall, browserPermission } from "./browserCall.ts";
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
  const { gateway, identity } = browserPermission(harness.kind, toolCall, announced, injected);

  const automatic = gateway
    ? mode === "full-access" || approvals.has(identity)
    : autoAllowed(mode, toolCall.kind) ||
      harness.preApproved?.(toolCall, injected, announced) === true;

  return {
    once: automatic ? allowOnce(options) : null,
    describe: () => {
      const display = identity ?? browserCall(toolCall, harness.kind);

      return describe(
        display === null ? toolCall : { ...toolCall, title: display.name, rawInput: display.input }
      );
    },
    resolve: (decision: ApprovalDecision) =>
      permissionResponse(
        options,
        gateway
          ? approvals.once(allowOnce(options) === null ? null : identity, decision)
          : decision,
        gateway
      ),
  };
};
