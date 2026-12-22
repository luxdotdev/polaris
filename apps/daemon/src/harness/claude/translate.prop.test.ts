import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { TurnId, TurnItem } from "@polaris/protocol";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { HarnessEvent } from "../HarnessDriver.ts";
import type { Previous } from "./readPrevious.ts";
import { ClaudeTranslator, type FileReads } from "./translate.ts";

const recorded = (line: string): SDKMessage => {
  // SAFETY: every line is an SDK message, recorded or built in its wire shape.
  return JSON.parse(line) as SDKMessage;
};

const streamEvent = (eventJson: string, parentToolUseId: string | null = null): SDKMessage =>
  recorded(
    `{"type":"stream_event","parent_tool_use_id":${JSON.stringify(parentToolUseId)},"event":${eventJson}}`
  );

/** One SDK assistant message, with its own uuid; sending the same frame again is a redelivery. */
const assistantFrame = (
  messageId: string,
  content: ReadonlyArray<object>,
  parentToolUseId: string | null = null,
  uuid = `${messageId}:${content.length}`
): SDKMessage =>
  recorded(
    JSON.stringify({
      type: "assistant",
      uuid,
      parent_tool_use_id: parentToolUseId,
      message: {
        id: messageId,
        role: "assistant",
        content,
        usage: { input_tokens: 10, output_tokens: 5 },
      },
    })
  );

const userToolResult = (
  toolUseId: string,
  content: string,
  isError = false,
  parentToolUseId: string | null = null
): SDKMessage =>
  recorded(
    JSON.stringify({
      type: "user",
      parent_tool_use_id: parentToolUseId,
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: toolUseId, content, is_error: isError }],
      },
      tool_use_result: null,
    })
  );

type ToolStep = {
  readonly kind: "tool";
  readonly name: "Read" | "Bash" | "Write" | "Edit" | "TodoWrite" | "Agent";
  readonly resolve: boolean;
  readonly duplicateResult: boolean;
  readonly decline: boolean;
  readonly isError: boolean;
  readonly previousTiming: "before" | "after" | "never";
};

type StepSpec =
  | { readonly kind: "text"; readonly text: string; readonly redeliver: boolean }
  | { readonly kind: "thinking"; readonly text: string }
  | ToolStep;

const stepGen = gen.oneOf<StepSpec>([
  gen.record({
    kind: gen.constant("text" as const),
    text: gen.constantFrom("hello", "world", "done"),
    redeliver: gen.bool(),
  }),
  gen.record({
    kind: gen.constant("thinking" as const),
    text: gen.constantFrom("hmm", "plan", ""),
  }),
  gen.record({
    kind: gen.constant("tool" as const),
    name: gen.constantFrom("Read", "Bash", "Write", "Edit", "TodoWrite", "Agent"),
    resolve: gen.bool(),
    duplicateResult: gen.bool(),
    decline: gen.bool(),
    isError: gen.bool(),
    previousTiming: gen.constantFrom("before", "after", "never"),
  }),
]);

const turnGen = gen.array(gen.array(stepGen, { minLength: 1, maxLength: 4 }), {
  minLength: 1,
  maxLength: 3,
});

const toolInputFor = (name: ToolStep["name"], index: number) => {
  switch (name) {
    case "Bash":
      return { command: `echo ${index}` };
    case "Write":
      return { file_path: `/repo/f${index}.ts`, content: `new-${index}` };
    case "Edit":
      return { file_path: `/repo/f${index}.ts`, old_string: "a", new_string: `b-${index}` };
    case "TodoWrite":
      return {
        todos: [{ content: `step ${index}`, status: "in_progress", activeForm: `doing ${index}` }],
      };
    case "Agent":
      return { description: `sub ${index}`, subagent_type: "general-purpose", prompt: "go" };
    default:
      return { file_path: `/repo/f${index}.ts` };
  }
};

