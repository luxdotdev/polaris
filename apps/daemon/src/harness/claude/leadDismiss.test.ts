/** V-358: Claude Code PreToolUse hook denies Subagent calls to `vulnerability_dismiss`. */
import { expect, test } from "bun:test";
import type { Options, PreToolUseHookInput } from "@anthropic-ai/claude-agent-sdk";
import { applyLeadDismissHooks, denySubagentLeadDismiss } from "./leadDismiss.ts";

const hookInput = (overrides: Partial<PreToolUseHookInput> = {}): PreToolUseHookInput => ({
  hook_event_name: "PreToolUse",
  session_id: "claude-1",
  transcript_path: "/tmp/transcript.jsonl",
  cwd: "/code/ws",
  tool_name: "mcp__polaris__vulnerability_dismiss",
  tool_input: { id: "V-1", reason: "false-positive", note: "Checked." },
  tool_use_id: "toolu_1",
  ...overrides,
});

const signal = new AbortController().signal;

test("denies a Claude Code Subagent call (agent_id present) with E-LEAD-ONLY", async () => {
  const result = await denySubagentLeadDismiss(
    hookInput({ agent_id: "agent-sub-1", agent_type: "general-purpose" }),
    "toolu_1",
    { signal }
  );

  expect(result).toMatchObject({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
    },
  });

  if ("hookSpecificOutput" in result && result.hookSpecificOutput?.hookEventName === "PreToolUse")
    expect(result.hookSpecificOutput.permissionDecisionReason).toContain("E-LEAD-ONLY");
});

test("allows a top-level Lead call (no agent_id) to reach the MCP verifier", async () => {
  const result = await denySubagentLeadDismiss(hookInput(), "toolu_1", { signal });

  expect(result).toEqual({});
});

test("applyLeadDismissHooks appends a PreToolUse matcher matching polaris and polaris_N servers", () => {
  const options: Options = { hooks: { PreToolUse: [{ matcher: "Bash", hooks: [] }] } };

  applyLeadDismissHooks(options);

  const matchers = options.hooks?.PreToolUse ?? [];

  expect(matchers).toHaveLength(2);
  const pattern = new RegExp(matchers[1]!.matcher!);

  expect(pattern.test("mcp__polaris__vulnerability_dismiss")).toBe(true);
  expect(pattern.test("mcp__polaris_1__vulnerability_dismiss")).toBe(true);
  expect(pattern.test("mcp__other__vulnerability_dismiss")).toBe(false);
});
