import {
  leadDismissalHeadingIndent,
  type ListedDismissal,
} from "../../constellation/loop/format.ts";
import {
  CommandId,
  Constellation,
  ConstellationResult,
  ConstellationFinding,
  ConstellationGraphSlice,
  ConstellationRejected,
  type ConstellationCommand,
  type ConstellationId,
  type ConstellationSettings,
  type LogbookPage,
  type ToolCallReference,
  type WorkspaceId,
} from "@polaris/protocol";
import { Effect, Option, Schema, SchemaIssue } from "effect";
import { graphData } from "../../constellation/data.ts";
import { findingRows } from "../../constellation/delivery/framing.ts";
import { encodeStatusTasks } from "../../constellation/statusJson.ts";
import type { ReceiptMatch } from "../../constellation/claimDraft.ts";
import type { LogbookScope } from "../../constellation/logbook/index.ts";
import type { StatusView } from "../../constellation/statusView.ts";
import type { SessionBinding } from "../binding.ts";
import { describeInputError, inputDecodeOptions } from "../inputIssues.ts";
import {
  CallCommandId,
  CallIdempotency,
  RequestId,
  splitRequestId,
  type Idempotency,
} from "./idempotency.ts";

export interface ConstellationCommands {
  readonly command: (
    binding: SessionBinding,
    id: CommandId,
    command: ConstellationCommand
  ) => Effect.Effect<ConstellationResult, ConstellationRejected>;
  readonly status: (
    binding: SessionBinding,
    id: ConstellationId,
    json: boolean,
    view?: StatusView
  ) => Effect.Effect<ConstellationResult, ConstellationRejected>;
  /** Resolve friendly names against the caller's Constellation and Host catalog. */
  readonly resolve: (
    binding: SessionBinding,
    id: ConstellationId,
    kind: "attempt" | "session" | "host" | "model",
    name: string
  ) => Effect.Effect<string, ConstellationRejected>;
  /** A Task's Logbook, as the binding may read it; a refusal carries no graph. */
  readonly logbook: {
    readonly read: (
      binding: SessionBinding,
      scope: LogbookScope
    ) => Effect.Effect<LogbookPage, ConstellationRejected>;
  };
  /** The Host's Constellation defaults a start's settings lie over; left out, the Daemon's own. */
  readonly defaults?: Effect.Effect<ConstellationSettings>;
  /**
   * ADR 0146: every record a Lead of `id` dismissed, from the Workspace's rows, for the
   * Constellation's completion; left out, none are listed.
   */
  readonly leadDismissals?: (id: ConstellationId) => Effect.Effect<ReadonlyArray<ListedDismissal>>;
  /** What a worker's `claim` may leave out; left out, the worker must give it. */
  readonly claimDraft?: {
    /** The newest finished command item in the caller's own session and Attempt worktree. */
    readonly receipt: (
      binding: SessionBinding,
      match: ReceiptMatch,
      attempt: import("@polaris/protocol").Attempt
    ) => Effect.Effect<ToolCallReference, ConstellationRejected>;
    /** The commits on `head` that `base` lacks, oldest first, in the worker's worktree. */
    readonly commits: (
      worktree: string,
      base: string,
      head: string
    ) => Effect.Effect<ReadonlyArray<string>, ConstellationRejected>;
  };
}

/** Where a Lead's `plan` start goes, and what follows a successful start. */
export interface StartTarget {
  readonly constellationId: ConstellationId;
  /** The caller's Workspace, which a start must name; the input may leave it out. */
  readonly workspaceId: Effect.Effect<WorkspaceId, ConstellationRejected>;
  readonly defaults: Effect.Effect<ConstellationSettings>;
  readonly started: Effect.Effect<void>;
}

/** Moves a closed Lead binding onto the Constellation it started (`McpTokens.advanceLeads`). */
export type LeadStarted = (
  sessionId: SessionBinding["sessionId"],
  constellationId: ConstellationId
) => Effect.Effect<void>;

export interface McpToolResult {
  readonly content: Array<{ type: "text"; text: string }>;
  readonly isError?: boolean;
  readonly structuredContent?: {
    readonly findings?: ReadonlyArray<ConstellationFinding>;
    readonly graph?: ConstellationRejected["graph"];
    readonly revision?: number;
    readonly [key: string]:
      | typeof Schema.Json.Type
      | ReadonlyArray<ConstellationFinding>
      | ConstellationRejected["graph"]
      | undefined;
  };
  /** For Clients, not the model: Harnesses record it with the result (ADR 0123). */
  readonly _meta?: { readonly [key: string]: typeof Schema.Json.Type };
}