/** Per item: zero or more ItemUpdated/ItemDelta, then exactly one ItemCompleted and nothing after. */
const assertItemLifecycle = (events: ReadonlyArray<HarnessEvent>, label: string) => {
  const completed = new Map<string, TurnItem>();

  for (const event of events) {
    if (HarnessEvent.$is("ItemUpdated")(event)) {
      const key = `${event.subagentId ?? ""}:${event.item.id}`;
      expect(completed.has(key), `${label}:updated-after-completed:${key}`).toBe(false);
    } else if (HarnessEvent.$is("ItemDelta")(event)) {
      const key = `${event.subagentId ?? ""}:${event.itemId}`;
      expect(completed.has(key), `${label}:delta-after-completed:${key}`).toBe(false);
    } else if (HarnessEvent.$is("ItemCompleted")(event)) {
      const key = `${event.subagentId ?? ""}:${event.item.id}`;
      const prior = completed.get(key);

      if (prior !== undefined) {
        // ReplyTimer intentionally completes an AssistantMessage a second time once message_delta attaches stats.
        const isStatsEnrichment =
          TurnItem.guards.AssistantMessage(prior) &&
          TurnItem.guards.AssistantMessage(event.item) &&
          prior.stats === null &&
          event.item.stats !== null;

        expect(isStatsEnrichment, `${label}:duplicate-completed:${key}`).toBe(true);
      }

      completed.set(key, event.item);
    }
  }

  for (const event of events) {
    if (HarnessEvent.$is("ItemUpdated")(event)) {
      const key = `${event.subagentId ?? ""}:${event.item.id}`;
      expect(completed.has(key), `${label}:updated-never-completed:${key}`).toBe(true);
    } else if (HarnessEvent.$is("ItemDelta")(event)) {
      const key = `${event.subagentId ?? ""}:${event.itemId}`;
      expect(completed.has(key), `${label}:delta-never-completed:${key}`).toBe(true);
    }
  }
};

/** Each text block completes once, under its block index (the id its deltas used), with its text. */
const assertReplies = (
  events: ReadonlyArray<HarnessEvent>,
  expected: ReadonlyMap<string, string>
) => {
  const replies = new Map<string, string>();

  for (const event of events) {
    if (
      HarnessEvent.$is("ItemCompleted")(event) &&
      event.subagentId === undefined &&
      TurnItem.guards.AssistantMessage(event.item)
    )
      replies.set(event.item.id, event.item.text);
  }

  expect(Object.fromEntries(replies), "replies-by-block-index").toEqual(
    Object.fromEntries(expected)
  );

  // A text block's deltas stream under the id its completion has.
  for (const event of events) {
    const text = HarnessEvent.$is("ItemDelta")(event) ? expected.get(event.itemId) : undefined;

    if (HarnessEvent.$is("ItemDelta")(event) && text !== undefined)
      expect(event.text, `delta-text:${event.itemId}`).toBe(text);
  }
};

const emitThinkingStep = (
  translator: ClaudeTranslator,
  events: Array<HarnessEvent>,
  messageId: string,
  blockIdx: number,
  stepIdx: number,
  text: string,
  includeStreamEvents: boolean
) => {
  if (includeStreamEvents) {
    events.push(
      ...translator.onMessage(
        streamEvent(
          JSON.stringify({
            type: "content_block_start",
            index: blockIdx,
            content_block: { type: "thinking", thinking: "" },
          })
        )
      )
    );

    if (text !== "") {
      events.push(
        ...translator.onMessage(
          streamEvent(
            JSON.stringify({
              type: "content_block_delta",
              index: blockIdx,
              delta: { type: "thinking_delta", thinking: text },
            })
          )
        )
      );
    }

    events.push(
      ...translator.onMessage(
        streamEvent(JSON.stringify({ type: "content_block_stop", index: blockIdx }))
      )
    );
  }

  events.push(
    ...translator.onMessage(
      assistantFrame(
        messageId,
        [{ type: "thinking", thinking: text, signature: `sig_${stepIdx}` }],
        null,
        `think-${stepIdx}`
      )
    )
  );
};

