import { SHARED_MEMORY_OUTCOME_META, TurnItem } from "@polaris/protocol";
import { expect, test } from "bun:test";
import { memoryCall, memoryResult, syntheticMemoryTurn } from "../output/sharedMemory.testing.ts";
import { summaryText } from "./gitClauses.ts";
import { completedItemView, liveItemView } from "./items.ts";
import { withLiveWell } from "./liveWell.ts";
import { type Entry, groupItems } from "./runs.ts";
import type { ToolOutput } from "./toolCalls/index.ts";

const label = (entry: Entry) => {
  if (entry.kind === "run") return summaryText(entry.summary);

  if (entry.kind === "item") return entry.item.id;

  return entry.kind;
};

const recall = (id: string, count: number) =>
  memoryCall(id, "recall", memoryResult({ operation: "recall", count }));

const remember = (id: string, operation: "write" | "update") =>
  memoryCall(id, "remember", memoryResult({ operation, count: 1 }));

const forgot = (id: string) =>
  memoryCall(id, "forget", memoryResult({ operation: "forget", count: 1 }));

test("Memory gets its own ordered disclosure next to Tools and a lone empty recall gets a row", () => {
  expect(groupItems(syntheticMemoryTurn).map(label)).toEqual([
    "Read 10 files, searched for 6 patterns, ran 1 command",
    "Recalled 1 memory, wrote 1 memory, updated 1 memory, forgot 1 memory",
    "sample-prose",
    "No memories recalled",
  ]);

  const calls = [
    forgot("f1"),
    remember("w1", "write"),
    recall("r0", 0),
    recall("r3", 3),
    remember("u1", "update"),
    remember("w2", "write"),
    recall("r1", 1),
    remember("u2", "update"),
    forgot("f2"),
  ].map(completedItemView);

  const [entry] = groupItems(calls);
  expect(groupItems(calls).map(label)).toEqual([
    "Recalled 4 memories, wrote 2 memories, updated 2 memories, forgot 2 memories",
  ]);
  expect(entry?.kind === "run" ? entry.items.map(({ id }) => id) : []).toEqual(
    calls.map(({ id }) => id)
  );
});

test("Memory runs split at other calls and reasoning, even at a source lifted out of the flow", () => {
  const I = TurnItem.cases;

  const search = I.ToolCall.make({
    id: "web",
    name: "WebFetch",
    kind: "fetch",
    input: { url: "https://example.test/synthetic" },
    output: null,
    status: "completed",
  });

  const thought = I.Reasoning.make({
    id: "thought",
    text: "Synthetic reasoning",
    startedAt: null,
    endedAt: null,
  });

  const read = I.ToolCall.make({
    id: "read",
    name: "Read",
    input: { file_path: "fixture.ts" },
    output: null,
    status: "completed",
  });

  const items = [
    recall("r1", 1),
    search,
    remember("w1", "write"),
    read,
    recall("r2", 2),
    thought,
    forgot("f1"),
  ];

  expect(groupItems(items.map(completedItemView)).map(label)).toEqual([
    "Recalled 1 memory",
    "sources",
    "Wrote 1 memory",
    "read",
    "Recalled 2 memories",
    "thought",
    "Forgot 1 memory",
  ]);
});

test("completed Memory stays in its own disclosure while the Turn is still working", () => {
  const entries = groupItems([
    completedItemView(recall("only", 1)),
    ...syntheticMemoryTurn.slice(0, 2),
  ]);

  expect(withLiveWell(entries, true).map(label)).toEqual(["Recalled 1 memory", "well"]);
});

test.each(["running", "failed", "declined"] as const)(
  "%s calls do not count even with success metadata",
  (status) => {
    const call = memoryCall("pending", "remember", memoryResult({ operation: "write", count: 1 }), {
      status,
    });

    expect(groupItems([completedItemView(call)]).map(label)).toEqual(["pending"]);
  }
);

test("a streamed snapshot marked completed is not yet a completed Memory outcome", () => {
  const call = recall("streaming", 1);
  const live = liveItemView(call.id, { item: call, output: "", outputNewlines: 0, text: "" });

  expect(groupItems([live]).map(label)).toEqual(["streaming"]);
});

test("an MCP error, invalid/mismatched metadata, and unknown legacy text keep individual rows", () => {
  const calls = [
    memoryCall(
      "error",
      "remember",
      memoryResult({ operation: "write", count: 1 }, "Saved L-9", true)
    ),
    memoryCall("fraction", "recall", memoryResult({ operation: "recall", count: 1.5 })),
    memoryCall("over-limit", "recall", memoryResult({ operation: "recall", count: 21 })),
    memoryCall("zero-write", "remember", memoryResult({ operation: "write", count: 0 })),
    memoryCall("wrong-op", "forget", memoryResult({ operation: "recall", count: 1 })),
    memoryCall("legacy-recall", "recall", [{ type: "text", text: "10 saved lessons:" }]),
    memoryCall("legacy-remember", "remember", "Saved L-9 (revision 1)."),
    memoryCall("typed-not-polaris", "recall", memoryResult({ operation: "recall", count: 2 }), {
      server: "unrelated",
    }),
  ];

  expect(groupItems(calls.map(completedItemView)).map(label)).toEqual(calls.map(({ id }) => id));
});

