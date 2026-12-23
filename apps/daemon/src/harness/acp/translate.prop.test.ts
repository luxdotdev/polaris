import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { TurnId } from "@polaris/protocol";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { Option, Schema } from "effect";
import { HarnessEvent } from "../HarnessDriver.ts";
import * as P from "./protocol.ts";
import { newTranslator, type Translator } from "./translate.ts";

const decodeUpdate = Schema.decodeUnknownOption(P.SessionUpdate);

const FixtureLine = Schema.Struct({
  from: Schema.String,
  message: Schema.Struct({
    method: Schema.optional(Schema.String),
    params: Schema.optional(Schema.Struct({ update: Schema.Unknown })),
  }),
});

const decodeFixtureLine = Schema.decodeUnknownOption(FixtureLine);

type AcpToolOp = {
  readonly kind: "tool";
  readonly toolKind: P.ToolKind;
  readonly updates: number;
  readonly finalStatus: "completed" | "failed" | "declined";
  /** When the agent's permission request repeats the call: never, or after one of its stages. */
  readonly permissionCallAt: "none" | "call" | "updates" | "end";
};

type AcpOp =
  | {
      readonly kind: "chunk";
      readonly type: "agent_message_chunk" | "agent_thought_chunk";
      readonly messageId: string | null;
      readonly text: string;
    }
  | AcpToolOp
  | {
      readonly kind: "plan";
      readonly stepCount: number;
    }
  /** Antigravity's `update_steps`: a tool call that sets the Turn's plan. */
  | { readonly kind: "steps"; readonly stepCount: number }
  | {
      readonly kind: "errorNotice";
      readonly title: string;
    }
  /** The agent repeats the latest ended tool call's final update. */
  | { readonly kind: "replay" };

const acpOpGen = gen.oneOf<AcpOp>([
  gen.record({
    kind: gen.constant("chunk" as const),
    type: gen.constantFrom("agent_message_chunk" as const, "agent_thought_chunk" as const),
    messageId: gen.constantFrom("m1", "m2", null),
    text: gen.constantFrom("hi", " there", "done"),
  }),
  gen.record({
    kind: gen.constant("tool" as const),
    toolKind: gen.constantFrom(
      "read" as const,
      "execute" as const,
      "edit" as const,
      "search" as const
    ),
    updates: gen.int({ min: 0, max: 2 }),
    finalStatus: gen.constantFrom("completed" as const, "failed" as const, "declined" as const),
    permissionCallAt: gen.constantFrom(
      "none" as const,
      "call" as const,
      "updates" as const,
      "end" as const
    ),
  }),
  gen.record({
    kind: gen.constant("plan" as const),
    stepCount: gen.int({ min: 1, max: 3 }),
  }),
  gen.record({
    kind: gen.constant("steps" as const),
    stepCount: gen.int({ min: 1, max: 3 }),
  }),
  gen.record({
    kind: gen.constant("errorNotice" as const),
    title: gen.constantFrom("Timeout", "Rate limit"),
  }),
  gen.record({ kind: gen.constant("replay" as const) }),
]);

const opsGen = gen.array(acpOpGen, { minLength: 1, maxLength: 7 });

/** Per item: zero or more ItemUpdated/ItemDelta, then exactly one ItemCompleted and nothing after. */
const assertItemLifecycle = (events: ReadonlyArray<HarnessEvent>, label: string) => {
  const completed = new Set<string>();

  for (const event of events) {
    if (HarnessEvent.$is("ItemUpdated")(event)) {
      expect(
        completed.has(event.item.id),
        `${label}:updated-after-completed:${event.item.id}`
      ).toBe(false);
    } else if (HarnessEvent.$is("ItemDelta")(event)) {
      expect(completed.has(event.itemId), `${label}:delta-after-completed:${event.itemId}`).toBe(
        false
      );
    } else if (HarnessEvent.$is("ItemCompleted")(event)) {
      expect(completed.has(event.item.id), `${label}:duplicate-completed:${event.item.id}`).toBe(
        false
      );
      completed.add(event.item.id);
    }
  }

  for (const event of events) {
    if (HarnessEvent.$is("ItemUpdated")(event)) {
      expect(
        completed.has(event.item.id),
        `${label}:updated-never-completed:${event.item.id}`
      ).toBe(true);
    } else if (HarnessEvent.$is("ItemDelta")(event)) {
      expect(completed.has(event.itemId), `${label}:delta-never-completed:${event.itemId}`).toBe(
        true
      );
    }
  }
};

