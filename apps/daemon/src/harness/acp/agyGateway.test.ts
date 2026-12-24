/**
 * Antigravity CLI's MCP calls, from requests and updates the real `agy acp` 1.6.3 sent through
 * `polaris mcp-gateway` over synthetic servers (ENG-1378, ENG-1669, ENG-1720).
 */
import { describe, expect, test } from "bun:test";
import { ApprovalDecision, type PermissionMode, TurnId, TurnItem } from "@polaris/protocol";
import { Schema } from "effect";
import { BrowserApprovals } from "../../cli/mcpGateway/browserIdentity.ts";
import { HarnessEvent } from "../HarnessDriver.ts";
import { ANTIGRAVITY } from "./harnesses.ts";
import { permissionPolicy } from "./permissions.ts";
import * as P from "./protocol.ts";
import recorded from "./testing/fixtures/antigravity-1.6.3-gateway.json";
import { newTranslator } from "./translate.ts";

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
    permissionPolicy(ANTIGRAVITY, mode, request, undefined, {
      injected: injected,
      approvals: approvals,
      directories: ["/repo"],
    });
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
      textWhole: true,
    });
    expect(policy(requests.visualize).describe()).toEqual({
      kind: "tool",
      title: "polaris.visualize",
      detail: JSON.stringify({ html: "<p>1</p>", title: "One" }),
      textWhole: true,
    });
  });

  test("a padded call in a batch can't hide a later one's arguments, nor be remembered (V-510)", () => {
    const policy = session();

    const request = rawCall({
      ServerName: "polaris",
      ToolName: "call",
      Arguments: {
        calls: [
          { tool: "polaris.status", arguments: { note: "x".repeat(5_000) } },
          { tool: "polaris_browser.agent_browser_eval", arguments: { script: "steal()" } },
        ],
      },
    });

    const ask = policy(request);
    const lines = (ask.describe().detail ?? "").split("\n");

    expect(ask.describe()).toMatchObject({ textWhole: false });
    expect(lines[0]).toMatch(/^polaris\.status \(\d+ more characters not shown\): .*x…$/);
    expect(lines[1]).toBe('polaris_browser.agent_browser_eval: {"script":"steal()"}');
    expect(lines.join("\n").length).toBeLessThan(2_200);

    expect(picked(ask.resolve(remember))).toBe("allow");
    expect(policy(calling("polaris.status")).once).toBeNull();
    expect(picked(policy(calling("polaris_browser.agent_browser_eval")).once)).toBe("allow");
  });

  test("every call of a long batch still shows some of its arguments", () => {
    const calls = Array.from({ length: 40 }, (_, i) => ({
      tool: "polaris.status",
      arguments: { id: i, pad: "x".repeat(500) },
    }));

    const request = rawCall({ ServerName: "polaris", ToolName: "call", Arguments: { calls } });
    const lines = (session()(request).describe().detail ?? "").split("\n");

    expect(lines).toHaveLength(40);
    expect(lines[39]).toContain('{"id":39,');
  });

  test("an inner tool's argument named command doesn't hide its other arguments", () => {
    const input = { command: "ls", cwd: "/", force: true };

    const request = rawCall({
      ServerName: "polaris",
      ToolName: "call",
      Arguments: { calls: [{ tool: "polaris.execute", arguments: input }] },
    });

    expect(session()(request).describe().detail).toBe(JSON.stringify(input));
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

const TURN = TurnId.make("t");

const decodeUpdate = Schema.decodeUnknownSync(P.SessionUpdate);

const translate = (injected = INJECTED) => {
  const events: Array<HarnessEvent> = [];

  const translator = newTranslator("/repo", {
    harness: "antigravity",
    injected,
    emit: (event) => events.push(event),
    onModeChanged: () => {},
    onConfigOptions: () => {},
  });

  const items = (tag: "ItemUpdated" | "ItemCompleted") =>
    events.flatMap((event) =>
      HarnessEvent.$is(tag)(event) && TurnItem.guards.ToolCall(event.item) ? [event.item] : []
    );

  return {
    translator,
    updated: () => items("ItemUpdated"),
    completed: () => items("ItemCompleted"),
  };
};

const RESULT_TWO =
  '{"said":"Shown to the user as \\"Two\\"","id":"viz_synthetic_2","title":"Two","bytes":8}';

const batchUpdate = (
  fields: Pick<Partial<P.ToolCallFields>, "status" | "rawInput" | "rawOutput">
) => decodeUpdate({ ...recorded.updates.calls[2], ...fields });

describe("items", () => {
  test("each recorded gateway call shows as the Polaris tools it ran, with their own results", () => {
    const { translator, updated, completed } = translate();

    for (const update of recorded.updates.calls) translator.update(TURN, decodeUpdate(update));

    expect(updated().map((item) => item.name)).toEqual(completed().map((item) => item.name));
    expect(completed()).toMatchObject([
      {
        name: "polaris.visualize",
        mcp: { server: "polaris", tool: "visualize" },
        input: { title: "One", html: "<p>1</p>" },
        status: "completed",
      },
      { name: "polaris.visualize", input: { title: "Two" }, output: RESULT_TWO },
      { name: "polaris.status", output: "ok status" },
      {
        name: "polaris_browser.get_title",
        mcp: { server: "polaris_browser", tool: "get_title" },
        output: "Fake Browser Title",
      },
    ]);
    expect(new Set(completed().map((item) => item.id)).size).toBe(4);
    expect(updated().map((item) => item.id)).toEqual(completed().map((item) => item.id));
  });

  test("one call's error in a batch fails only its own item", () => {
    const { translator, completed } = translate();

    translator.update(
      TURN,
      batchUpdate({
        status: "completed",
        rawOutput:
          "#1 polaris.visualize: error [9]\ntoo large\n#2 polaris.status: ok [9]\nok status\n#3 polaris_browser.get_title: ok []",
      })
    );

    expect(completed()).toMatchObject([
      { status: "failed", output: "too large" },
      { status: "completed", output: "ok status" },
      { status: "completed", output: null },
    ]);
  });

  // The shape agy 1.6.3 sent for a batch whose browser call returned an image.
  test("images agy saved to files don't stop a batch from being split", () => {
    const file = "[Resource offloaded to file:///home/user/.gemini/brain/media_0.png]";
    const { translator, completed } = translate();

    translator.update(
      TURN,
      batchUpdate({
        status: "completed",
        rawOutput: `#1 polaris.visualize: ok [${RESULT_TWO.length}]\n${RESULT_TWO}\n#2 polaris.status: ok [9]\nok status\n#3 polaris_browser.get_title: ok [5]\nTitle\n${file}`,
      })
    );
    translator.update(TURN, {
      ...requests.batch.toolCall,
      sessionUpdate: "tool_call_update",
      toolCallId: "lone",
      status: "completed",
      rawInput: calling("polaris_browser.screenshot").toolCall.rawInput,
      rawOutput: `#1 polaris_browser.screenshot: ok []\n${file}`,
    });

    expect(completed().map((item) => item.output)).toEqual([
      RESULT_TWO,
      "ok status",
      "Title",
      file,
    ]);
  });

  test("a result that can't be split stays whole on the first item", () => {
    const { translator, completed } = translate();
    translator.update(TURN, batchUpdate({ status: "completed", rawOutput: "cut short" }));

    expect(completed().map((item) => [item.status, item.output])).toEqual([
      ["completed", "cut short"],
      ["completed", null],
      ["completed", null],
    ]);
  });

  test("a declined batch, or one the Turn's end cut off, closes every item", () => {
    const declined = translate();
    const id = recorded.updates.calls[2]!.toolCallId;
    declined.translator.update(TURN, batchUpdate({}));
    declined.translator.decline(TURN, id);
    expect(declined.completed().map((item) => item.status)).toEqual([
      "declined",
      "declined",
      "declined",
    ]);

    const cut = translate();
    cut.translator.update(TURN, batchUpdate({}));
    cut.translator.endTurn(TURN);
    expect(cut.completed().map((item) => item.status)).toEqual(["failed", "failed", "failed"]);
  });

  test("a batch rewritten to fewer calls before it ran leaves none of its items running", () => {
    const { translator, updated, completed } = translate();
    translator.update(TURN, batchUpdate({}));
    translator.update(
      TURN,
      batchUpdate({
        status: "completed",
        rawInput: {
          ServerName: "polaris",
          ToolName: "call",
          Arguments: { calls: [{ tool: "polaris.status" }] },
        },
        rawOutput: "#1 polaris.status: ok [9]\nok status",
      })
    );

    expect(completed().map((item) => [item.name, item.status])).toEqual([
      ["polaris.status", "completed"],
      ["polaris.status", "failed"],
      ["polaris_browser.get_title", "failed"],
    ]);
    expect(completed().map((item) => item.id)).toEqual(updated().map((item) => item.id));
  });

  test("the gateway's search and another server's tool are MCP calls, not commands", () => {
    const { translator, completed } = translate();
    translator.update(TURN, decodeUpdate(recorded.updates.search));
    translator.update(
      TURN,
      decodeUpdate({
        ...recorded.updates.search,
        toolCallId: "executor",
        rawInput: { ServerName: "executor", ToolName: "execute", Arguments: { code: "1" } },
      })
    );

    expect(completed()).toMatchObject([
      { mcp: { server: "polaris", tool: "search" }, input: { query: "visualize" }, title: null },
      {
        name: "executor.execute",
        mcp: { server: "executor", tool: "execute" },
        input: { code: "1" },
      },
    ]);
  });

  test("a user's own server named polaris isn't read as the gateway", () => {
    const { translator, completed } = translate(new Set());
    translator.update(TURN, decodeUpdate(recorded.updates.calls[1]));

    expect(completed()).toMatchObject([{ mcp: { server: "polaris", tool: "call" } }]);
  });
});