const fxRecallName = "mcp_polaris_recall";

const fxRecallEnvelope = {
  server: "polaris",
  tool: fxRecallName,
  result: {
    content: [{ type: "text", text: "Synthetic lesson summary" }],
    isError: false,
    _meta: { [SHARED_MEMORY_OUTCOME_META]: { operation: "recall", count: 2 } },
  },
};

const fxCall = (id: string, output: ToolOutput, name = fxRecallName) =>
  TurnItem.cases.ToolCall.make({
    id,
    name,
    kind: "other",
    status: "completed",
    input: { query: "Synthetic query" },
    output,
  });

test("replayed fx ACP output contributes a count-only Memory disclosure in Turn order", () => {
  const output = JSON.stringify(fxRecallEnvelope);
  const call = fxCall("fx-recall", output);

  const entries = groupItems([
    completedItemView(call),
    completedItemView(fxCall("fx-no-meta", "Unknown result")),
    completedItemView(remember("direct-remember", "write")),
  ]);

  expect(entries.map(label)).toEqual(["Recalled 2 memories", "fx-no-meta", "Wrote 1 memory"]);
  expect(entries[0]).toMatchObject({ memory: true, items: [{ id: call.id, output }] });
});

test.each([
  ["remember", "write", "Wrote 1 memory"],
  ["remember", "update", "Updated 1 memory"],
  ["forget", "forget", "Forgot 1 memory"],
])("fx %s recognizes %s", (tool, operation, summary) => {
  const name = `mcp_polaris_${tool}`;

  const output = JSON.stringify({
    ...fxRecallEnvelope,
    tool: name,
    result: memoryResult({ operation, count: 1 }),
  });

  const item = completedItemView(fxCall("fx-mutation", output, name));

  expect(groupItems([item]).map(label)).toEqual([summary]);
});

test("fx keeps ordinary rows for unverified outcomes and conflicting identities", () => {
  const envelope = fxRecallEnvelope;

  const wrongName = TurnItem.cases.ToolCall.make({
    ...fxCall("wrong-name", JSON.stringify(envelope)),
    name: "mcp_polaris_forget",
  });

  const wrongIdentity = TurnItem.cases.ToolCall.make({
    ...fxCall("wrong-identity", JSON.stringify(envelope)),
    mcp: { server: "unrelated", tool: "recall" },
  });

  const failed = TurnItem.cases.ToolCall.make({
    ...fxCall("failed", JSON.stringify(envelope)),
    status: "failed",
  });

  const calls = [
    fxCall(
      "missing-meta",
      JSON.stringify({
        ...envelope,
        result: { content: [{ type: "text", text: "2 saved lessons" }], isError: false },
      })
    ),
    fxCall(
      "wrong-op",
      JSON.stringify({ ...envelope, result: memoryResult({ operation: "forget", count: 1 }) })
    ),
    fxCall(
      "invalid-count",
      JSON.stringify({ ...envelope, result: memoryResult({ operation: "recall", count: 1.5 }) })
    ),
    fxCall(
      "mcp-error",
      JSON.stringify({ ...envelope, result: { ...envelope.result, isError: true } })
    ),
    fxCall("wrong-server", JSON.stringify({ ...envelope, server: "polaris_desktop" })),
    fxCall("bare-tool", JSON.stringify({ ...envelope, tool: "recall" })),
    fxCall("extra-key", JSON.stringify({ ...envelope, isError: true })),
    fxCall("unknown", "{unrecognized output"),
    fxCall("unwrapped", envelope.result),
    wrongName,
    wrongIdentity,
    failed,
  ];

  const views = calls.map(completedItemView);

  expect(groupItems(views).map(label)).toEqual(calls.map(({ id }) => id));
  expect(views.map((view) => (view.kind === "tool" ? [view.name, view.view] : null))).toEqual(
    calls.map(({ name }) => [name, null])
  );
});

test.each(["claude", "codex"] as const)(
  "%s MCP result envelope decodes using the normalized server identity",
  (harness) => {
    const call = memoryCall("recorded", "recall", memoryResult({ operation: "recall", count: 2 }), {
      harness,
      server: "polaris_1",
    });

    const normalized = TurnItem.cases.ToolCall.make({ ...call, name: "recall" });
    const older = TurnItem.cases.ToolCall.make({ ...call, mcp: null });

    const conflict = TurnItem.cases.ToolCall.make({
      ...call,
      mcp: { server: "unrelated", tool: "recall" },
    });

    expect(groupItems([completedItemView(normalized)]).map(label)).toEqual(["Recalled 2 memories"]);
    expect(groupItems([completedItemView(older)]).map(label)).toEqual(["Recalled 2 memories"]);
    expect(groupItems([completedItemView(conflict)]).map(label)).toEqual(["recorded"]);
  }
);
