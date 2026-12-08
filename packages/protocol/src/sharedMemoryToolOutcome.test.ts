import { expect, test } from "bun:test";
import { Schema } from "effect";
import { TurnItem } from "./domain.ts";
import { SHARED_MEMORY_OUTCOME_META, SharedMemoryToolOutcome } from "./sharedMemoryToolOutcome.ts";

const WireItem = Schema.fromJsonString(TurnItem);

test("a recorded Tool Call carries the outcome alongside unchanged agent-facing content", () => {
  const content = [{ type: "text", text: "2 saved lessons:" }];
  const outcome = SharedMemoryToolOutcome.make({ operation: "recall", count: 2 });

  const call = TurnItem.cases.ToolCall.make({
    id: "synthetic-call",
    name: "polaris.recall",
    mcp: { server: "polaris", tool: "recall" },
    input: { limit: 10 },
    output: { content, _meta: { [SHARED_MEMORY_OUTCOME_META]: outcome } },
    status: "completed",
  });

  const recorded = Schema.decodeSync(WireItem)(Schema.encodeSync(WireItem)(call));
  expect(recorded).toMatchObject({
    output: {
      content,
      _meta: { "polaris/shared-memory-outcome": { operation: "recall", count: 2 } },
    },
  });
});