/** A `tools/call`'s `_meta` as the Harness sent it (Claude Code's `claudecode/toolUseId`). */
export const McpCallMeta = Schema.Record(Schema.String, Schema.Json);

export type McpCallMeta = typeof McpCallMeta.Type;

export interface BoundTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: ReturnType<typeof Schema.toJsonSchemaDocument>["schema"];
  /** Flat object projection for SDKs that cannot accept a top-level union. The handler validates each verb. */
  readonly sdkInputSchema?: ReturnType<typeof Schema.toJsonSchemaDocument>["schema"];
  readonly call: (
    input: typeof Schema.Json.Type,
    signal?: AbortSignal,
    meta?: McpCallMeta
  ) => Promise<McpToolResult>;
  /** MCP tool annotations; `readOnlyHint` lets a Harness run the tool unasked, in plan mode too. */
  readonly annotations?: ToolAnnotations;
}

/** MCP tool annotations, as `define`, `sessionTool` and hand-built tools take them. */
export interface ToolAnnotations {
  readonly readOnlyHint?: boolean;
  readonly destructiveHint?: boolean;
  readonly idempotentHint?: boolean;
  readonly openWorldHint?: boolean;
}

/** A tool that only reads this Host's state: Harnesses may run it unasked, in plan mode too. */
export const READ_ONLY: ToolAnnotations = { readOnlyHint: true, openWorldHint: false };

export const rejection = (code: string, message: string, fix: string) =>
  new ConstellationRejected({
    findings: [new ConstellationFinding({ code, message, fix })],
    graph: null,
    revision: 0,
  });

export const graphSlice = (result: ConstellationResult) =>
  result.constellation === null
    ? null
    : new ConstellationGraphSlice({
        constellationId: result.constellation.id,
        revision: result.revision,
        tasks: result.constellation.tasks,
        attempts: result.constellation.attempts,
        projections: result.projections,
      });

/** Status JSON keeps each Task's latest Attempt and the one it follows, with its verbatim feedback. */
export const latestAttemptsOnly = (result: ConstellationResult): ConstellationResult => {
  const graph = result.constellation;

  if (graph === null) return result;

  const latest = new Set(
    graph.tasks.flatMap((task) => {
      const attempt = graph.attempts.findLast((a) => a.taskId === task.id);

      if (attempt === undefined) return [];

      return "ref" in attempt.cause ? [attempt.id, attempt.cause.ref] : [attempt.id];
    })
  );

  return new ConstellationResult({
    summary: result.summary,
    next: result.next,
    revision: result.revision,
    sequence: result.sequence,
    constellation: new Constellation({
      ...graphData(graph),
      attempts: graph.attempts.filter((a) => latest.has(a.id)),
    }),
    projections: result.projections,
    proposals: result.proposals,
  });
};

/** What status JSON holds: `tasks` and proposals, and with `graph` the graph they came from. */
export type JsonView = "none" | "tasks" | "graph";

/** Status JSON: `tasks` for a Lead to read (`statusJson.ts`), then the graph it came from. */
const statusJson = (result: ConstellationResult, graph: boolean) =>
  JSON.stringify(
    graph
      ? {
          tasks: encodeStatusTasks(result),
          constellation: result.constellation,
          projections: result.projections,
          proposals: result.proposals,
        }
      : { tasks: encodeStatusTasks(result), proposals: result.proposals }
  );

/** A tool's text stays under this many characters (`polaris/mcp-design`). */
export const TEXT_CAP = 16_000;

const NARROW = "narrow it with task, openOnly or since";

interface LineBlock {
  readonly start: number;
  readonly end: number;
}

const ROUND_LINE = /^ *Round \d+ read:/;

const LOOP_LINE = /^ *Loop · /;

const EVENT_LINE = /^\d+ · /;

const joinedLength = (lines: ReadonlyArray<string>) =>
  lines.reduce((sum, line) => sum + line.length, 0) + Math.max(0, lines.length - 1);

/** Include the immediate Loop or event header above an indented Lead-dismissal block. */
const blockStart = (lines: ReadonlyArray<string>, index: number, indent: string): number => {
  if (indent.length === 0 || index === 0) return index;
  const prev = lines[index - 1]!;

  if (EVENT_LINE.test(prev)) return index - 1;

  if (!ROUND_LINE.test(prev)) return index;
  const loop = index >= 2 && LOOP_LINE.test(lines[index - 2]!) ? index - 2 : index - 1;

  return loop > 1 && lines[loop - 1]!.trim() !== "" ? loop - 1 : loop;
};

