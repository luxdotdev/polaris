import { ApprovalDecision } from "@polaris/protocol";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Schema } from "effect";
import { BrowserApprovals } from "../../cli/mcpGateway/browserIdentity.ts";
import { agyPreApproved } from "./agyMcp.ts";
import {
  FX,
  CURSOR,
  COPILOT,
  MUSE,
  cursorPreApproved as preApproved,
  mcpTool,
} from "./harnesses.ts";
import { allowOnce, permissionPolicy, permissionResponse } from "./permissions.ts";
import * as P from "./protocol.ts";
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

/** Requests the real `agy acp` 1.5.21 sent through the gateway: a search, and a call. */
const [agySearch, agyCall] = Schema.decodeUnknownSync(Schema.Array(P.RequestPermissionParams))(
  JSON.parse(
    readFileSync(
      join(import.meta.dir, "testing/fixtures/antigravity-gateway-permissions.json"),
      "utf8"
    )
  )
).map((request) => request.toolCall);

const GATEWAY = new Set(["polaris"]);

const agyCallOf = (...tools: ReadonlyArray<string>): P.ToolCallFields => ({
  ...agyCall!,
  rawInput: { calls: tools.map((tool) => ({ tool, arguments: {} })), toolSummary: "Run them" },
});

test("Antigravity CLI's gateway search and describe are pre-approved; they only read", () => {
  expect(agyPreApproved(agySearch!, GATEWAY)).toBe(true);
  expect(agyPreApproved({ ...agySearch!, name: "mcp_polaris_describe" }, GATEWAY)).toBe(true);
});

test.each([
  ["the recorded status, browser and progress calls", null, false],
  ["visualize alone", ["polaris.visualize"], true],
  [
    "a second attachment's visualize and computer use",
    ["polaris_1.visualize", "polaris_desktop.click"],
    true,
  ],
  ["Claude Code's name for computer use", ["mcp__polaris_desktop__snapshot"], true],
  [
    "visualize beside a browser tool",
    ["polaris.visualize", "polaris_browser.agent_browser_open"],
    false,
  ],
  ["another server's visualize", ["polarisx.visualize"], false],
  ["no calls", [], false],
] as const)("Antigravity CLI's gateway call with %s is pre-approved: %p", (_, tools, expected) => {
  expect(agyPreApproved(tools === null ? agyCall! : agyCallOf(...tools), GATEWAY)).toBe(expected);
});

test("agy's gateway pre-approvals need the gateway handed to this session and an MCP call", () => {
  const visualize = agyCallOf("polaris.visualize");

  expect(agyPreApproved(visualize, new Set(["polaris_desktop"]))).toBe(false);
  expect(agyPreApproved({ ...visualize, kind: "execute" }, GATEWAY)).toBe(false);
  expect(agyPreApproved({ ...agySearch!, name: "mcp_polaris_visualize" }, GATEWAY)).toBe(false);
  expect(agyPreApproved({ ...visualize, rawInput: '{"calls":[]}' }, GATEWAY)).toBe(false);
});

const supervised = (
  name: string,
  kind: P.ToolKind,
  options: readonly P.PermissionOption[] = [ONCE, ALWAYS],
  fields: Partial<P.ToolCallFields> = {}
) =>
  permissionPolicy(
    FX,
    "supervised",
    { sessionId: "s", options, toolCall: { toolCallId: "id", name, kind, ...fields } },
    undefined,
    { injected: INJECTED, approvals: new BrowserApprovals(), directories: ["/repo"] }
  );

const browser = "mcp_polaris_browser_call";

test.each(["read", "search"] as const)("supervised asks for a Browser call labelled %s", (kind) => {
  expect(supervised(browser, kind).once).toBeNull();
});

test("supervised still allows a plain read and honors native answers outside the gateway", () => {
  const file = { rawInput: { path: "notes.txt" } };
  expect(picked(supervised("read_file", "read", [ONCE, ALWAYS], file).once)).toBe("once");
  const answer = ApprovalDecision.cases.Answer.make({ text: ALWAYS.name });
  const edit = supervised("edit_file", "edit", [ONCE, ALWAYS], file);
  expect(picked(edit.resolve(answer))).toBe("always");
});

test.each([ALWAYS.name, ALWAYS.optionId])("a Browser answer of %s only allows once", (text) => {
  const answer = ApprovalDecision.cases.Answer.make({ text });
  expect(picked(supervised(browser, "other").resolve(answer))).toBe("once");
  expect(picked(supervised(browser, "other", [ALWAYS]).resolve(answer))).toBe("cancelled");
});

test("a Browser rejection never picks a permanent option", () => {
  const rejectAlways: P.PermissionOption = {
    optionId: "never",
    name: "Never",
    kind: "reject_always",
  };

  const answer = ApprovalDecision.cases.Answer.make({ text: "never" });
  expect(picked(supervised(browser, "other", [rejectAlways, REJECT]).resolve(answer))).toBe("no");
  expect(picked(supervised(browser, "other", [rejectAlways]).resolve(answer))).toBe("cancelled");
});

