/**
 * Antigravity CLI's MCP calls, from requests and updates the real `agy acp` 1.6.3 sent through
 * `polaris mcp-gateway` over synthetic servers (ENG-1378, ENG-1669, ENG-1720).
 */
import { describe, expect, test } from "bun:test";
import { ApprovalDecision, type PermissionMode } from "@polaris/protocol";
import { Schema } from "effect";
import { BrowserApprovals } from "../../cli/mcpGateway/browserIdentity.ts";
import { ANTIGRAVITY } from "./harnesses.ts";
import { permissionPolicy } from "./permissions.ts";
import * as P from "./protocol.ts";
import recorded from "./testing/fixtures/antigravity-1.6.3-gateway.json";

const INJECTED = new Set(["polaris"]);

const ALWAYS: P.PermissionOption = { optionId: "always", name: "Always", kind: "allow_always" };

const decodeRequest = Schema.decodeUnknownSync(P.RequestPermissionParams);

const requests = {
  search: decodeRequest(recorded.permissions.search),
  visualize: decodeRequest(recorded.permissions.visualize),
  batch: decodeRequest(recorded.permissions.batch),
};

const picked = (response: P.PermissionResponse | null) =>
  response?.outcome.outcome === "selected" ? response.outcome.optionId : response?.outcome.outcome;

const session = (mode: PermissionMode = "supervised") => {
  const approvals = new BrowserApprovals();

  return (request: P.RequestPermissionParams, injected: ReadonlySet<string> = INJECTED) =>
    permissionPolicy(ANTIGRAVITY, mode, request, undefined, injected, approvals);
};

/** The recorded call with other inner tools, and an always-allow agy could offer beside its own. */
const calling = (...tools: ReadonlyArray<string>): P.RequestPermissionParams => ({
  ...requests.batch,
  options: [ALWAYS, ...requests.batch.options],
  toolCall: {
    ...requests.batch.toolCall,
    rawInput: {
      ServerName: "polaris",
      ToolName: "call",
      Arguments: { calls: tools.map((tool) => ({ tool, arguments: {} })) },
    },
  },
});

const rawCall = (rawInput: Schema.Json): P.RequestPermissionParams => ({
  ...calling(),
  toolCall: { ...requests.batch.toolCall, rawInput },
});

/** 1.5.21's name for the same call. */
const older = (...tools: ReadonlyArray<string>): P.RequestPermissionParams => ({
  ...calling(),
  toolCall: {
    toolCallId: "c",
    name: "mcp_polaris_call",
    kind: "other",
    rawInput: { calls: tools.map((tool) => ({ tool })), toolSummary: "Run them" },
  },
});

const remember = ApprovalDecision.cases.Allow.make({ remember: true });

describe("approvals", () => {
  test("search and a lone visualize are allowed; the recorded status and browser batch asks", () => {
    const policy = session();

    expect(picked(policy(requests.search).once)).toBe("allow");
    expect(picked(policy(requests.visualize).once)).toBe("allow");
    expect(policy(requests.batch).once).toBeNull();
    expect(policy(requests.visualize, new Set()).once).toBeNull();
  });

  test.each(["auto", "auto-edits", "plan"] as const)(
    "%s doesn't take an MCP call for the shell command agy says it is",
    (mode) => {
      const policy = session(mode);

      const executor = rawCall({ ServerName: "executor", ToolName: "execute", Arguments: {} });

      expect(policy(requests.batch).once).toBeNull();
      expect(policy(requests.batch).describe().kind).toBe("tool");
      expect(policy(executor).once).toBeNull();
    }
  );

  test("the approval names every tool in the batch, and one tool's own input", () => {
    const policy = session();

    expect(policy(requests.batch).describe()).toEqual({
      kind: "tool",
      title: "polaris.status, polaris_browser.get_title",
      detail: JSON.stringify([
        { tool: "polaris.status", arguments: {} },
        { tool: "polaris_browser.get_title", arguments: {} },
      ]),
    });
    expect(policy(requests.visualize).describe()).toEqual({
      kind: "tool",
      title: "polaris.visualize",
      detail: JSON.stringify({ html: "<p>1</p>", title: "One" }),
    });
  });

  test.each([
    ["call_mcp_tool", calling],
    ["mcp_polaris_call", older],
  ] as const)("a remembered Allow on %s covers only the tools it named (V-493)", (_, call) => {
    const policy = session();
    const ask = policy(call("polaris.status", "polaris_browser.get_title"));

    expect(ask.once).toBeNull();
    expect(picked(ask.resolve(remember))).toBe("allow");

    expect(picked(policy(call("polaris.status")).once)).toBe("allow");
    expect(picked(policy(call("mcp__polaris_browser__get_title")).once)).toBe("allow");
    // Pre-approved tools don't stop a remembered one.
    expect(picked(policy(call("polaris.status", "polaris.visualize")).once)).toBe("allow");

    expect(policy(call("polaris.dispatch")).once).toBeNull();
    expect(policy(call("polaris_1.status")).once).toBeNull();
    expect(policy(call("polaris.status", "polaris_browser.agent_browser_eval")).once).toBeNull();
    expect(session()(call("polaris.status")).once).toBeNull();
  });

  test("an Allow that isn't remembered covers one call", () => {
    const policy = session();
    const allow = ApprovalDecision.cases.Allow.make({ remember: false });

    expect(picked(policy(calling("polaris.status")).resolve(allow))).toBe("allow");
    expect(policy(calling("polaris.status")).once).toBeNull();
  });

  test.each([
    ["no readable input", rawCall("calls")],
    ["no calls", calling()],
    ["an entry naming no tool", calling("polaris.status", "status")],
    ["no name", { ...calling("polaris.status"), toolCall: { toolCallId: "c" } }],
  ])("a gateway request with %s is asked each time and never allowed for good", (_, request) => {
    const policy = session("auto");
    const answer = ApprovalDecision.cases.Answer.make({ text: ALWAYS.name });

    expect(picked(policy(request).resolve(remember))).toBe("allow");
    expect(picked(policy(request).resolve(answer))).toBe("allow");
    expect(policy(request).once).toBeNull();
  });

  test("another server's call and agy's own tools keep the always-allow agy offers", () => {
    const executor = rawCall({ ServerName: "executor", ToolName: "execute", Arguments: {} });

    const command = {
      ...calling(),
      toolCall: { toolCallId: "c", name: "run_command", kind: "execute" as const },
    };

    expect(picked(session()(executor).resolve(remember))).toBe("always");
    expect(picked(session()(command).resolve(remember))).toBe("always");
    expect(picked(session("auto")(command).once)).toBe("allow");
  });
});
