/** `POST /api/telemetry/mcp`: stateless JSON Streamable HTTP, one MCP server per admitted request. */
import { createHash } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
} from "@modelcontextprotocol/sdk/types.js";
import { Option, Schema } from "effect";
import type { JWTVerifyGetKey } from "jose";
import type { WideEvent } from "../../../../../lib/log";
import type { AdminEnv, AdminStore } from "../../../../../lib/telemetry/adminStore";
import type { Sources } from "../../../../(internal)/telemetry/_lib/sources";
import { authorize } from "./access";
import { Arguments, type Finding } from "./input";
import { callTool, failure, TOOLS, UNAVAILABLE } from "./tools";

const MAX_BODY_BYTES = 64 * 1024;

const WINDOW_MS = 60_000;

const CALLS_PER_WINDOW = 60;

const RATE: Finding = {
  code: "E-TELEMETRY-RATE",
  message: `over ${CALLS_PER_WINDOW} calls this minute`,
  fix: "Wait a minute and call again.",
};

const NOT_JSON: Finding = {
  code: "E-TELEMETRY-INPUT",
  message: "arguments must be a JSON object",
  fix: "Send the tool's inputs as an object.",
};

const decodeArguments = Schema.decodeUnknownOption(Arguments);

const INSTRUCTIONS =
  "Polaris's Product Telemetry, as its admin dashboards show it: anonymous totals and percentiles. Call telemetry_overview for an open question, telemetry_query for one view.";

export interface HandlerDeps {
  readonly env: AdminEnv;
  readonly store: AdminStore | null;
  readonly sources: () => Sources | null;
  readonly now: () => number;
  /** For tests: the Account Server's keys from elsewhere than its JWKS. */
  readonly keys?: JWTVerifyGetKey;
}

/** The finding that refuses a call, or null; a store that can't count refuses, as sign-in does. */
const overRate = async (personId: string, { store, now }: HandlerDeps): Promise<Finding | null> => {
  const person = createHash("sha256").update(personId).digest("hex");
  const key = `polaris:telemetry:mcp:${Math.floor(now() / WINDOW_MS)}:${person}`;

  try {
    const taken = await store?.limits.increment(key, WINDOW_MS);

    if (taken === undefined) return UNAVAILABLE;

    return taken.count > CALLS_PER_WINDOW ? RATE : null;
  } catch {
    return UNAVAILABLE;
  }
};

const serverFor = (personId: string, deps: HandlerDeps, event: WideEvent) => {
  const { server } = new McpServer(
    { name: "Polaris Product Telemetry", version: "1.0.0" },
    { capabilities: { tools: {} }, instructions: INSTRUCTIONS }
  );

  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: TOOLS }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const refused = await overRate(personId, deps);

    const args = Option.getOrNull(decodeArguments(params.arguments ?? {}));
    const finding = refused ?? (args === null ? NOT_JSON : null);

    const result =
      finding === null ? await callTool(params.name, args ?? {}, deps.sources()) : failure(finding);

    if (result === null)
      throw new McpError(
        ErrorCode.InvalidParams,
        `Unknown tool. Fix: use ${TOOLS.map((tool) => tool.name).join(" or ")}.`
      );

    event.tool = params.name;
    event.tool_error = result.isError === true;

    return result;
  });

  return server;
};

const tooLarge = () => new Response("Request body too large.", { status: 413 });

const answer = async (request: Request, deps: HandlerDeps, event: WideEvent) => {
  const access = await authorize(request, deps.env, deps.keys);

  if (!access.ok) return access.response;

  if (request.method !== "POST")
    return new Response("Method not allowed.", { status: 405, headers: { allow: "POST" } });

  if (Number(request.headers.get("content-length") ?? "0") > MAX_BODY_BYTES) return tooLarge();
  const body = await request.arrayBuffer();

  if (body.byteLength > MAX_BODY_BYTES) return tooLarge();

  const server = serverFor(access.personId, deps, event);
  const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });

  try {
    await server.connect(transport);

    return await transport.handleRequest(
      new Request(request.url, { method: "POST", headers: request.headers, body })
    );
  } finally {
    await server.close();
  }
};

/** The event gets the tool's name and whether it failed, never the person, token or result. */
export const telemetryMcp = async (
  request: Request,
  deps: HandlerDeps,
  event: WideEvent
): Promise<Response> => {
  const response = await answer(request, deps, event);
  response.headers.set("cache-control", "private, no-store");

  return response;
};