/** Line spans `[start, end)` of every Lead-dismissal block in `lines`. */
const dismissalBlocks = (lines: ReadonlyArray<string>): ReadonlyArray<LineBlock> => {
  const blocks: Array<LineBlock> = [];
  let i = 0;

  while (i < lines.length) {
    const indent = leadDismissalHeadingIndent(lines[i]!);

    if (indent === null) {
      i += 1;
      continue;
    }

    const prefix = `${indent}  `;
    let end = i + 1;

    while (end < lines.length && lines[end]!.startsWith(prefix)) end += 1;
    const start = Math.max(blocks.at(-1)?.end ?? 0, blockStart(lines, i, indent));

    blocks.push({ start, end });
    i = end;
  }

  return blocks;
};

const protectedChars = (outline: string) => {
  const lines = outline.split("\n");
  const blocks = dismissalBlocks(lines);

  if (blocks.length === 0) return 0;

  return (
    lines[0]!.length +
    1 +
    blocks.reduce((sum, block) => sum + joinedLength(lines.slice(block.start, block.end)) + 1, 0)
  );
};

/** The first lines of `lines` within `chars`, and how many were left out. */
const headLines = (lines: ReadonlyArray<string>, chars: number) => {
  const kept: Array<string> = [];
  let used = 0;

  for (const line of lines) {
    if (used + line.length + 1 > chars) break;
    kept.push(line);
    used += line.length + 1;
  }

  if (kept.length === 0 && lines.length > 0)
    kept.push(`${lines[0]!.slice(0, Math.max(0, chars - 1))}…`);

  return { text: kept.join("\n"), kept: kept.length, cut: lines.length - kept.length };
};

const packTailBlocks = (
  lines: ReadonlyArray<string>,
  blocks: ReadonlyArray<LineBlock>,
  tailBudget: number
) => {
  const kept: Array<string> = [];
  let used = 0;
  let count = 0;

  for (const block of blocks) {
    const slice = lines.slice(block.start, block.end);
    const chunk = slice.join("\n");
    const cost = chunk.length + (kept.length === 0 ? 0 : 1);

    if (used + cost > tailBudget) continue;
    kept.push(chunk);
    used += cost;
    count += slice.length;
  }

  return { text: kept.join("\n"), count };
};

/** Clip `outline` to `budget`, reserving Lead-dismissal blocks so the cap never drops them. */
const clipOutline = (outline: string, budget: number) => {
  const lines = outline.split("\n");
  const initial = headLines(lines, budget);
  const blocks = dismissalBlocks(lines);
  const cutBlocks = blocks.filter((block) => block.end > initial.kept);

  if (cutBlocks.length === 0) return { head: initial.text, cut: initial.cut, tail: "" };

  const firstCut = cutBlocks[0]!.start;
  const earlier = blocks.filter((block) => block.end <= firstCut);
  const minHeadEnd = Math.max(1, earlier.at(-1)?.end ?? 1);
  const minHeadLen = joinedLength(lines.slice(0, minHeadEnd));
  const tail = packTailBlocks(lines, cutBlocks, Math.max(0, budget - minHeadLen - 1));

  if (tail.text === "") return { head: initial.text, cut: initial.cut, tail: "" };

  const head = headLines(lines.slice(0, firstCut), budget - tail.text.length - 1);

  return { head: head.text, cut: lines.length - head.kept - tail.count, tail: tail.text };
};

/**
 * The outline, the Revision line and the JSON, within `TEXT_CAP`: the graph goes first, then
 * the JSON, then the outline's clippable lines, each with a note on how to narrow the read.
 */
const cappedBody = (
  outline: string,
  revisionLine: string,
  result: ConstellationResult,
  view: JsonView,
  room: number
): string => {
  const json = view === "none" ? "" : `${statusJson(result, view === "graph")}\n`;
  const whole = `${outline}\n${revisionLine}${json}`;

  if (whole.length <= room) return whole;

  if (view === "graph")
    return `${cappedBody(outline, revisionLine, result, "tasks", room - 120)}The graph (constellation, projections) was left out: it would pass ${TEXT_CAP} characters; ${NARROW}, then pass graph: true.\n`;

  const outlineRoom = room - revisionLine.length - json.length - 120;

  if (view === "tasks" && (json.length > room / 2 || protectedChars(outline) > outlineRoom))
    return `${cappedBody(outline, revisionLine, result, "none", room - 120)}The JSON (${json.length} characters) was left out: it would pass ${TEXT_CAP} characters; ${NARROW}.\n`;

  const clipped = clipOutline(outline, outlineRoom);
  const notice = `… ${clipped.cut} more lines left out to stay under ${TEXT_CAP} characters; ${NARROW}.`;

  const body =
    clipped.tail === ""
      ? `${clipped.head}\n${notice}\n`
      : `${clipped.head}\n${notice}\n${clipped.tail}\n`;

  return `${body}${revisionLine}${json}`;
};

