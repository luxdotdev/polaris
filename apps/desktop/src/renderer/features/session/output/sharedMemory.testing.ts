import { SHARED_MEMORY_OUTCOME_META, TurnItem } from "@polaris/protocol";
import type { Schema } from "effect";
import { completedItemView } from "../model/items.ts";
import type { ToolInput } from "../model/toolCalls/index.ts";

export const SYNTHETIC_TITLE = "Synthetic release checklist";

export const SYNTHETIC_BODY = "Synthetic detail: keep test artifacts separate.";

export const SYNTHETIC_ID = "L-4242";

export const memoryResult = (
  outcome: typeof Schema.Json.Type,
  text = "Saved lesson:",
  isError = false
): typeof Schema.Json.Type => {
  const result = {
    content: [{ type: "text", text }],
    _meta: { [SHARED_MEMORY_OUTCOME_META]: outcome },
  };

  return isError ? { ...result, isError } : result;
};

interface MemoryCall {
  readonly harness?: "claude" | "codex";
  readonly server?: string;
  readonly input?: ToolInput;
  readonly status?: "completed" | "running" | "failed" | "declined";
}

const I = TurnItem.cases;

export const memoryCall = (
  id: string,
  tool: "recall" | "remember" | "forget",
  output: typeof Schema.Json.Type,
  { harness = "claude", server = "polaris", input = {}, status = "completed" }: MemoryCall = {}
) =>
  I.ToolCall.make({
    id,
    name: harness === "claude" ? `mcp__${server}__${tool}` : `${server}.${tool}`,
    kind: "mcp",
    mcp: { server, tool },
    input,
    output,
    status,
  });

/** A Memory call as fx's ACP recording keeps it: no MCP identity, the result in a JSON envelope. */
export const fxMemoryCall = (
  id: string,
  tool: "recall" | "remember" | "forget",
  result: typeof Schema.Json.Type,
  input: ToolInput = {}
) =>
  I.ToolCall.make({
    id,
    name: `mcp_polaris_${tool}`,
    title: tool,
    kind: "other",
    mcp: null,
    input,
    output: JSON.stringify({ server: "polaris", tool: `mcp_polaris_${tool}`, result }),
    status: "completed",
  });

const read = (n: number) =>
  I.ToolCall.make({
    id: `sample-read-${n}`,
    name: "Read",
    kind: "read",
    status: "completed",
    input: { file_path: `fixture/file-${n}.ts` },
    output: null,
  });

const grep = (n: number) =>
  I.ToolCall.make({
    id: `sample-grep-${n}`,
    name: "Grep",
    kind: "search",
    status: "completed",
    input: { pattern: `fixture-${n}` },
    output: null,
  });

export const syntheticMemoryTurn = [
  ...Array.from({ length: 10 }, (_, n) => read(n)),
  ...Array.from({ length: 6 }, (_, n) => grep(n)),
  I.CommandExecution.make({
    id: "sample-command",
    command: "bun test fixture",
    cwd: "/fixture",
    output: "",
    exitCode: 0,
    status: "completed",
  }),
  memoryCall(
    "sample-recall",
    "recall",
    memoryResult(
      { operation: "recall", count: 1 },
      `Saved lesson:\n${SYNTHETIC_ID} · ${SYNTHETIC_TITLE}\n\n${SYNTHETIC_BODY}`
    ),
    { input: { id: SYNTHETIC_ID } }
  ),
  memoryCall("sample-remember", "remember", memoryResult({ operation: "write", count: 1 }), {
    input: { title: SYNTHETIC_TITLE, body: SYNTHETIC_BODY },
  }),
  memoryCall("sample-update", "remember", memoryResult({ operation: "update", count: 1 }), {
    input: { id: SYNTHETIC_ID, expectedRevision: 1, title: SYNTHETIC_TITLE, body: SYNTHETIC_BODY },
  }),
  memoryCall("sample-forget", "forget", memoryResult({ operation: "forget", count: 1 }), {
    input: { id: SYNTHETIC_ID, expectedRevision: 2 },
  }),
  I.AssistantMessage.make({ id: "sample-prose", text: "The fixture is ready to review." }),
  memoryCall(
    "sample-empty",
    "recall",
    memoryResult({ operation: "recall", count: 0 }, "No saved lessons matched.")
  ),
].map(completedItemView);