const applyToolOp = (translator: Translator, turnId: TurnId, i: number, op: AcpToolOp) => {
  const toolCallId = `tc_${i}`;
  const locations = op.toolKind === "edit" ? [{ path: `/repo/f${i}.ts` }] : undefined;

  const fields: P.ToolCallFields = {
    toolCallId,
    kind: op.toolKind,
    title: `tool ${i}`,
    status: "pending",
    locations,
  };

  const permissionCall = (at: AcpToolOp["permissionCallAt"]) => {
    if (op.permissionCallAt === at) translator.toolCall(turnId, fields);
  };

  translator.update(turnId, { sessionUpdate: "tool_call", ...fields });
  permissionCall("call");

  for (let u = 0; u < op.updates; u++) {
    translator.update(turnId, {
      sessionUpdate: "tool_call_update",
      toolCallId,
      status: "in_progress",
    });
  }

  permissionCall("updates");

  if (op.finalStatus === "declined") {
    translator.decline(turnId, toolCallId);
  } else {
    translator.update(turnId, {
      sessionUpdate: "tool_call_update",
      toolCallId,
      status: op.finalStatus,
    });
  }

  permissionCall("end");
};

const stepsFields = (i: number, stepCount: number): P.ToolCallFields => {
  const steps = Array.from({ length: stepCount }, (_, s) => ({
    title: `op ${i} step ${s}`,
    status: s === 0 ? "in_progress" : "pending",
  }));

  return { toolCallId: `tc_${i}`, name: "update_steps", kind: "other", rawInput: { steps } };
};

/** An ended call's final update as the agent repeats it; none for a declined call. */
const finalUpdate = (op: AcpOp, i: number): P.SessionUpdate | null => {
  if (op.kind === "steps")
    return {
      sessionUpdate: "tool_call_update",
      ...stepsFields(i, op.stepCount),
      status: "completed",
    };

  if (op.kind === "tool" && op.finalStatus !== "declined")
    return { sessionUpdate: "tool_call_update", toolCallId: `tc_${i}`, status: op.finalStatus };

  return null;
};

/** The latest tool or steps op before `i` that ended with a status update, as its final update. */
const replayTarget = (ops: ReadonlyArray<AcpOp>, i: number) => {
  for (let j = i - 1; j >= 0; j--) {
    const update = finalUpdate(ops[j]!, j);

    if (update !== null) return update;
  }

  return null;
};

const applyAcpOp = (
  translator: Translator,
  turnId: TurnId,
  ops: ReadonlyArray<AcpOp>,
  i: number,
  replays: boolean
) => {
  const op = ops[i]!;

  if (op.kind === "replay") {
    const target = replays ? replayTarget(ops, i) : null;

    if (target !== null) translator.update(turnId, target);
  } else if (op.kind === "chunk") {
    translator.update(turnId, {
      sessionUpdate: op.type,
      messageId: op.messageId,
      content: { type: "text", text: op.text },
    });
  } else if (op.kind === "tool") {
    applyToolOp(translator, turnId, i, op);
  } else if (op.kind === "steps") {
    const fields = stepsFields(i, op.stepCount);
    translator.update(turnId, { sessionUpdate: "tool_call", ...fields, status: "in_progress" });
    translator.update(turnId, {
      sessionUpdate: "tool_call_update",
      ...fields,
      status: "completed",
    });
  } else if (op.kind === "plan") {
    translator.update(turnId, {
      sessionUpdate: "plan",
      entries: Array.from({ length: op.stepCount }, (_, s) => ({
        content: `step ${s}`,
        status: s === 0 ? "in_progress" : "pending",
      })),
    });
  } else {
    translator.update(turnId, {
      sessionUpdate: "notice",
      severity: "error",
      title: op.title,
      description: null,
    });
  }
};

const translatorInto = (events: Array<HarnessEvent>) => {
  let ms = 1_000;

  return newTranslator(
    "/repo",
    {
      emit: (e) => events.push(e),
      onModeChanged: () => {},
      onConfigOptions: () => {},
    },
    () => new Date((ms += 100)).toISOString()
  );
};