const emitToolStep = async (
  translator: ClaudeTranslator,
  events: Array<HarnessEvent>,
  deferredReads: Array<{ readonly resolve: (prev: Previous) => void }>,
  messageId: string,
  stepIdx: number,
  step: ToolStep
) => {
  const toolId = `tu_${stepIdx}`;
  const beforeCount = deferredReads.length;
  events.push(
    ...translator.onMessage(
      assistantFrame(
        messageId,
        [
          {
            type: "tool_use",
            id: toolId,
            name: step.name,
            input: toolInputFor(step.name, stepIdx),
          },
        ],
        null,
        `tool-${stepIdx}`
      )
    )
  );
  const addedRead = deferredReads.length > beforeCount ? deferredReads[beforeCount] : undefined;

  if (step.name === "Agent") {
    events.push(
      ...translator.onMessage(
        recorded(
          JSON.stringify({
            type: "system",
            subtype: "task_started",
            task_id: `task_${stepIdx}`,
            tool_use_id: toolId,
            description: `sub ${stepIdx}`,
            subagent_type: "general-purpose",
            is_backgrounded: false,
            session_id: "s1",
          })
        )
      )
    );
    events.push(
      ...translator.onMessage(
        assistantFrame(
          `sub_${stepIdx}`,
          [{ type: "text", text: "sub reply" }],
          toolId,
          `sub-text-${stepIdx}`
        )
      )
    );
  }

  if (addedRead !== undefined && step.previousTiming === "before") {
    addedRead.resolve(`old-${stepIdx}`);
    await Promise.resolve();
  }

  if (step.decline) translator.markDeclined(toolId);

  if (step.resolve) {
    events.push(...translator.onMessage(userToolResult(toolId, `out-${stepIdx}`, step.isError)));

    if (step.duplicateResult)
      events.push(...translator.onMessage(userToolResult(toolId, `out-${stepIdx}`, step.isError)));
  }

  if (addedRead !== undefined && step.previousTiming === "after") {
    addedRead.resolve(`old-${stepIdx}`);
    await Promise.resolve();
  }
};

const emitStep = async (
  translator: ClaudeTranslator,
  events: Array<HarnessEvent>,
  deferredReads: Array<{ readonly resolve: (prev: Previous) => void }>,
  messageId: string,
  blockIdx: number,
  stepIdx: number,
  step: StepSpec,
  includeStreamEvents: boolean
) => {
  if (step.kind === "text") {
    // Equal texts are legitimate blocks of their own; only a redelivered frame is dropped.
    const { text } = step;

    if (includeStreamEvents) {
      events.push(
        ...translator.onMessage(
          streamEvent(
            JSON.stringify({
              type: "content_block_delta",
              index: blockIdx,
              delta: { type: "text_delta", text },
            })
          )
        )
      );
    }

    const frame = assistantFrame(messageId, [{ type: "text", text }], null, `text-${stepIdx}`);
    events.push(...translator.onMessage(frame));

    if (step.redeliver) events.push(...translator.onMessage(frame));

    return;
  }

  if (step.kind === "thinking") {
    emitThinkingStep(
      translator,
      events,
      messageId,
      blockIdx,
      stepIdx,
      step.text,
      includeStreamEvents
    );

    return;
  }

  await emitToolStep(translator, events, deferredReads, messageId, stepIdx, step);
};

propTest(
  "claude translator keeps valid item lifecycle across multi-message SDK sequences and duplicate tool results",
  property(turnGen, gen.bool(), async (messages, includeStreamEvents) => {
    const events: Array<HarnessEvent> = [];
    const deferredReads: Array<{ readonly resolve: (prev: Previous) => void }> = [];

    const files: FileReads = {
      readPrevious: () =>
        new Promise<Previous>((resolve) => {
          deferredReads.push({ resolve });
        }),
      emit: (more) => {
        events.push(...more);
      },
    };

    let ms = 1_000;

    const translator = new ClaudeTranslator(
      "/repo",
      null,
      () => {
        ms += 100;

        return new Date(ms).toISOString();
      },
      files
    );

    const turnId = TurnId.make("turn-1");
    translator.beginTurn(turnId);

    let stepSeq = 0;
    const expectedReplies = new Map<string, string>();

    for (const [mIdx, steps] of messages.entries()) {
      const messageId = `msg_${mIdx}`;

      if (includeStreamEvents) {
        events.push(
          ...translator.onMessage(
            streamEvent(JSON.stringify({ type: "message_start", message: { id: messageId } }))
          )
        );
      }

      for (const [bIdx, step] of steps.entries()) {
        if (step.kind === "text") expectedReplies.set(`${messageId}:${bIdx}`, step.text);
        await emitStep(
          translator,
          events,
          deferredReads,
          messageId,
          bIdx,
          stepSeq++,
          step,
          includeStreamEvents
        );
      }

      if (includeStreamEvents) {
        events.push(
          ...translator.onMessage(
            streamEvent(
              JSON.stringify({
                type: "message_delta",
                delta: {},
                usage: { output_tokens: 20 + mIdx },
              })
            )
          )
        );
      }
    }

    events.push(...translator.closeOpenTools(turnId, "failed"));
    translator.endTurn("completed");

    for (const d of deferredReads) d.resolve("late-old");
    await Promise.resolve();

    assertItemLifecycle(events, "claude-multi");
    assertReplies(events, expectedReplies);
  })
);

