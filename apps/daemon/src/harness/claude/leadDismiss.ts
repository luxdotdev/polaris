/**
 * Defense-in-depth PreToolUse hook for `vulnerability_dismiss` on Claude Code (ADR 0146, V-358):
 * denies calls carrying `agent_id` (a Claude Code Subagent) before the MCP tool executes.
 * `engine/leadDismissCall.ts` independently enforces top-level origin via `parent_tool_use_id`.
 */
import type { HookCallback, HookCallbackMatcher, Options } from "@anthropic-ai/claude-agent-sdk";

const LEAD_DISMISS_MATCHER = "^mcp__polaris(_\\d+)?__vulnerability_dismiss$";

const DENY_REASON =
  "E-LEAD-ONLY: A Harness Subagent cannot dismiss a Vulnerability as the Lead. Propose it with vulnerability_record { id, proposeDismissal: { reason, note } }; only the Lead's own top-level Turn or the user decides.";

export const denySubagentLeadDismiss: HookCallback = async (input) => {
  if (input.hook_event_name !== "PreToolUse" || input.agent_id === undefined) return {};

  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: DENY_REASON,
    },
  };
};

export const leadDismissHookMatchers = (): ReadonlyArray<HookCallbackMatcher> => [
  { matcher: LEAD_DISMISS_MATCHER, hooks: [denySubagentLeadDismiss] },
];

export const applyLeadDismissHooks = (options: Options): void => {
  options.hooks = {
    ...options.hooks,
    PreToolUse: [...(options.hooks?.PreToolUse ?? []), ...leadDismissHookMatchers()],
  };
};
