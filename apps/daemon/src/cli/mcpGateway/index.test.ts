import { afterEach, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "../../platform/tempDir.testing.ts";
import { arrayOf, isObject, type Json, type JsonObject, parseJson, stringOf } from "../mcpWire.ts";
import { pipes } from "../stdioPipes.testing.ts";
import { framedCallTexts } from "./callFrames.ts";
import type { BackendSpec } from "./file.ts";
import { runMcpGateway } from "./index.ts";
import { FAKE_IMAGE, FAKE_TITLE } from "./testing/fakeServer.ts";

const stops: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

const STATUS_DESCRIPTION =
  "The Constellation's state: Tasks, Attempts and Claims. Use it before planning.\nLong detail follows: read it before dispatch.";

const DISPATCH_DESCRIPTION = "Start the Constellation's ready Tasks.";

const DISPATCH_RESULT = "Dispatched Task A1.";

const ASSIGN_SCHEMA = {
  type: "object",
  properties: { task: { type: "string" } },
  required: ["task"],
};

interface DaemonOptions {
  readonly statusDescription?: string;
  readonly holdRefresh?: (request: Request, method: string) => Promise<void>;
}

/** A Daemon MCP endpoint: `together` answers once two are in flight, `slow` only when aborted. */
const daemon = (options: DaemonOptions = {}) => {
  const cancelled: Array<Json> = [];
  const aborted: Array<string> = [];
  const started: Array<string> = [];
  const waiting: Array<() => void> = [];
  let lists = 0;
  let dispatchAdded = false;

  const dispatch = { name: "dispatch", description: DISPATCH_DESCRIPTION, inputSchema: {} };

  const tools = [
    {
      name: "status",
      description: options.statusDescription ?? STATUS_DESCRIPTION,
      inputSchema: { type: "object" },
    },
    { name: "together", description: "Answers alongside another.", inputSchema: {} },
    { name: "slow", description: "Never answers.", inputSchema: {} },
    { name: "assign", description: "Assigns a Task.", inputSchema: ASSIGN_SCHEMA },
  ];

  const answer = async (request: Request, name: string | null): Promise<JsonObject> => {
    if (name === "status") return { content: [{ type: "text", text: "status: 2 Tasks" }] };

    if (name === "dispatch" && dispatchAdded)
      return { content: [{ type: "text", text: DISPATCH_RESULT }] };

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

    await new Promise<void>((resolve) => {
      request.signal.addEventListener("abort", () => {
        aborted.push(String(name));
        resolve();
      });
      started.push(String(name));
    });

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

      if (method === "notifications/cancelled") {
        cancelled.push(params.requestId ?? null);
        await options.holdRefresh?.(request, method);
      }

      if (message.id === undefined) return new Response(null, { status: 202 });

      let result: JsonObject = { protocolVersion: "2025-06-18", capabilities: { tools: {} } };

      if (method === "tools/list") {
        lists++;

        if (lists === 2) await options.holdRefresh?.(request, method);
        result = { tools: dispatchAdded ? [...tools, dispatch] : tools };
      }

      if (method === "tools/call") result = await answer(request, stringOf(params.name));

      return Response.json({ jsonrpc: "2.0", id: message.id, result });
    },
  });

  stops.push(() => server.stop(true));

  return {
    url: `http://127.0.0.1:${server.port}/mcp/token`,
    cancelled,
    aborted,
    started,
    lists: () => lists,
    addDispatch: () => {
      dispatchAdded = true;
    },
  };
};

const FAKE_SERVER = join(import.meta.dir, "testing", "fakeServer.ts");

const browser = (log: string): BackendSpec => ({
  name: "polaris_browser",
  command: process.execPath,
  args: [FAKE_SERVER],
  env: { FAKE_MCP_LOG: log },
});

const gatewayFile = (backends: ReadonlyArray<BackendSpec>, name?: string) => {
  const file = join(tempDir("polaris-gateway-"), "gateway.json");
  writeFileSync(file, JSON.stringify({ backends, name }));

  return file;
};