test.each([FX, MUSE])(
  "$kind: only a verified single Browser target can reuse its approval",
  (harness) => {
    const approvals = new BrowserApprovals();

    const policy = (tools: string[], injected = INJECTED, server = "polaris_browser") => {
      const toolCall = {
        toolCallId: "id",
        kind: "other",
        name: harness === FX ? "mcp_polaris_browser_call" : "mcp__polaris_browser__call",
        rawInput: { calls: tools.map((tool) => ({ tool })) },
      } as const;

      const announcement = {
        ...toolCall,
        _meta: { fx: { toolCall: { mcp: { server, tool: "call" } } } },
      };

      return permissionPolicy(
        harness,
        "auto",
        { sessionId: "s", options: [ONCE, ALWAYS], toolCall },
        announcement,
        { injected: injected, approvals: approvals, directories: ["/repo"] }
      );
    };

    const open = "polaris_browser.open";
    const ask = policy([open]);
    expect(ask.once).toBeNull();
    expect(ask.describe().title).toBe(open);
    expect(picked(ask.resolve(ApprovalDecision.cases.Allow.make({ remember: true })))).toBe("once");
    expect(picked(policy(["mcp__polaris_browser__open"]).once)).toBe("once");
    expect(policy([open], new Set()).once).toBeNull();
    expect(policy([open, "polaris_browser.click"]).once).toBeNull();
    expect(policy(["polaris_desktop.open"]).once).toBeNull();

    if (harness === FX) expect(policy([open], INJECTED, "another").once).toBeNull();
  }
);

test("Copilot never reuses an unverified Browser identity or sends always", () => {
  const approvals = new BrowserApprovals();

  const toolCall = {
    toolCallId: "c",
    kind: "other",
    name: "polaris_browser_call",
    rawInput: { calls: [{ tool: "polaris_browser.open" }] },
  } as const;

  const policy = () =>
    permissionPolicy(
      COPILOT,
      "supervised",
      { sessionId: "s", options: [ONCE, ALWAYS], toolCall },
      undefined,
      { injected: INJECTED, approvals: approvals, directories: ["/repo"] }
    );

  expect(picked(policy().resolve(ApprovalDecision.cases.Allow.make({ remember: true })))).toBe(
    "once"
  );
  expect(policy().once).toBeNull();
});

const rawInput = { calls: [{ tool: "polaris_browser.agent_browser_get_title" }] };

const remember = ApprovalDecision.cases.Allow.make({ remember: true });

test.each([
  [FX, { rawInput }],
  [CURSOR, { title: "Run tool", rawInput }],
  [COPILOT, { rawInput }],
  [COPILOT, { kind: "execute", rawInput }],
  [FX, { title: "MCP: Polaris-Browser / CALL" }],
  [CURSOR, { title: "Invoke MCP tool" }],
  [COPILOT, { name: "call" }],
  [COPILOT, { kind: "read", name: "browser_call" }],
  [COPILOT, { name: "tool_use" }],
  [COPILOT, { name: "tool_use", rawInput: { command: "bun test" } }],
  [COPILOT, { kind: "other", name: "tool_use", rawInput: { command: "bun test" } }],
  [COPILOT, { kind: "fetch", name: "tool_use", rawInput: { url: "https://example.test" } }],
] as const)("%s limits an ambiguous Browser request %j to one use", (harness, fields) => {
  const policy = permissionPolicy(
    harness,
    "auto",
    { sessionId: "s", options: [ONCE, ALWAYS], toolCall: { toolCallId: "c", ...fields } },
    undefined,
    { injected: INJECTED, approvals: new BrowserApprovals(), directories: ["/repo"] }
  );

  expect(picked(policy.resolve(remember))).toBe("once");
  expect(policy.once).toBeNull();
});

test.each([
  ["execute", { rawInput: { command: "bun test" } }],
  ["edit", { content: [{ type: "diff", path: "/w/a.ts", oldText: "a", newText: "b" }] }],
  ["read", { locations: [{ path: "/w/a.ts" }] }],
] as const)("Copilot's own %s tool keeps its remembered Allow", (kind, fields) => {
  const policy = permissionPolicy(
    COPILOT,
    "supervised",
    {
      sessionId: "s",
      options: [ONCE, ALWAYS],
      toolCall: { toolCallId: "c", name: "tool", kind, ...fields },
    },
    undefined,
    { injected: INJECTED, approvals: new BrowserApprovals(), directories: ["/repo"] }
  );

  expect(picked(policy.resolve(remember))).toBe("always");
  expect(picked(policy.once)).toBe(kind === "read" ? "once" : undefined);
});

const gatewayCall = { calls: [{ tool: "polaris_browser.agent_browser_get_title" }] };

