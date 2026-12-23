/**
 * The gateway's three tools: `search` and `describe` read the backends' catalogues, `call` runs
 * backend tools side by side. Each answers a `tools/call` result; one call's error stays its own.
 */
import { arrayOf, isObject, type Json, type JsonObject, numberOf, stringOf } from "../mcpWire.ts";
import type { Backend, ToolInfo } from "./backend.ts";
import { callHeading } from "./callFrames.ts";
import { GATEWAY_TOOLS, parseTarget } from "./file.ts";

const SERVERS =
  "polaris (Constellation, status, visualize…), polaris_browser, polaris_desktop and polaris_simulator";

const DEFAULT_LIMIT = 25;

/** Search shows input schemas when this many tools or fewer match, so the next step is call. */
const SCHEMA_HITS = 5;

/** A schema longer than this is left to describe. */
const SCHEMA_CHARS = 4_000;

/** The declarations agy sees: kept small, since agy drops tools past its budget. */
const declarations = (browser: boolean) => [
  {
    name: GATEWAY_TOOLS.search,
    description: browser
      ? "Find Browser tools by keyword. Returns polaris_browser.tool names and input schemas for up to five matches. Search first, then call."
      : `Find Polaris tools: ${SERVERS}. Search first: returns server.tool names with one line each, and their input schemas when ${SCHEMA_HITS} or fewer match; then call. mcp__server__tool names work as server.tool.`,
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Words to match; empty lists all" },
        server: { type: "string", description: "Only this server's tools, e.g. polaris_browser" },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 200,
          default: DEFAULT_LIMIT,
          description: "Most tools to list",
        },
      },
      required: ["query"],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: GATEWAY_TOOLS.describe,
    description:
      "Full description and input schema of Polaris tools, by server.tool name. Only when search showed no schema.",
    inputSchema: {
      type: "object",
      properties: { tools: { type: "array", items: { type: "string" } } },
      required: ["tools"],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: GATEWAY_TOOLS.call,
    description: browser
      ? "Run one Browser tool by polaris_browser.tool name. Each call may require approval."
      : "Run Polaris tools by server.tool name, side by side; results come back in order, each with its own error.",
    inputSchema: {
      type: "object",
      properties: {
        calls: {
          type: "array",
          ...(browser ? { minItems: 1, maxItems: 1 } : undefined),
          items: {
            type: "object",
            properties: { tool: { type: "string" }, arguments: { type: "object" } },
            required: ["tool"],
          },
        },
      },
      required: ["calls"],
    },
    annotations: { readOnlyHint: false },
  },
];

export const DECLARATIONS = declarations(false);

export const BROWSER_DECLARATIONS = declarations(true);

export const BROWSER_INSTRUCTIONS =
  "Search for Browser tools, then call one at a time as polaris_browser.tool. Use describe for schemas search omitted.";

export const INSTRUCTIONS =
  "Every Polaris tool is behind this server. Search for a tool, then call it as server.tool (polaris.status, polaris_browser.agent_browser_open); search shows the input schemas of a few matches, and describe gives any other.";

const text = (body: string): JsonObject => ({ type: "text", text: body });

const toolError = (body: string): JsonObject => ({ content: [text(body)], isError: true });

const messageOf = (error: Error) => error.message;