const resultText = (
  result: ConstellationResult,
  view: JsonView,
  summary?: string,
  next?: string,
  revision = true
): McpToolResult => {
  const nextLine = `Next: ${next ?? result.next}`;
  const revisionLine = revision ? `Revision: ${result.revision}\n` : "";

  return {
    content: [
      {
        type: "text",
        text: `${cappedBody(summary ?? result.summary, revisionLine, result, view, TEXT_CAP - nextLine.length)}${nextLine}`,
      },
    ],
  };
};

/** The findings alone: for a tool whose refusal must not show the caller the graph. */
export const withoutGraph = (error: ConstellationRejected) =>
  new ConstellationRejected({ findings: error.findings, graph: null, revision: 0 });

/** Each finding on its own rows; structuredContent keeps the raw text. */
export const findingLines = (findings: ReadonlyArray<ConstellationFinding>) =>
  findings.flatMap(findingRows);

/** The generic step, only when some finding has no fix of its own to follow. */
const genericNext = (findings: ReadonlyArray<ConstellationFinding>) =>
  findings.some((finding) => finding.fix.trim() === "")
    ? ["Next: Apply these fixes and retry; read status if the graph changed."]
    : [];

/** A refusal with no graph: each finding and its fix, with no Revision line. */
export const findingsResult = (findings: ReadonlyArray<ConstellationFinding>): McpToolResult => ({
  isError: true,
  structuredContent: { findings, graph: null, revision: 0 },
  content: [
    { type: "text", text: [...findingLines(findings), ...genericNext(findings)].join("\n") },
  ],
});

/** A refusal; with a graph behind it, it also names the revision the fixes apply to. */
export const errorResult = (error: ConstellationRejected): McpToolResult =>
  error.graph === null && error.revision === 0
    ? findingsResult(error.findings)
    : {
        isError: true,
        structuredContent: {
          findings: error.findings,
          graph: error.graph,
          revision: error.revision,
        },
        content: [
          {
            type: "text",
            text: [
              ...findingLines(error.findings),
              `Revision: ${error.revision}`,
              ...genericNext(error.findings),
            ].join("\n"),
          },
        ],
      };

/** A tool's input schema; Structs refuse unknown fields here as decoding does (`inputDecodeOptions`). */
export const jsonSchema = (schema: Schema.Constraint) => {
  const document = Schema.toJsonSchemaDocument(schema, { onExcessProperty: "error" });

  return { ...document.schema, $defs: document.definitions };
};

const requestIdSchema = Schema.toJsonSchemaDocument(RequestId).schema;

/**
 * One closed object over alternative inputs, each field optional: Harness APIs refuse a
 * top-level anyOf. The tool decodes with the union, which says which fields go together.
 */
export const flatJsonSchema = (alternatives: ReadonlyArray<Schema.Constraint>) => {
  const documents = alternatives.map((alternative) => jsonSchema(alternative));

  return {
    type: "object" as const,
    properties: Object.fromEntries(
      documents.flatMap((document) => Object.entries(propertiesOf(document)))
    ),
    additionalProperties: false as const,
    $defs: Object.fromEntries(documents.flatMap((document) => Object.entries(document.$defs))),
  };
};

const WithProperties = Schema.Struct({ properties: Schema.Record(Schema.String, Schema.Unknown) });

type JsonSchemaObject = ReturnType<typeof Schema.toJsonSchemaDocument>["schema"];

const propertiesOf = (schema: JsonSchemaObject) =>
  Option.match(Schema.decodeUnknownOption(WithProperties)(schema), {
    onNone: () => ({}),
    onSome: ({ properties }) => properties,
  });

/** A mutating tool's schema also takes `requestId`, the call's idempotency key. */
export const withRequestId = <T extends JsonSchemaObject>(schema: T) => ({
  ...schema,
  properties: {
    ...propertiesOf(schema),
    requestId: requestIdSchema,
  },
});