const runOps = (ops: ReadonlyArray<AcpOp>, replays = true): Array<HarnessEvent> => {
  const events: Array<HarnessEvent> = [];
  const translator = translatorInto(events);
  const turnId = TurnId.make("turn-1");

  for (const i of ops.keys()) applyAcpOp(translator, turnId, ops, i, replays);
  translator.endTurn(turnId);

  return events;
};

propTest(
  "acp translator preserves item lifecycle across generated session updates",
  property(opsGen, (ops) => {
    const events = runOps(ops);
    assertItemLifecycle(events, "acp");
  })
);

propTest(
  "acp translator ignores a permission request's repeat of an announced tool call",
  property(opsGen, (ops) => {
    const stripped: Array<AcpOp> = ops.map((op): AcpOp =>
      op.kind === "tool" ? { ...op, permissionCallAt: "none" } : op
    );

    expect(runOps(ops), "same-events").toEqual(runOps(stripped));
  })
);

propTest(
  "acp translator ignores a replay of an ended tool call, open text included",
  property(opsGen, (ops) => {
    expect(runOps(ops), "same-events").toEqual(runOps(ops, false));
  })
);

/** Turn 1 runs `ops`; Turn 2 opens text and a plan, then (if `replays`) gets every ended call again. */
const runTwoTurns = (ops: ReadonlyArray<AcpOp>, replays: boolean): Array<HarnessEvent> => {
  const events: Array<HarnessEvent> = [];
  const translator = translatorInto(events);
  const first = TurnId.make("turn-1");
  const second = TurnId.make("turn-2");

  for (const i of ops.keys()) applyAcpOp(translator, first, ops, i, false);
  translator.endTurn(first);

  const text = (t: string): P.SessionUpdate => ({
    sessionUpdate: "agent_message_chunk",
    messageId: "m-2",
    content: { type: "text", text: t },
  });

  translator.update(second, text("open"));
  translator.update(second, {
    sessionUpdate: "plan",
    entries: [{ content: "newer step", status: "in_progress" }],
  });

  for (const [i, op] of ops.entries()) {
    const update = replays ? finalUpdate(op, i) : null;

    if (update !== null) translator.update(second, update);
  }

  translator.update(second, text(" text"));
  translator.endTurn(second);

  return events;
};

propTest(
  "acp translator ignores a later Turn's replay of an ended Turn's calls, plans included",
  property(opsGen, (ops) => {
    expect(runTwoTurns(ops, true), "same-events").toEqual(runTwoTurns(ops, false));
  })
);

/** One gateway call's updates: how many tools it names each time, and how it ends. */
const gatewayCallGen = gen.record({
  sizes: gen.array(gen.int({ min: 0, max: 4 }), { minLength: 1, maxLength: 5 }),
  end: gen.constantFrom(
    "completed" as const,
    "failed" as const,
    "declined" as const,
    "turn" as const
  ),
});

propTest(
  "each tool behind agy's gateway completes once, however the call is rewritten or ends",
  property(gatewayCallGen, ({ sizes, end }) => {
    const events: Array<HarnessEvent> = [];
    const turnId = TurnId.make("t");

    const translator = newTranslator("/repo", {
      harness: "antigravity",
      injected: new Set(["polaris"]),
      emit: (event) => events.push(event),
      onModeChanged: () => {},
      onConfigOptions: () => {},
    });

    const update = (size: number, status: P.ToolCallFields["status"]) =>
      translator.update(turnId, {
        sessionUpdate: "tool_call_update",
        toolCallId: "tc",
        name: "call_mcp_tool",
        kind: "execute",
        status,
        rawInput: {
          ServerName: "polaris",
          ToolName: "call",
          Arguments: { calls: Array.from({ length: size }, (_, n) => ({ tool: `polaris.t${n}` })) },
        },
      });

    for (const size of sizes) update(size, "in_progress");

    if (end === "declined") translator.decline(turnId, "tc");
    else if (end !== "turn") update(sizes.at(-1) ?? 0, end);
    translator.endTurn(turnId);

    assertItemLifecycle(events, "gateway");
  })
);

