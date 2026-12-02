/**
 * The gateway's three tools: `search` and `describe` read the backends' catalogues, `call` runs
 * backend tools side by side. Each answers a `tools/call` result; one call's error stays its own.
 */
import { arrayOf, isObject, type Json, type JsonObject, numberOf, stringOf } from "../mcpWire.ts";
import type { Backend, ToolInfo } from "./backend.ts";
import { GATEWAY_TOOLS, parseTarget } from "./file.ts";

const SERVERS =
  "polaris (Constellation, status, visualize…), polaris_browser, polaris_desktop and polaris_simulator";

/** The declarations agy sees: kept small, since agy drops tools past its budget. */
export const DECLARATIONS: ReadonlyArray<JsonObject> = [
  {
    name: GATEWAY_TOOLS.search,
    description: `Find Polaris tools: ${SERVERS}. Search first: returns server.tool names with one line each; then describe, then call. mcp__server__tool names work as server.tool.`,
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Words to match; empty lists all" },
        server: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 200 },
      },
      required: ["query"],
    },
  },
  {
    name: GATEWAY_TOOLS.describe,
    description: "Full description and input schema of Polaris tools, by server.tool name.",
    inputSchema: {
      type: "object",
      properties: { tools: { type: "array", items: { type: "string" } } },
      required: ["tools"],
    },
  },
  {
    name: GATEWAY_TOOLS.call,
    description:
      "Run Polaris tools by server.tool name, side by side; results come back in order, each with its own error.",
    inputSchema: {
      type: "object",
      properties: {
        calls: {
          type: "array",
          items: {
            type: "object",
            properties: { tool: { type: "string" }, arguments: { type: "object" } },
            required: ["tool"],
          },
        },
      },
      required: ["calls"],
    },
  },
];

export const INSTRUCTIONS =
  "Every Polaris tool is behind this server. Search for a tool, describe it for its arguments, then call it as server.tool (polaris.status, polaris_browser.agent_browser_open).";

const text = (body: string): JsonObject => ({ type: "text", text: body });

const toolError = (body: string): JsonObject => ({ content: [text(body)], isError: true });

const messageOf = (error: Error) => error.message;

/** Each backend's tools, or the reason it has none. */
type Catalogue = ReadonlyArray<
  | { readonly backend: Backend; readonly tools: ReadonlyArray<ToolInfo> }
  | { readonly backend: Backend; readonly reason: string }
>;

const catalogue = (backends: ReadonlyArray<Backend>): Promise<Catalogue> =>
  Promise.all(
    backends.map((backend) =>
      backend.tools().then(
        (tools) => ({ backend, tools }),
        (error: Error) => ({ backend, reason: messageOf(error) })
      )
    )
  );

const SUMMARY_LENGTH = 140;

/** A description's first sentence or line, cut to one line. */
export const summary = (description: string) => {
  const first = description.trim().split(/\n|(?<=\.)\s/)[0] ?? "";

  return first.length > SUMMARY_LENGTH ? `${first.slice(0, SUMMARY_LENGTH - 1)}…` : first;
};

const score = (terms: ReadonlyArray<string>, name: string, description: string) => {
  const haystack = description.toLowerCase();

  return terms.reduce(
    (total, term) =>
      total + (name.toLowerCase().includes(term) ? 3 : 0) + (haystack.includes(term) ? 1 : 0),
    0
  );
};

const DEFAULT_LIMIT = 25;

interface SearchInput {
  readonly terms: ReadonlyArray<string>;
  readonly server: string | null;
  readonly limit: number;
}

const decodeSearch = (args: JsonObject): SearchInput => ({
  terms: (stringOf(args.query) ?? "")
    .toLowerCase()
    .split(/[\s,]+/)
    .filter((term) => term !== ""),
  server: stringOf(args.server),
  limit: Math.max(1, Math.min(200, Math.floor(numberOf(args.limit) ?? DEFAULT_LIMIT))),
});