/** An `E-INPUT` refusal naming each offending path in `input` and the shape it expects. */
export const inputRejection = (
  name: string,
  error: Schema.SchemaError | SchemaIssue.Issue,
  input: Schema.Json
) => {
  const { message, fix } = describeInputError(name, error, input);

  return rejection("E-INPUT", message, fix);
};

/** A malformed `requestId`, refused at its own path. */
export const requestIdRejection = (name: string, error: Schema.SchemaError, input: Schema.Json) =>
  inputRejection(name, new SchemaIssue.Pointer(["requestId"], error.issue), input);

/** A result's first line built from the call's input and the command's result (M7). */
export class Summary<I> {
  constructor(readonly of: (input: I, result: ConstellationResult) => string) {}
}

/** Who calls, and the ids their mutating calls commit under. */
export interface ToolCaller {
  readonly sessionId: SessionBinding["sessionId"];
  readonly ids: Idempotency;
}

export const toolFactory = (
  read: () => Effect.Effect<ConstellationResult, ConstellationRejected>,
  caller?: ToolCaller
) => {
  const contextualize = (error: ConstellationRejected) => {
    if (error.graph !== null || error.revision !== 0) return Effect.succeed(errorResult(error));

    return read().pipe(
      Effect.map((current) =>
        errorResult(
          new ConstellationRejected({
            findings: error.findings,
            graph: graphSlice(current),
            revision: current.revision,
          })
        )
      ),
      Effect.catchTag("ConstellationRejected", () => Effect.succeed(errorResult(error)))
    );
  };

  /** The call's command id, from its key and input; forgotten again if the call is rejected. */
  const keyed = <A>(
    name: string,
    input: typeof Schema.Json.Type,
    run: (rest: typeof Schema.Json.Type) => Effect.Effect<A, ConstellationRejected>
  ) =>
    splitRequestId(input).pipe(
      Effect.mapError((error) => requestIdRejection(name, error, input)),
      Effect.flatMap(({ requestId, rest }) => {
        if (caller === undefined) return run(rest);
        const call = caller.ids.begin(caller.sessionId, name, requestId, rest);

        return run(rest).pipe(
          Effect.provideService(CallCommandId, call.id),
          Effect.provideService(CallIdempotency, caller.ids),
          Effect.tapError(() => Effect.sync(call.rejected))
        );
      })
    );

  return <S extends Schema.Decoder<unknown>>(
    name: string,
    description: string,
    schema: S,
    execute: (input: S["Type"]) => Effect.Effect<ConstellationResult, ConstellationRejected>,
    options: {
      readonly json?: (input: S["Type"]) => JsonView;
      /** Fixed, or built from the input and the command's result (M7). */
      readonly summary?: string | Summary<S["Type"]>;
      readonly next?: string;
      /** It commits a command: it takes a `requestId` and a retry never acts twice. */
      readonly mutates?: boolean;
      /** A refusal carries its findings only, never a graph slice from the command or status. */
      readonly graphFree?: boolean;
      /** False when the result has nothing to do with the graph: no `Revision:` line. */
      readonly revision?: boolean;
      /** MCP annotations; every tool that only reads takes `READ_ONLY`. */
      readonly annotations?: ToolAnnotations;
      /** A specific refusal for an input the schema rejects, such as a retired shape. */
      readonly misuse?: (
        input: typeof Schema.Json.Type,
        error: Schema.SchemaError
      ) => ConstellationRejected | null;
    } = {}
  ): BoundTool => {
    const run = (input: typeof Schema.Json.Type) =>
      Schema.decodeUnknownEffect(schema)(input, inputDecodeOptions).pipe(
        Effect.mapError(
          (error) => options.misuse?.(input, error) ?? inputRejection(name, error, input)
        ),
        Effect.flatMap((decoded) =>
          execute(decoded).pipe(
            Effect.map((result) =>
              resultText(
                result,
                options.json?.(decoded) ?? "none",
                options.summary instanceof Summary
                  ? options.summary.of(decoded, result)
                  : options.summary,
                options.next,
                options.revision
              )
            )
          )
        )
      );

    const tool: BoundTool = {
      name,
      description,
      inputSchema:
        options.mutates === true ? withRequestId(jsonSchema(schema)) : jsonSchema(schema),
      call: (input) =>
        Effect.runPromise(
          (options.mutates === true ? keyed(name, input, run) : run(input)).pipe(
            Effect.catchTag("ConstellationRejected", (error) =>
              options.graphFree === true
                ? Effect.succeed(errorResult(withoutGraph(error)))
                : contextualize(error)
            )
          )
        ),
    };

    return options.annotations === undefined ? tool : { ...tool, annotations: options.annotations };
  };
};
