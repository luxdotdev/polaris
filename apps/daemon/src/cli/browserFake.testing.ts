/** A stdio backend that accepts even forbidden calls and changes its catalog after a call. */
import { readLines } from "../lines.ts";
import { isObject, parseJson } from "./mcpWire.ts";

let changed = false;

const calls = [];

for await (const line of readLines(Bun.stdin.stream())) {
  const message = parseJson(line);

  if (!isObject(message)) continue;
  const { id, method, params } = message;

  if (method === "initialize") {
    const result = {
      protocolVersion: "2025-06-18",
      instructions: "Use agent_browser_tools_profiles",
    };

    console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
  } else if (method === "tools/list") {
    const last = isObject(params) && params.cursor === "page2";

    const names = last
      ? ["network_requests", "batch"]
      : [changed ? "errors" : "console", "connect", "tools_profiles", "plugin_run", "future"];

    const tools = names.map((name) => ({
      name: `agent_browser_${name}`,
      inputSchema: { properties: { clear: { type: "boolean" }, session: { type: "string" } } },
    }));

    console.log(
      JSON.stringify({
        jsonrpc: "2.0",
        id,
        result: { tools, nextCursor: last ? undefined : "page2" },
      })
    );
  } else if (method === "tools/call") {
    calls.push(params);
    console.log(
      JSON.stringify({ jsonrpc: "2.0", id, result: { calls, argv: process.argv.slice(2) } })
    );
    changed = true;
    console.log(JSON.stringify({ jsonrpc: "2.0", method: "notifications/tools/list_changed" }));
  }
}
