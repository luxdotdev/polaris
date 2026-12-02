/**
 * One backend behind the gateway: started on first use, its `tools/list` kept, and restarted on
 * a later use once it fails or stops. A start that fails is the reason its tools are missing.
 */
import { arrayOf, isObject, type Json, type JsonObject, stringOf } from "../mcpWire.ts";
import { CallError, type Connect, type Connection } from "./connection.ts";
import type { BackendSpec } from "./file.ts";

export interface ToolInfo {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Json;
}

export interface Backend {
  readonly name: string;
  /** The backend's tools; rejects with the reason it can't be reached. */
  readonly tools: () => Promise<ReadonlyArray<ToolInfo>>;
  /** A `tools/call` result as the backend sent it. */
  readonly call: (tool: string, args: JsonObject, signal: AbortSignal) => Promise<Json>;
  readonly close: () => void;
}

export interface BackendOptions {
  /** How long starting and listing may take. */
  readonly startTimeoutMs: number;
  /** How long a failed start is reported before the next use tries again. */
  readonly retryAfterMs: number;
}

export const DEFAULT_BACKEND_OPTIONS: BackendOptions = {
  startTimeoutMs: 30_000,
  retryAfterMs: 15_000,
};

const PROTOCOL_VERSION = "2025-06-18";

const MAX_PAGES = 50;

const toolInfo = (value: Json): ReadonlyArray<ToolInfo> => {
  if (!isObject(value)) return [];
  const name = stringOf(value.name);

  if (name === null) return [];

  return [
    {
      name,
      description: stringOf(value.description) ?? "",
      inputSchema: value.inputSchema ?? { type: "object" },
    },
  ];
};

const listTools = async (conn: Connection, signal: AbortSignal) => {
  const tools: Array<ToolInfo> = [];
  let cursor: string | null = null;

  for (let page = 0; page < MAX_PAGES; page++) {
    const result: Json = await conn.request(
      "tools/list",
      cursor === null ? {} : { cursor },
      signal
    );

    if (!isObject(result)) break;
    tools.push(...(arrayOf(result.tools) ?? []).flatMap(toolInfo));
    cursor = stringOf(result.nextCursor);

    if (cursor === null) break;
  }

  return tools;
};

const reasonOf = (error: Error) => error.message || "it failed to start";

interface Ready {
  readonly conn: Connection;
  readonly tools: ReadonlyArray<ToolInfo>;
}

export const lazyBackend = (
  spec: BackendSpec,
  connect: Connect,
  options: BackendOptions = DEFAULT_BACKEND_OPTIONS
): Backend => {
  let ready: Promise<Ready> | null = null;
  let live: Connection | null = null;
  let failed: { readonly reason: string; readonly at: number } | null = null;

  const fail = (reason: string) => {
    failed = { reason, at: Date.now() };
    ready = null;
  };

  const start = async (): Promise<Ready> => {
    const conn = connect(spec, (reason) => {
      if (live === conn) fail(reason);
    });

    live = conn;
    const timeout = AbortSignal.timeout(options.startTimeoutMs);

    try {
      await conn.request(
        "initialize",
        {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: "polaris-mcp-gateway", version: "1" },
        },
        timeout
      );
      conn.notify("notifications/initialized");

      return { conn, tools: await listTools(conn, timeout) };
    } catch (error) {
      conn.close();
      throw timeout.aborted ? new CallError("it took too long to start") : error;
    }
  };

  const get = (): Promise<Ready> => {
    if (failed !== null && Date.now() - failed.at < options.retryAfterMs)
      return Promise.reject(new CallError(failed.reason));

    ready ??= Promise.resolve()
      .then(start)
      .then(
        (value) => ((failed = null), value),
        (error: Error) => {
          fail(reasonOf(error));
          throw new CallError(reasonOf(error));
        }
      );

    return ready;
  };

  return {
    name: spec.name,
    tools: async () => (await get()).tools,
    call: async (tool, args, signal) =>
      (await get()).conn.request("tools/call", { name: tool, arguments: args }, signal),
    close: () => live?.close(),
  };
};