/** A running gateway over `backends`; `ask` sends a request and waits for its answer. */
const start = (backends: ReadonlyArray<BackendSpec>, startTimeoutMs = 5_000, name?: string) => {
  const io = pipes();

  const exit = runMcpGateway([gatewayFile(backends, name)], io.io, {
    backend: { startTimeoutMs, retryAfterMs: 0 },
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

test("the Browser gateway identifies itself and never runs a batch under one approval", async () => {
  const log = join(tempDir("polaris-gateway-"), "log");
  const gateway = start([browser(log)], 5000, "polaris_browser");
  expect(await gateway.ask("initialize")).toMatchObject({
    result: { serverInfo: { name: "polaris_browser" } },
  });
  const one = { tool: "polaris_browser.get_title" };
  expect(await gateway.tool("call", { calls: [one, one] })).toMatchObject({ isError: true });
  expect(textOf(await gateway.tool("call", { calls: [one] }))).toContain(FAKE_TITLE);
  expect(readFileSync(log, "utf8").match(/tools\/call/g)).toHaveLength(1);
});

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

const DISCOVERY_TOOLS = ["search", "describe", "call"] as const;

type DiscoveryTool = (typeof DISCOVERY_TOOLS)[number];

test.each([...DISCOVERY_TOOLS])(
  "%s finds a tool added after the stateless backend's first list",
  async (first: DiscoveryTool) => {
    const mcp = daemon();
    const gateway = start([{ name: "polaris", url: mcp.url }]);
    const initial = textOf(await gateway.tool("search", { query: "" }));
    expect(initial).toContain("polaris.status");
    expect(initial).not.toContain("polaris.dispatch");
    expect(mcp.lists()).toBe(1);
    mcp.addDispatch();

    const checks = {
      search: { args: { query: "dispatch", server: "polaris" }, expected: DISPATCH_DESCRIPTION },
      describe: { args: { tools: ["polaris.dispatch"] }, expected: DISPATCH_DESCRIPTION },
      call: { args: { calls: [{ tool: "polaris.dispatch" }] }, expected: DISPATCH_RESULT },
    };

    for (const name of [first, ...DISCOVERY_TOOLS.filter((name) => name !== first)]) {
      const check = checks[name];
      const result = textOf(await gateway.tool(name, check.args));
      expect(result).toContain("polaris.dispatch");
      expect(result).toContain(check.expected);
    }

    expect(mcp.lists()).toBe(2);
  }
);

test("a server qualifier alone doesn't make a multiword search use an old listing", async () => {
  const mcp = daemon({ statusDescription: "Shows Polaris's current Constellation." });
  const gateway = start([{ name: "polaris", url: mcp.url }]);
  await gateway.tool("search", { query: "" });
  mcp.addDispatch();

  const matched = textOf(await gateway.tool("search", { query: "polaris dispatch" }));

  expect(matched.split("\n")[0]).toBe(`polaris.dispatch: ${DISPATCH_DESCRIPTION}`);
  expect(mcp.lists()).toBe(2);

  const qualified = textOf(await gateway.tool("search", { query: "polaris polaris.dispatch" }));
  expect(qualified.split("\n")[0]).toBe(`polaris.dispatch: ${DISPATCH_DESCRIPTION}`);
  expect(mcp.lists()).toBe(2);
});

test("a partly typed qualified name is answered from the listing the gateway already has", async () => {
  const mcp = daemon();
  const gateway = start([{ name: "polaris", url: mcp.url }]);
  await gateway.tool("search", { query: "" });

  const partial = textOf(await gateway.tool("search", { query: "polaris.sta workflow" }));
  expect(partial).toContain("polaris.status");
  expect(mcp.lists()).toBe(1);

  // No name starts with it, or it names no tool at all: the listing may be old.
  mcp.addDispatch();
  const added = textOf(await gateway.tool("search", { query: "polaris. polaris.disp" }));
  expect(added).toContain("polaris.dispatch");
  expect(mcp.lists()).toBe(2);
});

test("a warm HTTP refresh times out even when its cancellation response stalls", async () => {
  const disconnected = new Set<string>();
  const bothDisconnected = Promise.withResolvers<void>();

  const mcp = daemon({
    holdRefresh: (request, method) =>
      new Promise<void>((resolve) => {
        const done = () => {
          disconnected.add(method);

          if (disconnected.size === 2) bothDisconnected.resolve();
          resolve();
        };

        if (request.signal.aborted) done();
        else request.signal.addEventListener("abort", done, { once: true });
      }),
  });

  const gateway = start([{ name: "polaris", url: mcp.url }], 300);
  expect(textOf(await gateway.tool("search", { query: "" }))).toContain("polaris.status");
  const refresh = gateway.tool("describe", { tools: ["polaris.dispatch"] });

  const deadline = new Promise<null>((resolve) => {
    AbortSignal.timeout(1_500).addEventListener("abort", () => resolve(null), { once: true });
  });

  const outcome = await Promise.race([Promise.all([refresh, bothDisconnected.promise]), deadline]);

  expect(textOf(outcome?.[0] ?? null)).toContain("polaris is unavailable: Cancelled");
  expect(mcp.cancelled).toHaveLength(1);
  mcp.addDispatch();
  expect(textOf(await gateway.tool("describe", { tools: ["polaris.dispatch"] }))).toContain(
    DISPATCH_DESCRIPTION
  );
});

test("concurrent misses share one refresh before reporting tools that are still missing", async () => {
  const mcp = daemon();
  const gateway = start([{ name: "polaris", url: mcp.url }]);
  await gateway.tool("search", { query: "" });

  const described = parseJson(
    textOf(await gateway.tool("describe", { tools: ["polaris.first", "polaris.second"] }))
  );

  expect(described).toEqual([
    { tool: "polaris.first", error: "polaris has no tool first; search for it" },
    { tool: "polaris.second", error: "polaris has no tool second; search for it" },
  ]);
  expect(mcp.lists()).toBe(2);
});

test("a stdio list_changed notification refreshes an already cached tool", async () => {
  const log = join(tempDir("polaris-gateway-"), "log");
  const gateway = start([browser(log)]);

  const describe = async () =>
    textOf(await gateway.tool("describe", { tools: ["polaris_browser.get_title"] }));

  expect(await describe()).toContain("The page's title.");
  expect(textOf(await gateway.tool("call", { calls: [{ tool: "polaris_browser.update" }] }))).toBe(
    "#1 polaris_browser.update: ok []"
  );
  const refreshed = await describe();
  expect(refreshed).toContain("Reads the active tab.");
  expect(await describe()).toBe(refreshed);
  expect(readFileSync(log, "utf8").match(/^tools\/list$/gm)?.length).toBe(2);
});

test("describe and call take Claude Code's mcp__server__tool names, numbered servers too", async () => {
  const mcp = daemon();
  const gateway = start([{ name: "polaris_1", url: mcp.url }]);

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

  expect(textOf(called)).toBe("#1 mcp__polaris_1__status: ok [15]\nstatus: 2 Tasks");
  expect(mcp.lists()).toBe(1);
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
    { type: "text", text: "#1 polaris.together: ok [8]" },
    { type: "text", text: "together" },
    { type: "text", text: "#2 polaris_browser.fail: error [11]" },
    { type: "text", text: "fail failed" },
    { type: "text", text: "#3 polaris.together: ok [8]" },
    { type: "text", text: "together" },
    { type: "text", text: "#4 polaris_browser.get_title: ok [18]" },
    { type: "text", text: FAKE_TITLE },
    { type: "image", data: FAKE_IMAGE, mimeType: "image/png" },
    { type: "text", text: "#5 nowhere.thing: error [87]" },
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

  const logged = (line: string) => readFileSync(log, "utf8").includes(line);

  while (!logged("tools/call slow") || !mcp.started.includes("slow")) await Bun.sleep(5);
  gateway.io.send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: id } });

  // Each backend hears of it by its own route, in either order.
  while (mcp.aborted.length === 0 || !logged("notifications/cancelled")) await Bun.sleep(5);

  expect(mcp.cancelled.length).toBe(1);
  expect(mcp.aborted).toEqual(["slow"]);
  expect(await gateway.ask("ping")).toMatchObject({ result: {} });
  expect(gateway.io.written.some((m) => isObject(m) && m.id === id)).toBe(false);
});

test("a backend that stops fails the call in flight, and the next call starts it again", async () => {
  const log = join(tempDir("polaris-gateway-"), "log");
  const gateway = start([browser(log)]);

  const crashed = await gateway.tool("call", { calls: [{ tool: "polaris_browser.crash" }] });

  expect(framedCallTexts(["polaris_browser.crash"], [textOf(crashed)])).toEqual([
    ["polaris_browser stopped (exit 3)"],
  ]);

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

  expect(framedCallTexts(["polaris.assign"], [textOf(missing)])).toEqual([
    ["polaris.assign needs task.", schema],
  ]);

  const refused = await gateway.tool("call", {
    calls: [{ tool: "polaris.assign", arguments: { task: "nope" } }],
  });

  expect(framedCallTexts(["polaris.assign"], [textOf(refused)])).toEqual([
    ["Invalid input for assign: task must be a Task id", schema],
  ]);
});
