/** `polaris mcp-browser <binary>`: the same Browser policy for every Harness (ADR 0092). */
import { BROWSER_TOOLS, EVAL_MARKER } from "../harness/browser/allowlist.ts";
import { type BridgeIO, stdio } from "./mcpBridge.ts";
import { type Connect, type Connection, connect } from "./mcpGateway/connection.ts";
import {
  arrayOf,
  idOf,
  isObject,
  type Json,
  type JsonObject,
  parseJson,
  type RpcId,
  SERVER_ERROR,
  stringOf,
} from "./mcpWire.ts";

const allowed = (name: string) => Object.hasOwn(BROWSER_TOOLS, name);

const accepts = (name: string, key: string) =>
  key === "timeoutMs" || BROWSER_TOOLS[name]?.includes(key);

const needsPath = (name: string) =>
  name === "agent_browser_screenshot" ||
  name === "agent_browser_network_har_stop" ||
  name === "agent_browser_pdf";

const declaration = (tool: Json): JsonObject[] => {
  if (!isObject(tool)) return [];
  const name = stringOf(tool.name);

  if (name === null || !allowed(name)) return [];
  const schema = tool.inputSchema;

  if (!isObject(schema) || !isObject(schema.properties)) return [tool];

  const properties = Object.fromEntries(
    Object.entries(schema.properties).filter(([key]) => accepts(name, key))
  );

  const required = needsPath(name) ? { required: ["path"] } : {};

  return [{ ...tool, inputSchema: { ...schema, properties, ...required } }];
};

const response = (method: string, result: Json) => {
  if (method === "initialize" && isObject(result)) {
    return {
      ...result,
      instructions:
        "Use this agent session's browser tabs. After navigation, use agent_browser_snapshot for element references before clicking or typing.",
    };
  }

  if (method !== "tools/list") return result;

  if (!isObject(result)) throw new Error("Invalid browser catalog");

  return { ...result, tools: (arrayOf(result.tools) ?? []).flatMap(declaration) };
};

// The CLI reads flags even after positional arguments. select also expands an array into argv.
const flag = (value: Json) => /^--|^-[a-zA-Z]$/.test(stringOf(value) ?? "");

const unsafeArgument = (name: string, [key, value]: [string, Json]) =>
  !accepts(name, key) || flag(value) || arrayOf(value)?.some(flag);

const refusal = (params: JsonObject) => {
  const name = stringOf(params.name);

  if (name === null || !allowed(name))
    return "Browser tool not allowed. Use tools/list to choose an available tool.";
  const args = params.arguments ?? {};

  if (!isObject(args) || Object.entries(args).some((entry) => unsafeArgument(name, entry)))
    return "Browser argument not allowed. Use only listed inputs, without CLI flags.";

  if (!needsPath(name)) return null;
  const path = stringOf(args.path);

  if (!path || path.startsWith("-")) return "Supply an output file path.";

  // A lone screenshot argument that looks like a selector silently defaults to a generated file.
  if (
    name === "agent_browser_screenshot" &&
    !/^(?:\/|\.\.?\/|[^.#@].*\.(?:png|jpe?g|webp)$)/.test(path)
  )
    return "Supply a screenshot path starting with ./ or /, or a PNG or JPEG filename.";

  return null;
};

/** `params` as the backend gets them: an eval's script says it is the agent's own. */
const marked = (params: JsonObject): JsonObject => {
  if (params.name !== "agent_browser_eval" || !isObject(params.arguments)) return params;
  const script = stringOf(params.arguments.script);

  return script === null
    ? params
    : { ...params, arguments: { ...params.arguments, script: `${EVAL_MARKER}${script}` } };
};

const proxy = (server: Connection, write: (body: JsonObject) => void) => {
  const pending = new Map<RpcId, AbortController>();

  const fail = (id: RpcId | null, code: number, message: string) =>
    write({ id, error: { code, message } });

  const request = async (id: RpcId, method: string, params: JsonObject) => {
    if (pending.has(id)) return fail(id, -32600, "Use a distinct request id.");

    if (method === "tools/call") {
      const reason = refusal(params);

      if (reason !== null) return fail(id, -32602, reason);
    } else if (!["initialize", "ping", "tools/list"].includes(method))
      return fail(id, -32601, "Unknown browser method. Use tools/list.");
    const controller = new AbortController();
    pending.set(id, controller);

    try {
      const sent = method === "tools/call" ? marked(params) : params;
      const result = await server.request(method, sent, controller.signal);
      write({ id, result: response(method, result) });
    } catch (error) {
      if (!controller.signal.aborted)
        fail(id, SERVER_ERROR, error instanceof Error ? error.message : "Browser request failed");
    } finally {
      pending.delete(id);
    }
  };

  return (line: string) => {
    const message = parseJson(line);

    if (message === undefined) return fail(null, -32700, "Parse error. Send valid JSON.");

    if (!isObject(message)) return fail(null, -32600, "Send one JSON-RPC request per line.");
    const id = idOf(message.id);
    const params = isObject(message.params) ? message.params : {};

    if (id !== null) return void request(id, stringOf(message.method) ?? "", params);

    if (message.method === "notifications/initialized") server.notify(message.method, params);

    if (message.method === "notifications/cancelled") {
      const target = idOf(params.requestId);

      if (target !== null) pending.get(target)?.abort();
    }
  };
};

export const runMcpBrowser = async (
  args: readonly string[],
  io: BridgeIO = stdio(),
  start: Connect = connect
): Promise<number> => {
  const [command] = args;

  if (!command || args.length !== 1) {
    io.err("usage: polaris mcp-browser <binary>");

    return 2;
  }

  const write = (body: JsonObject) => io.write(JSON.stringify({ jsonrpc: "2.0", ...body }));
  const stopped = Promise.withResolvers<number>();
  const stop = () => stopped.resolve(0);

  // Before the backend starts: a signal without a handler would end the proxy and leave it running.
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);

  const server = start(
    { name: "polaris_browser", command, args: ["mcp", "--tools", "core,network,debug"], env: {} },
    () => stopped.resolve(1),
    () => write({ method: "notifications/tools/list_changed" })
  );

  const forward = proxy(server, write);

  const relay = async () => {
    for await (const line of io.lines) if (line.trim()) forward(line);

    return 0;
  };

  try {
    return await Promise.race([relay(), stopped.promise]);
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    server.close();
  }
};