const UNRECOGNIZED: ReadonlyArray<Partial<P.ToolCallFields>> = [
  {
    name: "mcp_tool",
    kind: "other",
    rawInput: { server: "polaris_browser", tool: "call", arguments: gatewayCall },
  },
  { name: "tool_use", kind: "other" },
  { name: "pb_call", rawInput: { input: gatewayCall } },
  { name: "browser_call", kind: "read" },
  { name: "tool_use", kind: "read", rawInput: { path: "a.ts", input: { args: gatewayCall } } },
  { name: "tool_use", kind: "search", rawInput: { query: "a", steps: [gatewayCall] } },
  { name: "tool_use", kind: "other", rawInput: { command: "bun test" } },
  { name: "mcp_other_tool", kind: "other" },
];

test.each([FX, CURSOR, MUSE].flatMap((harness) => UNRECOGNIZED.map((f) => [harness, f] as const)))(
  "%s answers a request it can't recognize once only: %j",
  (harness, fields) => {
    const policy = permissionPolicy(
      harness,
      "auto",
      { sessionId: "s", options: [ONCE, ALWAYS], toolCall: { toolCallId: "c", ...fields } },
      undefined,
      { injected: INJECTED, approvals: new BrowserApprovals(), directories: ["/repo"] }
    );

    expect(policy.once).toBeNull();
    expect(picked(policy.resolve(remember))).toBe("once");
    expect(picked(policy.resolve(ApprovalDecision.cases.Answer.make({ text: ALWAYS.name })))).toBe(
      "once"
    );
  }
);

const otherServer = { server: "fixture", tool: "lookup" };

test.each([
  [FX, { name: "shell", kind: "execute", rawInput: { action: "run", command: "ls" } }, undefined],
  [FX, { name: "edit_file", kind: "edit", rawInput: { path: "notes.txt" } }, undefined],
  [FX, { name: "grep", kind: "search", rawInput: { pattern: "pear" } }, undefined],
  [MUSE, { name: "web_fetch", kind: "fetch", rawInput: { url: "https://a.test" } }, undefined],
  [
    FX,
    { name: "mcp_fixture_lookup", kind: "other", rawInput: { text: "pear" } },
    { toolCallId: "c", _meta: { fx: { toolCall: { mcp: otherServer } } } },
  ],
  [MUSE, { name: "mcp__fixture__lookup", kind: "other" }, undefined],
  [CURSOR, cursorMcpPermission("fixture", "lookup"), undefined],
  [CURSOR, CURSOR_SHELL_PERMISSION, undefined],
] as const)("%s keeps a remembered Allow for what it recognizes: %j", (harness, fields, known) => {
  const policy = permissionPolicy(
    harness,
    "auto",
    { sessionId: "s", options: [ONCE, ALWAYS], toolCall: { ...fields, toolCallId: "c" } },
    known,
    { injected: INJECTED, approvals: new BrowserApprovals(), directories: ["/repo"] }
  );

  expect(picked(policy.resolve(remember))).toBe("always");
  expect(policy.once === null).toBe(fields.kind === "other");
});

test("without the Browser, a request that isn't recognized is the Harness's to remember", () => {
  const policy = permissionPolicy(
    FX,
    "supervised",
    {
      sessionId: "s",
      options: [ONCE, ALWAYS],
      toolCall: { toolCallId: "c", name: "tool_use", kind: "other" },
    },
    undefined,
    { injected: new Set(["polaris"]), approvals: new BrowserApprovals(), directories: ["/repo"] }
  );

  expect(picked(policy.resolve(remember))).toBe("always");
});

test("a colliding fx name leaves the approval title and input intact", () => {
  const toolCall = { toolCallId: "c", name: browser, kind: "other", rawInput } as const;

  const announced = {
    ...toolCall,
    _meta: { fx: { toolCall: { mcp: { server: "polaris", tool: "browser_call" } } } },
  };

  const policy = permissionPolicy(
    FX,
    "supervised",
    { sessionId: "s", options: [ONCE, ALWAYS], toolCall },
    announced,
    { injected: INJECTED, approvals: new BrowserApprovals(), directories: ["/repo"] }
  );

  expect(policy.describe()).toEqual({
    kind: "tool",
    title: browser,
    detail: JSON.stringify(rawInput),
    textWhole: true,
  });
});

test("ACP's argv display is not an exact shell command (V-542)", () => {
  const policy = permissionPolicy(
    COPILOT,
    "supervised",
    {
      sessionId: "s",
      options: [ONCE, ALWAYS],
      toolCall: {
        toolCallId: "c",
        kind: "execute",
        title: "Print one argument",
        rawInput: { command: ["echo", "one argument"] },
      },
    },
    undefined,
    { injected: INJECTED, approvals: new BrowserApprovals(), directories: ["/repo"] }
  );

  expect(policy.describe()).toEqual({
    kind: "command",
    title: "Print one argument",
    detail: "echo one argument",
    textWhole: true,
  });
});