test("recorded Claude fixtures obey item lifecycle", () => {
  for (const name of ["background-turn.jsonl", "subagent-turn.jsonl"]) {
    const lines = readFileSync(join(import.meta.dir, "fixtures", name), "utf8")
      .split("\n")
      .filter((line) => line.trim() !== "");

    const translator = new ClaudeTranslator("/repo");
    const turnId = TurnId.make(`fix-${name}`);
    translator.beginTurn(turnId);
    const events = lines.flatMap((line) => translator.onMessage(recorded(line)));
    events.push(...translator.closeOpenTools(turnId, "failed"));
    translator.endTurn("completed");
    expect(events.some(HarnessEvent.$is("ItemCompleted")), `${name}:has-items`).toBe(true);
    assertItemLifecycle(events, name);
  }
});

test("claude-duplicate-assistant-shifts-item-ids (ENG-1471)", () => {
  const translator = new ClaudeTranslator("/repo");
  translator.beginTurn(TurnId.make("turn-1"));

  const msg = assistantFrame("msg_dup", [{ type: "text", text: "hello" }]);
  const first = translator.onMessage(msg);
  const second = translator.onMessage(msg);

  const firstIds = first.flatMap((e) => (HarnessEvent.$is("ItemCompleted")(e) ? [e.item.id] : []));

  const secondIds = second.flatMap((e) =>
    HarnessEvent.$is("ItemCompleted")(e) ? [e.item.id] : []
  );

  expect(firstIds, "first-delivery-id").toEqual(["msg_dup:0"]);
  expect(secondIds, "duplicate-delivery-stable").toEqual([]);
});

test("claude-repeated-tool-use-drops-previous (ENG-1471)", () => {
  const translator = new ClaudeTranslator("/repo");
  translator.beginTurn(TurnId.make("turn-1"));

  const writeUse = assistantFrame("msg_1", [
    {
      type: "tool_use",
      id: "tu_w",
      name: "Write",
      input: { file_path: "/repo/a.ts", content: "new\n" },
    },
  ]);

  translator.onMessage(writeUse);
  translator.onPrevious("tu_w", "old\n");
  translator.onMessage(writeUse);
  const done = translator.onMessage(userToolResult("tu_w", "ok"));

  const completed = done.find(HarnessEvent.$is("ItemCompleted"));
  expect(
    completed !== undefined && TurnItem.guards.FileChange(completed.item),
    "completed-file-change"
  ).toBe(true);

  if (completed !== undefined && TurnItem.guards.FileChange(completed.item)) {
    expect(completed.item.changes[0]?.patch?.diff ?? "", "previous-preserved").toContain("-old");
  }
});

test("claude-repeated-tool-use-after-result-reopens-item (ENG-1471)", () => {
  const translator = new ClaudeTranslator("/repo");
  translator.beginTurn(TurnId.make("turn-1"));

  const readUse = assistantFrame("msg_1", [
    { type: "tool_use", id: "tu_r", name: "Read", input: { file_path: "/repo/a.ts" } },
  ]);

  const events = [
    ...translator.onMessage(readUse),
    ...translator.onMessage(userToolResult("tu_r", "ok")),
    ...translator.onMessage(readUse),
  ];

  assertItemLifecycle(events, "replayed-tool-use-after-result");
});

test("claude-read-previous-emits-after-end-turn (ENG-1471)", async () => {
  const asyncEvents: Array<HarnessEvent> = [];
  const pending: Array<(prev: Previous) => void> = [];

  const translator = new ClaudeTranslator("/repo", null, () => "2026-01-01T00:00:00.000Z", {
    readPrevious: () =>
      new Promise<Previous>((resolve) => {
        pending.push(resolve);
      }),
    emit: (ev) => asyncEvents.push(...ev),
  });

  translator.beginTurn(TurnId.make("turn-1"));
  translator.onMessage(
    assistantFrame("msg_1", [
      {
        type: "tool_use",
        id: "tu_w",
        name: "Write",
        input: { file_path: "/repo/a.ts", content: "new\n" },
      },
    ])
  );
  translator.endTurn("completed");

  for (const resolve of pending) resolve("old\n");
  await Promise.resolve();

  expect(asyncEvents, "no-emit-after-end-turn").toEqual([]);
});
