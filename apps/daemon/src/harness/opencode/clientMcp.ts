/**
 * An MCP server the Daemon hosts for one OpenCode session over a client-MCP WebSocket
 * (`GET /api/experimental/client-mcp`): one JSON-RPC message per text frame, OpenCode the
 * client. The socket belongs to a directory, not a session, so every `tools/call` is checked
 * against the calling OpenCode session's id before it runs. See the README, "Daemon tools".
 */
import { Effect, Option, Schema, type Scope } from "effect";
import { harnessEnv } from "../environment.ts";
import { lazyBackend } from "../../cli/mcpGateway/backend.ts";
import { stdioConnection } from "../../cli/mcpGateway/connection.ts";
import { BROWSER_GATEWAY, type StdioBackend } from "../../cli/mcpGateway/file.ts";
import { BROWSER_DECLARATIONS, BROWSER_INSTRUCTIONS, runTool } from "../../cli/mcpGateway/tools.ts";
import { isObject } from "../../cli/mcpWire.ts";
import { McpCallMeta } from "../../mcp/tools/shared.ts";
import { inLocation, type OpenCodeClient } from "./Client.ts";

const RpcId = Schema.Union([Schema.String, Schema.Number]);

const Message = Schema.Struct({
  id: Schema.optional(RpcId),
  method: Schema.optional(Schema.String),
  params: Schema.optional(Schema.Json),
});

/** A request's `params`, as JSON-RPC sent them. */
type Params = Schema.Json | undefined;

/** What a request is answered with. */
type Reply =
  | { readonly result: object }
  | { readonly error: { readonly code: number; readonly message: string } };

const decodeMessage = Schema.decodeUnknownOption(Schema.fromJsonString(Message));

const decodeInitialize = Schema.decodeUnknownOption(
  Schema.Struct({ protocolVersion: Schema.String })
);

const decodeCall = Schema.decodeUnknownOption(
  Schema.Struct({
    name: Schema.String,
    arguments: Schema.optional(Schema.Json),
    _meta: Schema.optional(McpCallMeta),
  })
);

/** OpenCode names the session whose model made the call in the request's `_meta`. */
const decodeCaller = Schema.decodeUnknownOption(
  Schema.Struct({ _meta: Schema.Struct({ "ai.opencode/sessionID": Schema.String }) })
);

const decodeCancelled = Schema.decodeUnknownOption(Schema.Struct({ requestId: RpcId }));

/** A tool as `tools/list` names it, and the call behind it; its result goes back as it is. */
export interface HostedTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: object;
  readonly annotations?: object | undefined;
  readonly call: (
    input: typeof Schema.Json.Type,
    signal: AbortSignal,
    meta?: McpCallMeta
  ) => Promise<object>;
}

/** One side of a socket: takes each frame OpenCode sends; `close` stops what it started. */
export interface Endpoint {
  readonly receive: (text: string) => void;
  readonly close: () => void;
}

export type EndpointFor = (send: (text: string) => void) => Endpoint;

/** Whether an OpenCode session may call this server's tools: the session's own id, or a child's. */
export type Allowed = (caller: string | null) => boolean;

export const REFUSED = "This tool belongs to another session.";

const callerOf = (params: Params) =>
  Option.getOrNull(decodeCaller(params))?._meta["ai.opencode/sessionID"] ?? null;

const frame = (id: string | number, body: Reply) => JSON.stringify({ jsonrpc: "2.0", id, ...body });

const toolError = (text: string) => ({ content: [{ type: "text", text }], isError: true });

