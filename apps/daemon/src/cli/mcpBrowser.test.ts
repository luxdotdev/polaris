import { expect, test } from "bun:test";
import { join } from "node:path";
import { runMcpBrowser } from "./mcpBrowser.ts";
import { connect, type Connect } from "./mcpGateway/connection.ts";
import { pipes } from "./stdioPipes.testing.ts";

const start: Connect = (spec, exit, changed) => {
  if (!("command" in spec)) throw new Error("Expected stdio");

  return connect(
    { ...spec, args: [join(import.meta.dir, "browserFake.testing.ts"), ...spec.args] },
    exit,
    changed
  );
};

test("initialization preserves negotiation without directing agents to disabled tools", async () => {
  const client = pipes();
  const exit = runMcpBrowser([process.execPath], client.io, start);

  try {
    client.send({ id: 0, method: "initialize" });
    await client.wrote(1);
    expect(client.written[0]).toMatchObject({ id: 0, result: { protocolVersion: "2025-06-18" } });
    expect(JSON.stringify(client.written)).not.toContain("agent_browser_tools_profiles");
  } finally {
    client.send(null);
    await exit;
  }
});

test("filters each catalog page, including after a change, and passes the allowed call through", async () => {
  const client = pipes();
  const exit = runMcpBrowser([process.execPath], client.io, start);

  try {
    client.send({ id: 1, method: "tools/list" });
    await client.wrote(1);
    expect(client.written[0]).toEqual({
      jsonrpc: "2.0",
      id: 1,
      result: {
        nextCursor: "page2",
        tools: [
          {
            name: "agent_browser_console",
            inputSchema: { properties: { clear: { type: "boolean" } } },
          },
        ],
      },
    });
    const params = { name: "agent_browser_console", arguments: { clear: true } };
    client.send({ id: "call", method: "tools/call", params });
    await client.wrote(3);
    expect(client.written).toContainEqual({
      jsonrpc: "2.0",
      id: "call",
      result: { calls: [params], argv: ["mcp", "--tools", "core,network,debug"] },
    });
    expect(client.written).toContainEqual({
      jsonrpc: "2.0",
      method: "notifications/tools/list_changed",
    });
    client.send({ id: 2, method: "tools/list", params: { cursor: "page2" } });
    await client.wrote(4);
    expect(client.written[3]).toMatchObject({
      id: 2,
      result: { tools: [{ name: "agent_browser_network_requests" }] },
    });
  } finally {
    client.send(null);
    await exit;
  }
});

test("direct calls and notifications never send unlisted tools or browser overrides to the child", async () => {
  const client = pipes();
  const exit = runMcpBrowser([process.execPath], client.io, start);

  try {
    const denied = [
      ...[
        "connect",
        "plugin_run",
        "batch",
        "read",
        "profiler_start",
        "tools_profiles",
        "future",
      ].map((name) => ({ name: `agent_browser_${name}` })),
      { name: "constructor" },
      { name: ["agent_browser_click"] },
      { name: "agent_browser_close", arguments: { all: true } },
      { name: "agent_browser_click", arguments: { session: "other" } },
      { name: "agent_browser_open", arguments: { extraArgs: ["--session", "other"] } },
      { name: "agent_browser_select", arguments: { values: ["--namespace"] } },
      { name: "agent_browser_screenshot" },
      { name: "agent_browser_network_har_stop" },
    ];

    client.send({ method: "tools/call", params: { name: "agent_browser_batch" } });

    for (const [id, params] of denied.entries()) {
      client.send({ id, method: "tools/call", params });
      await client.wrote(id + 1);
      expect(client.written[id]).toMatchObject({
        id,
        error: { code: -32602 },
      });
    }

    const params = { name: "agent_browser_tab_list" };
    client.send({ id: "last", method: "tools/call", params });
    await client.wrote(denied.length + 2);
    expect(client.written).toContainEqual({
      jsonrpc: "2.0",
      id: "last",
      result: { calls: [params], argv: ["mcp", "--tools", "core,network,debug"] },
    });
  } finally {
    client.send(null);
    await exit;
  }
});
