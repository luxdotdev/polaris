import { afterEach, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "../../platform/tempDir.testing.ts";
import { arrayOf, isObject, type Json, type JsonObject, parseJson, stringOf } from "../mcpWire.ts";
import { pipes } from "../stdioPipes.testing.ts";
import type { BackendSpec } from "./file.ts";
import { runMcpGateway } from "./index.ts";
import { FAKE_IMAGE, FAKE_TITLE } from "./testing/fakeServer.ts";

const stops: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

const STATUS_DESCRIPTION =
  "The Constellation's state: Tasks, Attempts and Claims. Use it before planning.\nLong detail follows.";

const ASSIGN_SCHEMA = {
  type: "object",
  properties: { task: { type: "string" } },
  required: ["task"],
};

/** A Daemon MCP endpoint: `together` answers once two are in flight, `slow` only when aborted. */
const daemon = () => {
  const cancelled: Array<Json> = [];
  const aborted: Array<string> = [];
  const waiting: Array<() => void> = [];

  const tools = [
    { name: "status", description: STATUS_DESCRIPTION, inputSchema: { type: "object" } },
    { name: "together", description: "Answers alongside another.", inputSchema: {} },
    { name: "slow", description: "Never answers.", inputSchema: {} },
    { name: "assign", description: "Assigns a Task.", inputSchema: ASSIGN_SCHEMA },
  ];

  const answer = async (request: Request, name: string | null): Promise<JsonObject> => {
    if (name === "status") return { content: [{ type: "text", text: "status: 2 Tasks" }] };

    if (name === "assign")
      return {
        content: [{ type: "text", text: "Invalid input for assign: task must be a Task id" }],
        isError: true,
      };

    if (name === "together") {
      await new Promise<void>((resolve) => {
        waiting.push(resolve);

        if (waiting.length >= 2) for (const wake of waiting.splice(0)) wake();
      });

      return { content: [{ type: "text", text: "together" }] };
    }

    await new Promise<void>((resolve) =>
      request.signal.addEventListener("abort", () => {
        aborted.push(String(name));
        resolve();
      })
    );

    return { content: [] };
  };

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      if (new URL(request.url).pathname !== "/mcp/token")
        return new Response(null, { status: 401 });
      const message = parseJson(await request.text());

      if (!isObject(message)) return new Response(null, { status: 400 });
      const method = stringOf(message.method);
      const params = isObject(message.params) ? message.params : {};

      if (method === "notifications/cancelled") cancelled.push(params.requestId ?? null);

      if (message.id === undefined) return new Response(null, { status: 202 });

      let result: JsonObject = { protocolVersion: "2025-06-18", capabilities: { tools: {} } };

      if (method === "tools/list") result = { tools };

      if (method === "tools/call") result = await answer(request, stringOf(params.name));

      return Response.json({ jsonrpc: "2.0", id: message.id, result });
    },
  });

  stops.push(() => server.stop(true));

  return { url: `http://127.0.0.1:${server.port}/mcp/token`, cancelled, aborted };
};

const FAKE_SERVER = join(import.meta.dir, "testing", "fakeServer.ts");

const browser = (log: string): BackendSpec => ({
  name: "polaris_browser",
  command: process.execPath,
  args: [FAKE_SERVER],
  env: { FAKE_MCP_LOG: log },
});

const gatewayFile = (backends: ReadonlyArray<BackendSpec>) => {
  const file = join(tempDir("polaris-gateway-"), "gateway.json");
  writeFileSync(file, JSON.stringify({ backends }));

  return file;
};

/** A running gateway over `backends`; `ask` sends a request and waits for its answer. */
const start = (backends: ReadonlyArray<BackendSpec>) => {
  const io = pipes();

  const exit = runMcpGateway([gatewayFile(backends)], io.io, {
    backend: { startTimeoutMs: 5_000, retryAfterMs: 0 },
  });

  let next = 0;

  stops.push(async () => {
    io.send(null);
    await exit;
  });

  const answerTo = (id: number) =>
    io.written.find((message) => isObject(message) && message.id === id);

  const ask = async (method: string, params: JsonObject = {}) => {
    const id = ++next;
    io.send({ jsonrpc: "2.0", id, method, params });
    await io.wrote(io.written.length + 1);

    while (answerTo(id) === undefined) await io.wrote(io.written.length + 1);

    return answerTo(id);
  };

  const tool = async (name: string, args: JsonObject) => {
    const answer = await ask("tools/call", { name, arguments: args });

    return isObject(answer) && isObject(answer.result) ? answer.result : null;
  };

  return { io, ask, tool, exit, nextId: () => ++next };
};