/** An MCP server over `tools`, answered in-process: `initialize`, `ping`, `tools/list`, `tools/call`. */
export const toolEndpoint =
  (
    server: {
      readonly name: string;
      readonly instructions?: string | undefined;
      readonly tools: () => Promise<ReadonlyArray<HostedTool>>;
    },
    allowed: Allowed
  ): EndpointFor =>
  (send) => {
    const running = new Map<string | number, AbortController>();

    const call = async (id: string | number, params: Params): Promise<Reply> => {
      const request = Option.getOrNull(decodeCall(params));
      const tool = (await server.tools()).find((t) => t.name === request?.name);

      if (request === null || tool === undefined)
        return { error: { code: -32602, message: "Unknown tool" } };

      if (!allowed(callerOf(params))) return { result: toolError(REFUSED) };
      const abort = new AbortController();
      running.set(id, abort);

      try {
        return { result: await tool.call(request.arguments ?? {}, abort.signal, request._meta) };
      } catch (cause) {
        return { result: toolError(cause instanceof Error ? cause.message : String(cause)) };
      } finally {
        running.delete(id);
      }
    };

    const answer = async (id: string | number, method: string, params: Params): Promise<Reply> => {
      if (method === "initialize")
        return {
          result: {
            protocolVersion:
              Option.getOrNull(decodeInitialize(params))?.protocolVersion ?? "2025-06-18",
            capabilities: { tools: {} },
            serverInfo: { name: server.name, version: "1" },
            instructions: server.instructions,
          },
        };

      if (method === "ping") return { result: {} };

      if (method === "tools/list")
        return {
          result: {
            tools: (await server.tools()).map((tool) => ({
              name: tool.name,
              description: tool.description,
              inputSchema: tool.inputSchema,
              annotations: tool.annotations,
            })),
          },
        };

      if (method === "tools/call") return call(id, params);

      return { error: { code: -32601, message: `Method not found: ${method}` } };
    };

    return {
      receive: (text) => {
        const message = Option.getOrNull(decodeMessage(text));

        if (message?.method === undefined) return;
        const { id, method, params } = message;

        if (id === undefined) {
          const cancelled = Option.getOrNull(decodeCancelled(params));

          if (method === "notifications/cancelled" && cancelled !== null)
            running.get(cancelled.requestId)?.abort();

          return;
        }

        void answer(id, method, params).then(
          (body) => send(frame(id, body)),
          (cause) => send(frame(id, { error: { code: -32603, message: String(cause) } }))
        );
      },
      close: () => {
        for (const abort of running.values()) abort.abort();
        running.clear();
      },
    };
  };

/** The socket still checks the caller before the gateway can start the session's Browser. */
export const browserEndpoint =
  (server: Omit<StdioBackend, "name">, allowed: Allowed): EndpointFor =>
  (send) => {
    const spec = { ...server, name: BROWSER_GATEWAY };

    const backend = lazyBackend(spec, (_, exit, changed) =>
      stdioConnection(spec, exit, changed, harnessEnv({ ...process.env, ...server.env }))
    );

    const tools = BROWSER_DECLARATIONS.map((tool): HostedTool => ({
      ...tool,
      call: (input, signal) =>
        runTool([backend], tool.name, isObject(input) ? input : {}, signal, true),
    }));

    const endpoint = toolEndpoint(
      {
        name: BROWSER_GATEWAY,
        instructions: BROWSER_INSTRUCTIONS,
        tools: () => Promise.resolve(tools),
      },
      allowed
    )(send);

    return {
      receive: endpoint.receive,
      close: () => {
        endpoint.close();
        backend.close();
      },
    };
  };

const OPEN_TIMEOUT_MS = 5_000;

/**
 * Hosts `endpoint` as the MCP server `name` in `cwd` for the scope. False when the socket
 * doesn't open: the session then runs without that server.
 */
export const hostEndpoint = (
  client: OpenCodeClient,
  options: { readonly name: string; readonly cwd: string },
  endpointFor: EndpointFor
): Effect.Effect<boolean, never, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.promise(
      () =>
        new Promise<(() => void) | null>((resolve) => {
          const path = `/api/experimental/client-mcp?${new URLSearchParams({ name: options.name }).toString()}`;
          const socket = client.socket(inLocation(path, options.cwd));
          let endpoint: Endpoint | null = null;

          const close = () => {
            endpoint?.close();
            endpoint = null;
            socket.close();
          };

          const timer = setTimeout(() => {
            close();
            resolve(null);
          }, OPEN_TIMEOUT_MS);

          socket.onopen = () => {
            clearTimeout(timer);
            endpoint = endpointFor((text) => {
              if (socket.readyState === WebSocket.OPEN) socket.send(text);
            });
            resolve(close);
          };

          socket.onmessage = (event) => endpoint?.receive(String(event.data));

          socket.onerror = () => {
            clearTimeout(timer);
            resolve(null);
          };

          socket.onclose = () => {
            endpoint?.close();
            endpoint = null;
          };
        })
    ),
    (close) => Effect.sync(() => close?.())
  ).pipe(Effect.map((close) => close !== null));
