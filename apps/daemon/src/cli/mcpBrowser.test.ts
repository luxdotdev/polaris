import { expect, test } from "bun:test";
import { chmod, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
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
    client.send({ id: 2, method: "tools/list", params: { cursor: "page2" } });
    await client.wrote(2);
    expect(client.written[1]).toEqual({
      jsonrpc: "2.0",
      id: 2,
      result: {
        tools: [
          {
            name: "agent_browser_network_requests",
            inputSchema: { properties: { clear: { type: "boolean" } } },
          },
        ],
      },
    });
    const params = { name: "agent_browser_console", arguments: { clear: true } };
    client.send({ id: "call", method: "tools/call", params });
    await client.wrote(4);
    expect(client.written).toContainEqual({
      jsonrpc: "2.0",
      id: "call",
      result: { calls: [params], argv: ["mcp", "--tools", "core,network,debug"] },
    });
    expect(client.written).toContainEqual({
      jsonrpc: "2.0",
      method: "notifications/tools/list_changed",
    });
    client.send({ id: 3, method: "tools/list" });
    await client.wrote(5);
    expect(client.written[4]).toMatchObject({
      id: 3,
      result: { nextCursor: "page2", tools: [{ name: "agent_browser_errors" }] },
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

test("distinguishes malformed JSON from an invalid JSON-RPC request", async () => {
  const client = pipes();

  async function* lines() {
    yield "{";
    yield "null";
  }

  await runMcpBrowser([process.execPath], { ...client.io, lines: lines() }, start);
  expect(client.written).toMatchObject([
    { id: null, error: { code: -32700 } },
    { id: null, error: { code: -32600 } },
  ]);
});

test("only an eval's script is marked for the relay's REPL mode", async () => {
  const client = pipes();
  const sent: unknown[] = [];

  const exit = runMcpBrowser([process.execPath], client.io, () => ({
    request: async (_method, params) => {
      sent.push(params.arguments);

      return {};
    },
    notify: () => {},
    close: () => {},
  }));

  const call = (id: number, name: string, args: Record<string, string>) =>
    client.send({ id, method: "tools/call", params: { name, arguments: args } });

  call(1, "agent_browser_eval", { script: "const n = 1; n" });
  call(2, "agent_browser_wait_for_text", { text: "const n" });
  await client.wrote(2);
  client.send(null);
  await exit;

  expect(sent).toEqual([{ script: "/*polaris:eval*/const n = 1; n" }, { text: "const n" }]);
});

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  test(`${signal} while the Browser backend starts still closes it`, async () => {
    const client = pipes();
    let closed = 0;

    const exit = runMcpBrowser([process.execPath], client.io, () => {
      process.emit(signal);

      return { request: async () => null, notify: () => {}, close: () => void closed++ };
    });

    expect(await exit).toBe(0);
    expect(closed).toBe(1);
  });
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);

    return true;
  } catch {
    return false;
  }
};

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  test.skipIf(process.platform === "win32")(
    `${signal} stops a busy Browser backend even with stdin open`,
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "browser-proxy-"));
      const binary = join(dir, "backend");
      const ready = `${binary}.pid`;
      await Bun.write(binary, '#!/bin/sh\necho $$ > "$0.pid"\nexec sleep 60\n');
      await chmod(binary, 0o700);

      const child = Bun.spawn(
        [process.execPath, join(import.meta.dir, "../main.ts"), "mcp-browser", binary],
        { stdin: "pipe" }
      );

      let pid = 0;

      try {
        while (!pid) {
          await Bun.sleep(10);
          pid = Number(await readFile(ready, "utf8").catch(() => ""));
        }

        expect(pid).toBeGreaterThan(1);
        expect(alive(pid)).toBe(true);
        child.kill(signal);
        expect(await child.exited).toBe(0);

        // The backend sleeps for a minute, so only the proxy can end it within this test's timeout.
        while (alive(pid)) await Bun.sleep(10);
      } finally {
        if (pid > 1 && alive(pid)) process.kill(pid, "SIGKILL");
        child.kill("SIGKILL");
        await child.exited;
        await rm(dir, { recursive: true });
      }
    }
  );
}
