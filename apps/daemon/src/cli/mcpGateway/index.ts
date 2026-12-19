/**
 * `polaris mcp-gateway <file>`: one stdio MCP server whose three tools (search, describe, call)
 * reach every Polaris server a session would otherwise get one by one. Antigravity CLI drops
 * tools past a size budget, so it gets this instead (`harness/acp/README.md`, MCP servers).
 */
import { readFile } from "node:fs/promises";
import { readLines } from "../../lines.ts";
import type { BridgeIO } from "../mcpBridge.ts";
import {
  idOf,
  isObject,
  type Json,
  type JsonObject,
  parseJson,
  type RpcId,
  SERVER_ERROR,
  stringOf,
} from "../mcpWire.ts";
import {
  type BackendOptions,
  DEFAULT_BACKEND_OPTIONS,
  lazyBackend,
  type Backend,
} from "./backend.ts";
import { connect as realConnect, type Connect } from "./connection.ts";
import { decodeGatewayFile, GATEWAY_NAME } from "./file.ts";
import {
  BROWSER_DECLARATIONS,
  BROWSER_INSTRUCTIONS,
  DECLARATIONS,
  INSTRUCTIONS,
  runTool,
} from "./tools.ts";

export interface GatewayOptions {
  readonly connect?: Connect;
  readonly backend?: BackendOptions;
}

const LATEST_PROTOCOL = "2025-06-18";

class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string
  ) {
    super(message);
  }
}

const initialize = (params: JsonObject, name: string): JsonObject => ({
  protocolVersion: stringOf(params.protocolVersion) ?? LATEST_PROTOCOL,
  capabilities: { tools: {} },
  serverInfo: { name, version: "1" },
  instructions: name === GATEWAY_NAME ? INSTRUCTIONS : BROWSER_INSTRUCTIONS,
});

const dispatch = async (
  backends: ReadonlyArray<Backend>,
  server: string,
  method: string,
  params: JsonObject,
  signal: AbortSignal
): Promise<Json> => {
  switch (method) {
    case "initialize":
      return initialize(params, server);
    case "ping":
      return {};
    case "tools/list":
      return { tools: server === GATEWAY_NAME ? DECLARATIONS : BROWSER_DECLARATIONS };
    case "tools/call": {
      const name = stringOf(params.name);

      if (name === null) throw new RpcError(-32602, "tools/call needs a name");

      return runTool(
        backends,
        name,
        isObject(params.arguments) ? params.arguments : {},
        signal,
        server !== GATEWAY_NAME
      );
    }

    default:
      throw new RpcError(-32601, `Method not found: ${method}`);
  }
};

const serve = (backends: ReadonlyArray<Backend>, io: BridgeIO, server: string) => {
  const inFlight = new Map<string, AbortController>();
  const key = (id: RpcId) => JSON.stringify(id);

  const answer = (id: RpcId, body: JsonObject) =>
    io.write(JSON.stringify({ jsonrpc: "2.0", id, ...body }));

  const handle = async (id: RpcId, method: string, params: JsonObject) => {
    const controller = new AbortController();
    inFlight.set(key(id), controller);

    try {
      const result = await dispatch(backends, server, method, params, controller.signal);

      // A cancelled request gets no response (MCP).
      if (!controller.signal.aborted) answer(id, { result });
    } catch (error) {
      if (!controller.signal.aborted)
        answer(id, {
          error: {
            code: error instanceof RpcError ? error.code : SERVER_ERROR,
            message: error instanceof Error ? error.message : String(error),
          },
        });
    } finally {
      if (inFlight.get(key(id)) === controller) inFlight.delete(key(id));
    }
  };

  const receive = async (line: string) => {
    const message = parseJson(line);

    if (!isObject(message))
      return io.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Parse error" },
        })
      );
    const method = stringOf(message.method);
    const params = isObject(message.params) ? message.params : {};
    const id = idOf(message.id);

    if (method === "notifications/cancelled") {
      const target = idOf(params.requestId);

      if (target !== null) inFlight.get(key(target))?.abort();

      return;
    }

    // An answer to nothing the gateway asked, or a notification it needs nothing from.
    if (method === null || id === null) return;

    return handle(id, method, params);
  };

  return {
    receive,
    stop: () => {
      for (const controller of inFlight.values()) controller.abort();
    },
  };
};

const stdio = (): BridgeIO => ({
  lines: readLines(Bun.stdin.stream()),
  write: (line) => void process.stdout.write(`${line}\n`),
  err: (text) => console.error(text),
});

/** Serves until stdin ends, then stops the backends it started. */
export const runMcpGateway = async (
  args: ReadonlyArray<string>,
  io: BridgeIO = stdio(),
  options: GatewayOptions = {}
): Promise<number> => {
  const file = args[0];

  if (file === undefined || args.length !== 1) {
    io.err("usage: polaris mcp-gateway <file>");

    return 2;
  }

  const spec = decodeGatewayFile(await readFile(file, "utf8").catch(() => ""));

  if (spec === null) {
    io.err(`polaris mcp-gateway: ${file} names no Polaris MCP servers`);

    return 1;
  }

  const backends = spec.backends.map((backend) =>
    lazyBackend(backend, options.connect ?? realConnect, options.backend ?? DEFAULT_BACKEND_OPTIONS)
  );

  const { receive, stop } = serve(backends, io, spec.name ?? GATEWAY_NAME);
  const running = new Set<Promise<void>>();

  for await (const raw of io.lines) {
    const line = raw.trim();

    if (line === "") continue;
    const task = receive(line);
    running.add(task);
    void task.finally(() => running.delete(task));
  }

  stop();
  await Promise.allSettled(running);

  for (const backend of backends) backend.close();

  return 0;
};
