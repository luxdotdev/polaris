/**
 * `POST /mcp` (README: The MCP endpoint): stateless JSON Streamable HTTP through the MCP SDK,
 * one server per request, behind a Remote Agent's access token. Logs one metadata line a request.
 */
import { REMOTE_AGENT_SCOPE } from "@polaris/protocol";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { Option, Schema } from "effect";
import type { GatewayConfig } from "../config.ts";
import type { Log } from "../log.ts";
import { type Agent, bearerOf, type TokenVerifier } from "../auth/tokens.ts";
import { INSTRUCTIONS, TOOLS } from "./catalog.ts";
import { failure, finding, outcomeOf, type ToolResult } from "./result.ts";
import type { CallFacts, ToolArguments, ToolCall } from "./tools.ts";

/** The largest request body. */
export const MAX_BODY_BYTES = 1024 * 1024;

/** Every call is answered within this. */
export const REQUEST_BUDGET_MS = 55_000;

/**
 * The scopes a 401 asks for. `offline_access` departs from MCP's SHOULD NOT on purpose: an SDK
 * client then asks for a refresh token, so it needs no new sign-in every 15 minutes.
 */
export const CHALLENGE_SCOPE = `${REMOTE_AGENT_SCOPE} offline_access`;

export const metadataPathFor = (resourcePath: string) =>
  `/.well-known/oauth-protected-resource${resourcePath}`;

const Envelope = Schema.Struct({
  method: Schema.String,
  params: Schema.optionalKey(Schema.Struct({ name: Schema.optionalKey(Schema.String) })),
});

const decodeEnvelope = Schema.decodeUnknownOption(Envelope);

/** `gateway.request`'s fields (README: What it stores and logs). */
interface RequestLine {
  id: string;
  method: string | null;
  tool: string | null;
  person: string | null;
  client: string | null;
  host: string | null;
  outcome: string | null;
  wait: number | null;
  requestBytes: number;
  responseBytes: number;
  requestId: boolean;
}

const decodeArguments = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Json));

const NOT_JSON = finding(
  "E-INPUT",
  "arguments must be a JSON object",
  "Send the tool's arguments as an object."
);

export interface McpHttpOptions {
  readonly config: GatewayConfig;
  readonly verifier: TokenVerifier;
  readonly tools: (call: ToolCall) => Promise<ToolResult>;
  /** Takes one call from the agent's rate; false when it is over. */
  readonly allow: (personId: string, clientId: string) => boolean;
  readonly log: Log;
}

const RATE = finding("E-RATE", "Over 60 calls a minute", "Wait 20 s and call again.");

const BROKEN = finding(
  "E-GATEWAY",
  "Polaris could not complete the call",
  "Call again in a minute."
);

export const mcpHttp = (options: McpHttpOptions) => {
  const { config, log } = options;
  const metadataUrl = `${config.origin}${metadataPathFor("/mcp")}`;

  const challenge = (status: 401 | 403, error: string | null) => {
    const parts = [
      ...(error === null ? [] : [`error="${error}"`]),
      `scope="${CHALLENGE_SCOPE}"`,
      `resource_metadata="${metadataUrl}"`,
    ];

    return new Response(null, {
      status,
      headers: { "www-authenticate": `Bearer ${parts.join(", ")}` },
    });
  };

  /** One MCP server for one request: `tools/list` from the catalog, `tools/call` to the tools. */
  const serverFor = (token: string, agent: Agent, facts: CallFacts, outcome: { value: string }) => {
    const server = new Server(
      { name: "polaris", version: "1.0.0" },
      { capabilities: { tools: {} }, instructions: INSTRUCTIONS }
    );

    server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: TOOLS }));

    const run = (name: string, args: ToolArguments | null): Promise<ToolResult> => {
      if (!options.allow(agent.personId, agent.clientId)) return Promise.resolve(failure([RATE]));

      if (args === null) return Promise.resolve(failure([NOT_JSON]));

      return options
        .tools({
          token,
          personId: agent.personId,
          name,
          args,
          deadline: Date.now() + REQUEST_BUDGET_MS - 1_000,
          facts,
        })
        .catch(() => failure([BROKEN]));
    };

    server.setRequestHandler(CallToolRequestSchema, async (request) => {
      const args = Option.getOrNull(decodeArguments(request.params.arguments ?? {}));
      const result = await run(request.params.name, args);

      outcome.value = outcomeOf(result);

      return result;
    });

    return server;
  };

  const answer = async (request: Request, token: string, agent: Agent, line: RequestLine) => {
    const declared = Number(request.headers.get("content-length") ?? "0");

    if (declared > MAX_BODY_BYTES) return new Response("Request body too large", { status: 413 });
    const text = await request.text();
    line.requestBytes = text.length;

    if (text.length > MAX_BODY_BYTES)
      return new Response("Request body too large", { status: 413 });
    let body: unknown;

    try {
      body = JSON.parse(text);
    } catch {
      return Response.json(
        { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } },
        { status: 400 }
      );
    }

    const envelope = Option.getOrNull(decodeEnvelope(body));
    line.method = envelope?.method ?? null;
    line.tool = envelope?.method === "tools/call" ? (envelope.params?.name ?? null) : null;
    const facts: CallFacts = { hostId: null, wait: null, requestId: false };
    const outcome = { value: "ok" };
    const server = serverFor(token, agent, facts, outcome);

    const transport = new WebStandardStreamableHTTPServerTransport({
      enableJsonResponse: true,
    });

    await server.connect(transport);

    try {
      const response = await transport.handleRequest(request, { parsedBody: body });
      Object.assign(line, {
        host: facts.hostId,
        wait: facts.wait,
        requestId: facts.requestId,
        outcome: outcome.value,
      });

      return response;
    } finally {
      void server.close();
    }
  };

  return async (request: Request): Promise<Response> => {
    const started = Date.now();

    const line: RequestLine = {
      id: crypto.randomUUID(),
      method: null,
      tool: null,
      person: null,
      client: null,
      host: null,
      outcome: null,
      wait: null,
      requestBytes: 0,
      responseBytes: 0,
      requestId: false,
    };

    const response = await (async () => {
      if (request.method !== "POST")
        return new Response("Method Not Allowed", { status: 405, headers: { allow: "POST" } });
      const token = bearerOf(request);

      if (token === null) return challenge(401, null);
      const check = await options.verifier.access(token);

      if (!check.ok) {
        if (check.reason === "unavailable")
          return new Response("The Account Server's keys could not be fetched", {
            status: 503,
            headers: { "retry-after": "60" },
          });

        return check.reason === "scope"
          ? challenge(403, "insufficient_scope")
          : challenge(401, check.reason === "missing" ? null : "invalid_token");
      }

      line.person = check.value.personId;
      line.client = check.value.clientId;

      return answer(request, token, check.value, line);
    })();

    const sent = response.clone();
    line.responseBytes = (await sent.arrayBuffer()).byteLength;
    line.outcome ??= String(response.status);
    log("gateway.request", { ...line, durationMs: Date.now() - started });

    return response;
  };
};