const search = async (backends: ReadonlyArray<Backend>, args: JsonObject) => {
  const input = decodeSearch(args);
  const scoped = backends.filter((b) => input.server === null || b.name === input.server);

  if (scoped.length === 0)
    return toolError(
      `No server ${input.server}; servers: ${backends.map((b) => b.name).join(", ")}`
    );
  const found = await catalogue(scoped);

  const hits = found
    .flatMap((entry) => ("tools" in entry ? entry.tools.map((t) => ({ entry, t })) : []))
    .map(({ entry, t }) => {
      const name = `${entry.backend.name}.${t.name}`;

      return { name, line: summary(t.description), score: score(input.terms, name, t.description) };
    })
    .filter((hit) => input.terms.length === 0 || hit.score > 0)
    .toSorted((a, b) => b.score - a.score || a.name.localeCompare(b.name));

  const shown = hits.slice(0, input.limit);

  const lines = [
    ...shown.map((hit) => `${hit.name}: ${hit.line}`),
    ...(hits.length > shown.length
      ? [`(${hits.length - shown.length} more: narrow the query)`]
      : []),
    ...(shown.length === 0 ? ["No tools match; try fewer or other words."] : []),
    ...found.flatMap((entry) =>
      "reason" in entry ? [`${entry.backend.name} is unavailable: ${entry.reason}`] : []
    ),
  ];

  return { content: [text(lines.join("\n"))] };
};

type Resolved = { readonly error: string } | { readonly backend: Backend; readonly tool: ToolInfo };

/** The backend and tool a name names, or why it doesn't. */
const resolve = async (backends: ReadonlyArray<Backend>, name: string): Promise<Resolved> => {
  const target = parseTarget(name);
  const backend = backends.find((b) => b.name === target?.server);

  if (target === null || backend === undefined)
    return {
      error: `${name} names no server; use server.tool, e.g. polaris.status (search lists them)`,
    };
  const [entry] = await catalogue([backend]);

  if (entry === undefined || "reason" in entry)
    return { error: `${backend.name} is unavailable: ${entry?.reason ?? "unknown"}` };
  const tool = entry.tools.find((t) => t.name === target.tool);

  return tool === undefined
    ? { error: `${backend.name} has no tool ${target.tool}; search for it` }
    : { backend, tool };
};

const describe = async (backends: ReadonlyArray<Backend>, args: JsonObject) => {
  const names = (arrayOf(args.tools) ?? []).map(stringOf);

  if (names.length === 0 || names.some((name) => name === null))
    return toolError('describe takes { tools: ["server.tool", …] }');

  const described = await Promise.all(
    names.map(async (name) => {
      const found = await resolve(backends, name ?? "");

      return "error" in found
        ? { tool: name, error: found.error }
        : { tool: name, description: found.tool.description, inputSchema: found.tool.inputSchema };
    })
  );

  return { content: [text(JSON.stringify(described))] };
};

interface CallOutcome {
  readonly ok: boolean;
  readonly content: ReadonlyArray<Json>;
}

const runOne = async (
  backends: ReadonlyArray<Backend>,
  call: Json,
  signal: AbortSignal
): Promise<CallOutcome> => {
  const name = isObject(call) ? stringOf(call.tool) : null;
  const args = isObject(call) && isObject(call.arguments) ? call.arguments : {};

  const found: Resolved =
    name === null ? { error: "Each call needs a tool" } : await resolve(backends, name);

  if ("error" in found) return { ok: false, content: [text(found.error)] };

  try {
    const result = await found.backend.call(found.tool.name, args, signal);
    const content = isObject(result) ? (arrayOf(result.content) ?? []) : [];

    return { ok: !(isObject(result) && result.isError === true), content };
  } catch (error) {
    return { ok: false, content: [text(error instanceof Error ? error.message : String(error))] };
  }
};

const call = async (backends: ReadonlyArray<Backend>, args: JsonObject, signal: AbortSignal) => {
  const calls = arrayOf(args.calls) ?? [];

  if (calls.length === 0)
    return toolError('call takes { calls: [{ tool: "server.tool", arguments }] }');
  const outcomes = await Promise.all(calls.map((one) => runOne(backends, one, signal)));

  return {
    content: outcomes.flatMap((outcome, index) => {
      const one = calls[index];
      const name = isObject(one) ? (stringOf(one.tool) ?? "?") : "?";

      return [text(`#${index + 1} ${name}: ${outcome.ok ? "ok" : "error"}`), ...outcome.content];
    }),
    isError: outcomes.every((outcome) => !outcome.ok),
  };
};

/** The result of the gateway tool `name`; an unknown name is the agent's error, not the batch's. */
export const runTool = (
  backends: ReadonlyArray<Backend>,
  name: string,
  args: JsonObject,
  signal: AbortSignal
): Promise<JsonObject> => {
  switch (name) {
    case GATEWAY_TOOLS.search:
      return search(backends, args);
    case GATEWAY_TOOLS.describe:
      return describe(backends, args);
    case GATEWAY_TOOLS.call:
      return call(backends, args, signal);
    default:
      return Promise.resolve(toolError(`No tool ${name}: use search, describe or call`));
  }
};
