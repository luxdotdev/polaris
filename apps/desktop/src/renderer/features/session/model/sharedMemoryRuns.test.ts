import { TurnItem } from "@polaris/protocol";
import { expect, test } from "bun:test";
import { memoryCall, memoryResult, syntheticMemoryTurn } from "../output/sharedMemory.testing.ts";
import { completedItemView, liveItemView } from "./items.ts";
import { withLiveWell } from "./liveWell.ts";
import { type Entry, groupItems } from "./runs.ts";

const label = (entry: Entry) => {
  if (entry.kind === "run") return entry.summary;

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
