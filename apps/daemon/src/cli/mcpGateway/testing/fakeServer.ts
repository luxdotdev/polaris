/**
 * A stdio MCP server for tests, run as `bun fakeServer.ts`. It can change its tool list, emit an
 * image, leave a call pending, fail, or exit. Each method is appended to `FAKE_MCP_LOG` when set.
 */
import { appendFileSync } from "node:fs";
import { readLines } from "../../../lines.ts";
import { idOf, isObject, type JsonObject, parseJson, stringOf } from "../../mcpWire.ts";

export const FAKE_TITLE = "Fake Browser Title";

/** A 1×1 PNG. */
export const FAKE_IMAGE =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const TOOLS = [
  { name: "get_title", description: "The page's title. Reads the open tab." },
  { name: "slow", description: "Waits until it is cancelled." },
  { name: "fail", description: "Always fails." },
  { name: "crash", description: "Stops the server." },
  { name: "update", description: "Changes the tool list." },
].map((tool) => ({ ...tool, inputSchema: { type: "object", properties: {} } }));

let updated = false;

const tools = () =>
  TOOLS.map((tool) =>
    updated && tool.name === "get_title" ? { ...tool, description: "Reads the active tab." } : tool
  );

const log = process.env.FAKE_MCP_LOG;

const write = (message: JsonObject) =>
  void process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);

const callTool = (id: string | number, name: string | null) => {
  if (name === "get_title")
    return write({
      id,
      result: {
        content: [
          { type: "text", text: FAKE_TITLE },
          { type: "image", data: FAKE_IMAGE, mimeType: "image/png" },
        ],
      },
    });

  if (name === "fail") return write({ id, error: { code: -32000, message: "fail failed" } });

  if (name === "crash") process.exit(3);

  if (name === "update") {
    updated = true;
    write({ method: "notifications/tools/list_changed" });
    write({ id, result: { content: [] } });
  }
};

const receive = (line: string) => {
  const message = parseJson(line);

  if (!isObject(message)) return;
  const method = stringOf(message.method) ?? "";
  const id = idOf(message.id);
  const params = isObject(message.params) ? message.params : {};

  if (log !== undefined)
    appendFileSync(log, `${method}${method === "tools/call" ? ` ${stringOf(params.name)}` : ""}\n`);

  if (id === null) return;

  if (method === "initialize")
    write({
      id,
      result: {
        protocolVersion: "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "fake", version: "1" },
      },
    });
  else if (method === "tools/list") write({ id, result: { tools: tools() } });
  else if (method === "tools/call") callTool(id, stringOf(params.name));
  else write({ id, error: { code: -32601, message: "not found" } });
};

// Tests import the constants above: only a server that was started may read stdin.
if (import.meta.main) for await (const line of readLines(Bun.stdin.stream())) receive(line);