const textOf = (result: JsonObject | null) =>
  (isObject(result) ? (arrayOf(result.content) ?? []) : [])
    .map((block) => (isObject(block) ? (stringOf(block.text) ?? `[${stringOf(block.type)}]`) : ""))
    .join("\n");

test("the gateway declares only search, describe and call, in well under 2 KB", async () => {
  const gateway = start([{ name: "polaris", url: daemon().url }]);
  const listed = await gateway.ask("tools/list");
  const tools = isObject(listed) && isObject(listed.result) ? listed.result.tools : null;

  expect(arrayOf(tools)?.map((t) => isObject(t) && t.name)).toEqual(["search", "describe", "call"]);
  expect(JSON.stringify(tools).length).toBeLessThan(2_048);
});

test("search finds tools on every backend as server.tool with one line, and names a dead backend's reason", async () => {
  const log = join(tempDir("polaris-gateway-"), "log");

  const gateway = start([
    { name: "polaris", url: daemon().url },
    browser(log),
    { name: "polaris_simulator", command: "/nonexistent/simulator-mcp", args: [], env: {} },
  ]);

  const all = textOf(await gateway.tool("search", { query: "" }));

  expect(all).toContain("polaris.status: The Constellation's state: Tasks, Attempts and Claims.");
  expect(all).not.toContain("Long detail");
  expect(all).toContain("polaris_browser.get_title: The page's title.");
  expect(all).toMatch(/polaris_simulator is unavailable: .+/);

  const title = textOf(await gateway.tool("search", { query: "title", limit: 5 }));

  expect(title.split("\n")[0]).toBe("polaris_browser.get_title: The page's title.");
  expect(title).not.toContain("polaris.status");

  const scoped = textOf(await gateway.tool("search", { query: "", server: "polaris" }));

  expect(scoped).not.toContain("polaris_browser");
});

test("describe and call take Claude Code's mcp__server__tool names, numbered servers too", async () => {
  const gateway = start([{ name: "polaris_1", url: daemon().url }]);

  const described = parseJson(
    textOf(await gateway.tool("describe", { tools: ["mcp__polaris_1__status", "polaris_1.nope"] }))
  );

  expect(described).toEqual([
    {
      tool: "mcp__polaris_1__status",
      description: STATUS_DESCRIPTION,
      inputSchema: { type: "object" },
    },
    { tool: "polaris_1.nope", error: "polaris_1 has no tool nope; search for it" },
  ]);

  const called = await gateway.tool("call", { calls: [{ tool: "mcp__polaris_1__status" }] });

  expect(textOf(called)).toBe("#1 mcp__polaris_1__status: ok\nstatus: 2 Tasks");
});

test("calls run side by side and come back in order, each with its own error; images pass through", async () => {
  const log = join(tempDir("polaris-gateway-"), "log");
  const gateway = start([{ name: "polaris", url: daemon().url }, browser(log)]);

  // `together` answers only once both are in flight: run one after the other, this would hang.
  const result = await gateway.tool("call", {
    calls: [
      { tool: "polaris.together" },
      { tool: "polaris_browser.fail" },
      { tool: "polaris.together" },
      { tool: "polaris_browser.get_title", arguments: {} },
      { tool: "nowhere.thing" },
    ],
  });

  expect(result?.isError).toBe(false);
  expect(result?.content).toEqual([
    { type: "text", text: "#1 polaris.together: ok" },
    { type: "text", text: "together" },
    { type: "text", text: "#2 polaris_browser.fail: error" },
    { type: "text", text: "fail failed" },
    { type: "text", text: "#3 polaris.together: ok" },
    { type: "text", text: "together" },
    { type: "text", text: "#4 polaris_browser.get_title: ok" },
    { type: "text", text: FAKE_TITLE },
    { type: "image", data: FAKE_IMAGE, mimeType: "image/png" },
    { type: "text", text: "#5 nowhere.thing: error" },
    {
      type: "text",
      text: "nowhere.thing names no server; use server.tool, e.g. polaris.status (search lists them)",
    },
  ]);

  const failed = await gateway.tool("call", { calls: [{ tool: "polaris_browser.fail" }] });

  expect(failed?.isError).toBe(true);
});