test("recorded ACP fixtures obey item lifecycle", () => {
  for (const file of ["antigravity-turn.jsonl", "fx-ask-turn.jsonl", "fx-auto-turn.jsonl"]) {
    const lines = readFileSync(join(import.meta.dir, "testing/fixtures", file), "utf8")
      .split("\n")
      .filter((line) => line.trim() !== "");

    const events: Array<HarnessEvent> = [];

    const translator = newTranslator(
      "/repo",
      {
        harness: file.startsWith("fx-") ? "fx" : "antigravity",
        emit: (e) => events.push(e),
        onModeChanged: () => {},
        onConfigOptions: () => {},
      },
      () => "2026-01-01T00:00:00.000Z"
    );

    const turnId = TurnId.make(`fix-${file}`);

    for (const line of lines) {
      const parsed = decodeFixtureLine(JSON.parse(line));

      if (Option.isNone(parsed)) continue;

      if (parsed.value.from !== "agent" || parsed.value.message.method !== "session/update")
        continue;
      const update = decodeUpdate(parsed.value.message.params?.update);

      if (Option.isSome(update)) translator.update(turnId, update.value);
    }

    translator.endTurn(turnId);
    expect(events.some(HarnessEvent.$is("ItemCompleted")), `${file}:has-items`).toBe(true);
    assertItemLifecycle(events, file);
  }
});

test("acp-duplicate-tool-completion-emits-twice (ENG-1472)", () => {
  const events: Array<HarnessEvent> = [];

  const translator = newTranslator(
    "/repo",
    { emit: (e) => events.push(e), onModeChanged: () => {}, onConfigOptions: () => {} },
    () => "2026-01-01T00:00:00.000Z"
  );

  const turnId = TurnId.make("turn-1");
  translator.update(turnId, {
    sessionUpdate: "tool_call",
    toolCallId: "tc_0",
    kind: "read",
    title: "read",
    status: "pending",
  });
  translator.update(turnId, {
    sessionUpdate: "tool_call_update",
    toolCallId: "tc_0",
    status: "completed",
  });
  translator.update(turnId, {
    sessionUpdate: "tool_call_update",
    toolCallId: "tc_0",
    status: "completed",
  });
  translator.endTurn(turnId);

  assertItemLifecycle(events, "acp-dup-complete");
});

test("acp-open-tool-uncompleted-on-turn-end (ENG-1472)", () => {
  const events: Array<HarnessEvent> = [];

  const translator = newTranslator(
    "/repo",
    { emit: (e) => events.push(e), onModeChanged: () => {}, onConfigOptions: () => {} },
    () => "2026-01-01T00:00:00.000Z"
  );

  const turnId = TurnId.make("turn-1");
  translator.update(turnId, {
    sessionUpdate: "tool_call",
    toolCallId: "tc_0",
    kind: "execute",
    title: "sleep",
    status: "in_progress",
  });
  translator.endTurn(turnId);

  assertItemLifecycle(events, "acp-open-tool");
});

test("acp-running-update-after-completed-emits-updated (ENG-1472)", () => {
  const events: Array<HarnessEvent> = [];

  const translator = newTranslator(
    "/repo",
    { emit: (e) => events.push(e), onModeChanged: () => {}, onConfigOptions: () => {} },
    () => "2026-01-01T00:00:00.000Z"
  );

  const turnId = TurnId.make("turn-1");
  translator.update(turnId, {
    sessionUpdate: "tool_call",
    toolCallId: "tc_0",
    kind: "read",
    title: "read",
    status: "completed",
  });
  translator.update(turnId, {
    sessionUpdate: "tool_call_update",
    toolCallId: "tc_0",
    status: "in_progress",
  });
  translator.endTurn(turnId);

  assertItemLifecycle(events, "acp-running-after-completed");
});

test("acp-replayed-tool-splits-open-text (ENG-1472)", () => {
  const chunk = (text: string): AcpOp => ({
    kind: "chunk",
    type: "agent_message_chunk",
    messageId: "m1",
    text,
  });

  const ops: ReadonlyArray<AcpOp> = [
    {
      kind: "tool",
      toolKind: "read",
      updates: 0,
      finalStatus: "completed",
      permissionCallAt: "none",
    },
    chunk("hi"),
    { kind: "replay" },
    chunk(" there"),
  ];

  expect(runOps(ops), "replay-changes-nothing").toEqual(runOps(ops, false));
});
