import { expect, test } from "bun:test";
import type { JsonObject } from "../mcpWire.ts";
import { lazyBackend } from "./backend.ts";
import { CallError } from "./connection.ts";
import { runTool } from "./tools.ts";

const listing = (...names: ReadonlyArray<string>): JsonObject => ({
  tools: names.map((name) => ({ name, description: `Runs ${name}.`, inputSchema: {} })),
});

const backendWithPendingList = () => {
  const started = Promise.withResolvers<void>();
  const pending = Promise.withResolvers<JsonObject>();
  let lists = 0;
  let change = () => {};

  const backend = lazyBackend(
    { name: "polaris", url: "http://127.0.0.1" },
    (_spec, _exit, changed) => {
      change = changed;

      return {
        request: async (method) => {
          if (method === "tools/call")
            return { content: [{ type: "text", text: "status is ready" }] };

          if (method !== "tools/list") return {};
          lists++;

          if (lists === 1) return listing("status");

          if (lists === 2) {
            started.resolve();

            return pending.promise;
          }

          return listing("status", "dispatch", "plan");
        },
        notify: () => {},
        close: () => {},
      };
    }
  );

  const tool = (name: string, args: JsonObject) =>
    runTool([backend], name, args, new AbortController().signal);

  return { started: started.promise, pending, tool, change: () => change(), lists: () => lists };
};

test("a cached tool call succeeds while an unrelated refresh fails", async () => {
  const backend = backendWithPendingList();
  await backend.tool("search", { query: "" });

  const missing = backend.tool("describe", { tools: ["polaris.missing"] });
  await backend.started;
  const called = backend.tool("call", { calls: [{ tool: "polaris.status" }] });
  backend.pending.reject(new CallError("listing temporarily failed"));

  expect(await called).toEqual({
    isError: false,
    content: [
      { type: "text", text: "#1 polaris.status: ok [15]" },
      { type: "text", text: "status is ready" },
    ],
  });
  expect(JSON.stringify(await missing)).toContain("listing temporarily failed");
  expect(backend.lists()).toBe(2);
});

test.each(["succeeds", "fails"])(
  "lookups after list_changed share a fresh list when the older list %s",
  async (outcome) => {
    const backend = backendWithPendingList();
    await backend.tool("search", { query: "" });

    const before = backend.tool("describe", { tools: ["polaris.missing"] });
    await backend.started;
    backend.change();
    const after = backend.tool("describe", { tools: ["polaris.dispatch", "polaris.plan"] });

    if (outcome === "succeeds") backend.pending.resolve(listing("status"));
    else backend.pending.reject(new CallError("listing temporarily failed"));

    const [, described] = await Promise.all([before, after]);
    expect(described.content).toEqual([
      {
        type: "text",
        text: JSON.stringify([
          { tool: "polaris.dispatch", description: "Runs dispatch.", inputSchema: {} },
          { tool: "polaris.plan", description: "Runs plan.", inputSchema: {} },
        ]),
      },
    ]);
    expect(backend.lists()).toBe(3);
  }
);

test("closing before a queued first lookup prevents the backend starting", async () => {
  const backend = lazyBackend(
    { name: "polaris_browser", command: "browser", args: [], env: {} },
    () => {
      throw new Error("started after close");
    }
  );

  const lookup = backend.tools(() => true);
  backend.close();
  expect(await lookup.catch((error: Error) => error.message)).toContain("closed");
});