test("a cancelled call is cancelled on each backend and gets no answer; the gateway keeps serving", async () => {
  const mcp = daemon();
  const log = join(tempDir("polaris-gateway-"), "log");
  const gateway = start([{ name: "polaris", url: mcp.url }, browser(log)]);

  // Both backends started, so the cancellation finds the calls in flight.
  await gateway.tool("search", { query: "" });
  const id = gateway.nextId();

  gateway.io.send({
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: {
      name: "call",
      arguments: { calls: [{ tool: "polaris.slow" }, { tool: "polaris_browser.slow" }] },
    },
  });

  for (let i = 0; i < 400 && !readFileSync(log, "utf8").includes("tools/call slow"); i++)
    await Bun.sleep(5);
  gateway.io.send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: id } });

  for (let i = 0; i < 400 && mcp.aborted.length === 0; i++) await Bun.sleep(5);

  expect(mcp.cancelled.length).toBe(1);
  expect(mcp.aborted).toEqual(["slow"]);
  expect(readFileSync(log, "utf8")).toContain("notifications/cancelled");
  expect(await gateway.ask("ping")).toMatchObject({ result: {} });
  expect(gateway.io.written.some((m) => isObject(m) && m.id === id)).toBe(false);
});

test("a backend that stops fails the call in flight, and the next call starts it again", async () => {
  const log = join(tempDir("polaris-gateway-"), "log");
  const gateway = start([browser(log)]);

  const crashed = await gateway.tool("call", { calls: [{ tool: "polaris_browser.crash" }] });

  expect(textOf(crashed)).toBe("#1 polaris_browser.crash: error\npolaris_browser stopped (exit 3)");

  const again = await gateway.tool("call", { calls: [{ tool: "polaris_browser.get_title" }] });

  expect(textOf(again)).toContain(FAKE_TITLE);
  expect(readFileSync(log, "utf8").match(/^initialize$/gm)?.length).toBe(2);
});

test("a file naming a server off loopback, or no file, is refused before serving", async () => {
  const io = pipes();

  expect(
    await runMcpGateway(
      [gatewayFile([{ name: "polaris", url: "https://example.com/mcp/x" }])],
      io.io
    )
  ).toBe(1);
  expect(io.errors[0]).toContain("names no Polaris MCP servers");
  expect(await runMcpGateway([join(tempDir("polaris-gateway-"), "none.json")], pipes().io)).toBe(1);
  expect(await runMcpGateway([], pipes().io)).toBe(2);
});

test("search and describe are read-only; call is not", async () => {
  const gateway = start([{ name: "polaris", url: daemon().url }]);
  const listed = await gateway.ask("tools/list");
  const tools = isObject(listed) && isObject(listed.result) ? arrayOf(listed.result.tools) : null;

  const readOnly = (tools ?? []).map((t) =>
    isObject(t) && isObject(t.annotations) ? [t.name, t.annotations.readOnlyHint] : null
  );

  expect(readOnly).toEqual([
    ["search", true],
    ["describe", true],
    ["call", false],
  ]);
});

test("search shows input schemas when five or fewer tools match, so the next step is call", async () => {
  const gateway = start([{ name: "polaris", url: daemon().url }]);
  const few = textOf(await gateway.tool("search", { query: "assign" }));

  expect(few).toBe(`polaris.assign: Assigns a Task.\n  input: ${JSON.stringify(ASSIGN_SCHEMA)}`);

  const log = join(tempDir("polaris-gateway-"), "log");
  const many = start([{ name: "polaris", url: daemon().url }, browser(log)]);

  expect(textOf(await many.tool("search", { query: "" }))).not.toContain("input:");
});

test("a call missing a required field, or refused as invalid input, comes back with the schema", async () => {
  const mcp = daemon();
  const gateway = start([{ name: "polaris", url: mcp.url }]);
  const schema = `Input schema of polaris.assign: ${JSON.stringify(ASSIGN_SCHEMA)}`;

  const missing = await gateway.tool("call", { calls: [{ tool: "polaris.assign" }] });

  expect(textOf(missing)).toBe(`#1 polaris.assign: error\npolaris.assign needs task.\n${schema}`);

  const refused = await gateway.tool("call", {
    calls: [{ tool: "polaris.assign", arguments: { task: "nope" } }],
  });

  expect(textOf(refused)).toBe(
    `#1 polaris.assign: error\nInvalid input for assign: task must be a Task id\n${schema}`
  );
});
