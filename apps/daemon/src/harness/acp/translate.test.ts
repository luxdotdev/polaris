import { TurnItem } from "@polaris/protocol";
import { describe, expect, test } from "bun:test";
import { Schema } from "effect";
import antigravityCall from "../../cli/mcpGateway/testing/antigravity-1.5.27-call.json";
import { type ToolKind, ToolCallFields } from "./protocol.ts";
import { toolCallItem } from "./translate.ts";

const call = (kind: ToolKind, title: string) =>
  toolCallItem(
    {
      fields: { toolCallId: "t1", kind, title, status: "completed", rawInput: { q: "x" } },
      declined: false,
    },
    "/repo"
  );

const expected = (kind: "search" | "other", title: string) =>
  TurnItem.cases.ToolCall.make({
    id: "t1",
    name: title,
    kind,
    title,
    input: { q: "x" },
    output: null,
    status: "completed",
  });

describe("toolCallItem", () => {
  test.each<[ToolKind, string, "search" | "other"]>([
    ["search", "Find usages of foo", "search"],
    ["think", "Ponder", "other"],
  ])(
    "ACP's %s keeps its title; a Tool Run counts only the kinds it knows",
    (kind, title, mapped) => {
      expect(call(kind, title)).toEqual(expected(mapped, title));
    }
  );

  // Captured via `agy acp --disable-telemetry` using runMcpGateway over stdio with a synthetic backend (ENG-1378).
  test("Antigravity 1.5.27 completion identifies the gateway rather than a command", () => {
    const fields = Schema.decodeUnknownSync(ToolCallFields)(antigravityCall);
    const item = toolCallItem({ fields, declined: false }, "/repo", { harness: "antigravity" });

    expect(TurnItem.guards.ToolCall(item)).toBe(true);
    expect(item).toMatchObject({
      mcp: { server: "polaris", tool: "call" },
      input: { calls: [{ tool: "polaris.subagent", arguments: {} }] },
      output: antigravityCall.rawOutput,
      status: "completed",
    });
  });
});

test.each([
  ["fx", "mcp_polaris_browser_call"],
  ["muse", "mcp__polaris_browser__call"],
] as const)("%s shows the inner Browser identity and arguments", (harness, name) => {
  const rawInput = {
    calls: [{ tool: "polaris_browser.open", arguments: { url: "https://example.org" } }],
  };

  const fields = { toolCallId: "c", name, rawInput, kind: "other" } as const;

  const announcement = {
    ...fields,
    _meta: { fx: { toolCall: { mcp: { server: "polaris_browser", tool: "call" } } } },
  };

  expect(
    toolCallItem({ fields, announcement, declined: false }, "/repo", {
      harness,
      injected: new Set(["polaris_browser"]),
    })
  ).toMatchObject({
    name: "polaris_browser.open",
    title: null,
    kind: "mcp",
    mcp: { server: "polaris_browser", tool: "open" },
    input: { url: "https://example.org" },
  });
});

test.each([
  ["fx", "mcp_polaris_browser_call", true],
  ["muse", "mcp__polaris_browser__call", false],
  ["copilot", "polaris_browser_call", true],
] as const)("%s keeps an unverified call raw in the transcript", (harness, name, injected) => {
  const rawInput = { calls: [{ tool: "polaris_browser.agent_browser_get_title" }] };
  const fields = { toolCallId: "c", name, rawInput, kind: "other" } as const;

  const announcement = {
    ...fields,
    _meta: { fx: { toolCall: { mcp: { server: "polaris", tool: "browser_call" } } } },
  };

  expect(
    toolCallItem({ fields, announcement, declined: false }, "/repo", {
      harness,
      injected: new Set(injected ? ["polaris_browser"] : []),
    })
  ).toMatchObject({ name, input: rawInput, mcp: null });
});