/** A backend's tools, or the reason it has none. */
const catalogue = (backend: Backend, matches: (tool: ToolInfo) => boolean) =>
  backend.tools(matches).then(
    (tools) => ({ backend, tools }),
    (error: Error) => ({ backend, reason: messageOf(error) })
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

const searchMatch = (
  terms: ReadonlyArray<string>,
  server: string
): ((tool: ToolInfo) => boolean) => {
  const [term] = terms;

  if (term === undefined) return () => true;

  // A description mentioning a tool isn't a cached hit for its name.
  if (terms.length === 1 && /^[\w.-]+$/.test(term))
    return (tool) =>
      tool.name.toLowerCase() === term || `${server}.${tool.name}`.toLowerCase() === term;

  const qualifier = server.toLowerCase();
  const prefix = `${qualifier}.`;

  // `polaris.sta` names tools by their start; a bare `polaris` or `polaris.` names none.
  const names = terms.flatMap((word) =>
    word.startsWith(prefix) && word !== prefix ? [word.slice(prefix.length)] : []
  );

  const keywords = terms.filter((word) => word !== qualifier && !word.startsWith(prefix));

  return (tool) =>
    names.some((name) => tool.name.toLowerCase().startsWith(name)) ||
    score(keywords, tool.name, tool.description) > 0;
};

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

/** A tool's input schema on one line, or where to read it when it is long. */
const schemaLine = (name: string, schema: Json) => {
  const json = JSON.stringify(schema);

  return json.length > SCHEMA_CHARS
    ? `input: ${json.length} characters of schema; describe ${name} for it`
    : `input: ${json}`;
};

/** The required fields `args` lacks, by the schema's own `required` list. */
const missingFields = (schema: Json, args: JsonObject) =>
  (isObject(schema) ? (arrayOf(schema.required) ?? []) : [])
    .flatMap((field) => {
      const key = stringOf(field);

      return key === null ? [] : [key];
    })
    .filter((key) => !(key in args));

const INVALID_INPUT = /invalid input|invalid params|E-INPUT/i;

const search = async (backends: ReadonlyArray<Backend>, args: JsonObject) => {
  const input = decodeSearch(args);
  const scoped = backends.filter((b) => input.server === null || b.name === input.server);

  if (scoped.length === 0)
    return toolError(
      `No server ${input.server}; servers: ${backends.map((b) => b.name).join(", ")}`
    );

  const found = await Promise.all(
    scoped.map((backend) => catalogue(backend, searchMatch(input.terms, backend.name)))
  );

  const hits = found
    .flatMap((entry) => ("tools" in entry ? entry.tools.map((t) => ({ entry, t })) : []))
    .map(({ entry, t }) => {
      const name = `${entry.backend.name}.${t.name}`;

      return {
        name,
        line: summary(t.description),
        schema: t.inputSchema,
        score: score(input.terms, name, t.description),
      };
    })
    .filter((hit) => input.terms.length === 0 || hit.score > 0)
    .toSorted((a, b) => b.score - a.score || a.name.localeCompare(b.name));

  const shown = hits.slice(0, input.limit);

  const lines = [
    ...shown.map((hit) =>
      shown.length <= SCHEMA_HITS
        ? `${hit.name}: ${hit.line}\n  ${schemaLine(hit.name, hit.schema)}`
        : `${hit.name}: ${hit.line}`
    ),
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
  const matches = (tool: ToolInfo) => tool.name === target.tool;
  const entry = await catalogue(backend, matches);

  if ("reason" in entry) return { error: `${backend.name} is unavailable: ${entry.reason}` };
  const tool = entry.tools.find(matches);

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

/** Whether a backend's error result is a refusal of the arguments. */
const saysInvalidInput = (content: ReadonlyArray<Json>) =>
  content.some((block) => isObject(block) && INVALID_INPUT.test(stringOf(block.text) ?? ""));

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
  const schema = text(`Input schema of ${name}: ${JSON.stringify(found.tool.inputSchema)}`);
  const missing = missingFields(found.tool.inputSchema, args);

  if (missing.length > 0)
    return { ok: false, content: [text(`${name} needs ${missing.join(", ")}.`), schema] };

  try {
    const result = await found.backend.call(found.tool.name, args, signal);
    const content = isObject(result) ? (arrayOf(result.content) ?? []) : [];
    const ok = !(isObject(result) && result.isError === true);

    return { ok, content: !ok && saysInvalidInput(content) ? [...content, schema] : content };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);

    return {
      ok: false,
      content: INVALID_INPUT.test(message) ? [text(message), schema] : [text(message)],
    };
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

      const lengths = outcome.content.flatMap((block) => {
        const body = isObject(block) && block.type === "text" ? stringOf(block.text) : null;

        return body === null ? [] : [body.length];
      });

      return [text(callHeading(index, name, outcome.ok, lengths)), ...outcome.content];
    }),
    isError: outcomes.every((outcome) => !outcome.ok),
  };
};

/** The result of the gateway tool `name`; an unknown name is the agent's error, not the batch's. */
export const runTool = (
  backends: ReadonlyArray<Backend>,
  name: string,
  args: JsonObject,
  signal: AbortSignal,
  browser = false
): Promise<JsonObject> => {
  switch (name) {
    case GATEWAY_TOOLS.search:
      return search(backends, args);
    case GATEWAY_TOOLS.describe:
      return describe(backends, args);
    case GATEWAY_TOOLS.call:
      if (browser && arrayOf(args.calls)?.length !== 1)
        return Promise.resolve(
          toolError("Call one Browser tool at a time. Use one entry in calls.")
        );

      return call(backends, args, signal);
    default:
      return Promise.resolve(toolError(`No tool ${name}: use search, describe or call`));
  }
};
