import { SHARED_MEMORY_OUTCOME_META, SharedMemoryToolOutcome, TurnItem } from "@polaris/protocol";
import { Option, Schema } from "effect";
import { plural } from "../format.ts";
import { polarisMcpTool } from "./index.ts";

const Recorded = Schema.Struct({
  isError: Schema.optional(Schema.Literal(false)),
  _meta: Schema.Struct({ [SHARED_MEMORY_OUTCOME_META]: SharedMemoryToolOutcome }),
});

const decodeRecorded = Schema.decodeUnknownOption(Recorded);

const FX_MEMORY_TOOLS = new Map([
  ["mcp_polaris_recall", "recall"],
  ["mcp_polaris_remember", "remember"],
  ["mcp_polaris_forget", "forget"],
]);

// fx's ACP recording puts the MCP result in the text of a single JSON envelope.
const decodeFxEnvelope = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      server: Schema.Literal("polaris"),
      tool: Schema.String,
      result: Schema.Unknown,
    })
  ),
  { onExcessProperty: "error" }
);

const decodeFxResult = Schema.decodeUnknownOption(
  Schema.Struct({ content: Schema.Array(Schema.Unknown), ...Recorded.fields })
);

type ToolCall = Extract<TurnItem, { readonly _tag: "ToolCall" }>;

const fxEnvelope = (item: ToolCall) => {
  if (item.mcp !== null) return Option.none();
  const envelope = decodeFxEnvelope(item.output);

  return Option.filter(envelope, ({ tool }) => tool === item.name);
};

const fxResult = (item: ToolCall) =>
  Option.flatMap(fxEnvelope(item), ({ result }) => decodeFxResult(result));

const TOOL_FOR_OPERATION = {
  recall: "recall",
  write: "remember",
  update: "remember",
  forget: "forget",
} as const;

/** Metadata only: never infer a successful recall or change from the agent-facing text. */
export const memoryOutcomeOf = (item: ToolCall, live: boolean) => {
  const fxTool = FX_MEMORY_TOOLS.get(item.name);
  const tool = fxTool ?? polarisMcpTool(item);

  if (tool !== "recall" && tool !== "remember" && tool !== "forget") return undefined;

  if (live || item.status !== "completed") return null;
  const recorded = fxTool === undefined ? decodeRecorded(item.output) : fxResult(item);

  if (Option.isNone(recorded)) return null;
  const outcome = recorded.value._meta[SHARED_MEMORY_OUTCOME_META];

  return TOOL_FOR_OPERATION[outcome.operation] === tool ? outcome : null;
};

/**
 * A confirmed fx Memory call read as the Polaris call it carries, so its row is Claude's and
 * Codex's; the caller keeps the recorded call for Show raw. Null for any other call.
 */
export const fxMemoryCall = (item: ToolCall): ToolCall | null => {
  const tool = FX_MEMORY_TOOLS.get(item.name);
  const envelope = fxEnvelope(item);

  if (tool === undefined || Option.isNone(envelope) || memoryOutcomeOf(item, false) == null)
    return null;

  return TurnItem.cases.ToolCall.make({
    ...item,
    name: `mcp__polaris__${tool}`,
    mcp: { server: "polaris", tool },
    output: JSON.stringify(envelope.value.result),
  });
};

const VERBS = { recall: "recalled", write: "wrote", update: "updated", forget: "forgot" } as const;

export const memorySummary = (outcomes: ReadonlyArray<SharedMemoryToolOutcome>): string => {
  const counts = { recall: 0, write: 0, update: 0, forget: 0 };

  for (const outcome of outcomes) counts[outcome.operation] += outcome.count;

  const text = (["recall", "write", "update", "forget"] as const)
    .flatMap((operation) => {
      const count = counts[operation];

      return count === 0 ? [] : [`${VERBS[operation]} ${plural(count, "memory", "memories")}`];
    })
    .join(", ");

  return text === "" ? "No memories recalled" : text.charAt(0).toUpperCase() + text.slice(1);
};
