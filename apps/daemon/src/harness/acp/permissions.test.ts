import { ApprovalDecision } from "@polaris/protocol";
import { expect, test } from "bun:test";
import { cursorPreApproved as preApproved, mcpTool } from "./harnesses.ts";
import { allowOnce, permissionResponse } from "./permissions.ts";
import type * as P from "./protocol.ts";
import { CURSOR_SHELL_PERMISSION, cursorMcpPermission, cursorMcpUpdate } from "./testing/cursor.ts";

const INJECTED = new Set(["polaris", "polaris_1", "polaris_browser", "polaris_desktop"]);

const ONCE: P.PermissionOption = { optionId: "once", name: "Allow", kind: "allow_once" };

const ALWAYS: P.PermissionOption = {
  optionId: "always",
  name: "Always allow",
  kind: "allow_always",
};

const REJECT: P.PermissionOption = { optionId: "no", name: "Reject", kind: "reject_once" };

const picked = (response: P.PermissionResponse | null) =>
  response?.outcome.outcome === "selected" ? response.outcome.optionId : response?.outcome.outcome;

test("an Allow that isn't remembered never picks the agent's always-allow", () => {
  const allow = ApprovalDecision.cases.Allow.make({ remember: false });

  expect(picked(permissionResponse([ONCE, ALWAYS, REJECT], allow))).toBe("once");
  expect(picked(permissionResponse([ALWAYS, REJECT], allow))).toBe("cancelled");
});

test("a remembered Allow picks always-allow", () => {
  const allow = ApprovalDecision.cases.Allow.make({ remember: true });

  expect(picked(permissionResponse([ONCE, ALWAYS], allow))).toBe("always");
});

test("the permission mode allows once only, and asks when the agent offers no once-only allow", () => {
  expect(picked(allowOnce([ALWAYS, ONCE]))).toBe("once");
  expect(allowOnce([ALWAYS, REJECT])).toBeNull();
});

test.each([
  ["a Polaris server's visualize", "polaris", "visualize", true],
  ["a second attachment's verdict", "polaris_1", "verdict", true],
  ["any computer use tool", "polaris_desktop", "click", true],
  ["a Polaris server's other tools", "polaris", "progress", false],
  ["the Browser's tools", "polaris_browser", "agent_browser_open", false],
  ["another server's visualize", "polarisx", "visualize", false],
] as const)(
  "Cursor CLI's MCP permission request: %s is pre-approved: %p",
  (_, server, tool, expected) => {
    expect(preApproved(cursorMcpPermission(server, tool), INJECTED)).toBe(expected);
    expect(preApproved(cursorMcpUpdate(server, tool), INJECTED)).toBe(expected);
  }
);

test("a server or tool with a hyphen is read from Cursor CLI's title whole", () => {
  expect(mcpTool(cursorMcpPermission("my-server", "do-thing"))).toEqual({
    server: "my-server",
    tool: "do-thing",
  });
});

test("a shell request, or a title that only looks like an MCP call, isn't pre-approved", () => {
  expect(preApproved(CURSOR_SHELL_PERMISSION, INJECTED)).toBe(false);
  expect(preApproved({ toolCallId: "x", title: "polaris: visualize" }, INJECTED)).toBe(false);
});

test("only an MCP call on a server this session was handed is pre-approved", () => {
  const visualize = cursorMcpPermission("polaris", "visualize");

  expect(preApproved(visualize, new Set(["polaris_desktop"]))).toBe(false);
  expect(preApproved({ ...visualize, kind: "execute" }, INJECTED)).toBe(false);
  expect(
    preApproved({ ...cursorMcpUpdate("polaris_desktop", "click"), kind: "edit" }, INJECTED)
  ).toBe(false);
  expect(mcpTool({ toolCallId: "x", title: "Edit File" })).toBeNull();
});
