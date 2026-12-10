import { expect, test } from "bun:test";
import { TurnId } from "@polaris/protocol";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { HarnessEvent } from "../HarnessDriver.ts";
import type { Payload } from "./protocol.ts";
import { events as eventsFor, readFixture } from "./testing/events.ts";
import { type Translator, translatorFor } from "./translate.ts";

const SESSION = "ses_prop";

const ev = eventsFor(SESSION);

type ToolOp = {
  readonly kind: "tool";
  readonly name: "shell" | "read" | "edit" | "write" | "todowrite";
  readonly outcome: "success" | "failed";
  readonly duplicateEnd: boolean;
  readonly withProgress: boolean;
};

type OpSpec =
  | { readonly kind: "text"; readonly deltas: ReadonlyArray<string> }
  | { readonly kind: "reasoning"; readonly deltas: ReadonlyArray<string> }
  | ToolOp
  | { readonly kind: "steer"; readonly text: string };

const opGen = gen.oneOf<OpSpec>([
  gen.record({
    kind: gen.constant("text" as const),
    deltas: gen.array(gen.constantFrom("hi", " ", "done"), { minLength: 1, maxLength: 3 }),
  }),
  gen.record({
    kind: gen.constant("reasoning" as const),
    deltas: gen.array(gen.constantFrom("think", " more"), { minLength: 1, maxLength: 3 }),
  }),
  gen.record({
    kind: gen.constant("tool" as const),
    name: gen.constantFrom("shell", "read", "edit", "write", "todowrite"),
    outcome: gen.constantFrom("success" as const, "failed" as const),
    duplicateEnd: gen.bool(),
    withProgress: gen.bool(),
  }),
  gen.record({
    kind: gen.constant("steer" as const),
    text: gen.constantFrom("also check", "wait"),
  }),
]);

const turnOpsGen = gen.array(opGen, { minLength: 1, maxLength: 7 });

const endingGen = gen.constantFrom("succeeded" as const, "interrupted" as const, "failed" as const);

const toolInputFor = (name: ToolOp["name"], index: number) => {
  switch (name) {
    case "shell":
      return { command: `echo ${index}` };
    case "edit":
    case "write":
      return { path: `/repo/f${index}.ts` };
    case "todowrite":
      return {
        todos: [{ id: `td_${index}`, content: `task ${index}`, status: "in_progress" }],
      };
    default:
      return { path: `/repo/f${index}.ts` };
  }
};

/** Per item: zero or more ItemUpdated/ItemDelta, then exactly one ItemCompleted and nothing after. */
const assertItemLifecycle = (events: ReadonlyArray<HarnessEvent>, label: string) => {
  const completed = new Set<string>();

  for (const event of events) {
    if (HarnessEvent.$is("ItemUpdated")(event)) {
      const key = `${event.subagentId ?? ""}:${event.item.id}`;
      expect(completed.has(key), `${label}:updated-after-completed:${key}`).toBe(false);
    } else if (HarnessEvent.$is("ItemDelta")(event)) {
      const key = `${event.subagentId ?? ""}:${event.itemId}`;
      expect(completed.has(key), `${label}:delta-after-completed:${key}`).toBe(false);
    } else if (HarnessEvent.$is("ItemCompleted")(event)) {
      const key = `${event.subagentId ?? ""}:${event.item.id}`;
      expect(completed.has(key), `${label}:duplicate-completed:${key}`).toBe(false);
      completed.add(key);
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

const applyToolOp = (translator: Translator, i: number, op: ToolOp) => {
  const callId = `call_${i}`;

  for (const p of ev.toolCalled(callId, op.name, toolInputFor(op.name, i))) translator.handle(p);

  if (op.withProgress) translator.handle(ev.toolProgress(callId, { exit: 0 }));

  if (op.outcome === "success") {
    translator.handle(ev.toolSuccess(callId, "ok"));

    if (op.duplicateEnd) translator.handle(ev.toolSuccess(callId, "ok"));
  } else {
    translator.handle(ev.toolFailed(callId, "tool.execution", "boom"));

    if (op.duplicateEnd) translator.handle(ev.toolFailed(callId, "tool.execution", "boom"));
  }
};

const applyOp = (translator: Translator, i: number, op: OpSpec) => {
  const msgId = `msg_${i}`;

  if (op.kind === "text") {
    for (const d of op.deltas) translator.handle(ev.textDelta(msgId, d, 0));
    translator.handle(ev.text(msgId, op.deltas.join(""), 0));
  } else if (op.kind === "reasoning") {
    translator.handle(ev.reasoningStarted(msgId, 0));
    translator.handle(ev.reasoning(msgId, op.deltas.join(""), 0));
  } else if (op.kind === "tool") {
    applyToolOp(translator, i, op);
  } else {
    translator.handle(ev.enqueued(`inb_${i}`, op.text));
  }
};

const runSequence = (
  ops: ReadonlyArray<OpSpec>,
  ending: "succeeded" | "interrupted" | "failed"
): Array<HarnessEvent> => {
  const out: Array<HarnessEvent> = [];
  const translator = translatorFor("/repo", (e) => out.push(e), SESSION);
  translator.beginLocalTurn({ id: TurnId.make("turn-1") });
  translator.handle(ev.started());

  for (const [i, op] of ops.entries()) applyOp(translator, i, op);

  if (ending === "succeeded") translator.handle(ev.succeeded());
  else if (ending === "interrupted") translator.handle(ev.interrupted());
  else translator.handle(ev.failed("provider.error", "boom"));

  return out;
};

propTest(
  "opencode translator preserves item lifecycle across generated SSE sequences and duplicate tool endings",
  property(turnOpsGen, endingGen, (ops, ending) => {
    const out = runSequence(ops, ending);
    assertItemLifecycle(out, "opencode");
  })
);

propTest(
  "opencode translator item ids are stable under duplicate tool endings",
  property(turnOpsGen, endingGen, (ops, ending) => {
    const stripped: Array<OpSpec> = ops.map((op): OpSpec =>
      op.kind === "tool" ? { ...op, duplicateEnd: false } : op
    );

    const withoutDup = runSequence(stripped, ending);
    const withDup = runSequence(ops, ending);

    const completedIds = (events: ReadonlyArray<HarnessEvent>) =>
      events.flatMap((e) => (HarnessEvent.$is("ItemCompleted")(e) ? [e.item.id] : []));

    expect(completedIds(withDup), "stable-completed-ids").toEqual(completedIds(withoutDup));
  })
);

test("recorded OpenCode fixtures obey item lifecycle", () => {
  const fixtures: ReadonlyArray<readonly [string, string]> = [
    ["approval-turn.jsonl", "ses_dcc899445ffeKqh8PBVeriGYgW"],
    ["compact.jsonl", "ses_dcc899445ffeKqh8PBVeriGYgW"],
    ["error.jsonl", "ses_dcc899445ffeKqh8PBVeriGYgW"],
    ["interrupt.jsonl", "ses_dcc893886ffeSrdd65jG9pD5oP"],
    ["question.jsonl", "ses_dcc899445ffeKqh8PBVeriGYgW"],
    ["subagent.jsonl", "ses_dcc899445ffeKqh8PBVeriGYgW"],
  ];

  let items = 0;

  for (const [file, fallbackSession] of fixtures) {
    const payloads = readFixture(file);

    const firstSession =
      payloads
        .map((p: Payload) => JSON.stringify(p).match(/"sessionID":"([^"]+)"/)?.[1])
        .find((id): id is string => id !== undefined) ?? fallbackSession;

    const out: Array<HarnessEvent> = [];
    const translator = translatorFor("/repo", (e) => out.push(e), firstSession);
    translator.beginLocalTurn({ id: TurnId.make(`fix-${file}`) });

    for (const p of payloads) translator.handle(p);
    expect(out.length, `${file}:translated`).toBeGreaterThan(0);
    assertItemLifecycle(out, file);
    items += out.filter(HarnessEvent.$is("ItemCompleted")).length;
  }

  expect(items, "fixtures-have-items").toBeGreaterThan(0);
});

test("opencode-duplicate-content-ended-emits-twice (ENG-1472)", () => {
  const out: Array<HarnessEvent> = [];
  const translator = translatorFor("/repo", (e) => out.push(e), SESSION);
  translator.beginLocalTurn({ id: TurnId.make("turn-1") });
  translator.handle(ev.started());
  translator.handle(ev.text("msg_0", "hi", 0));
  translator.handle(ev.text("msg_0", "hi", 0));
  translator.handle(ev.succeeded());

  assertItemLifecycle(out, "opencode-dup-text");
});

test("opencode-open-tool-uncompleted-on-turn-end (ENG-1472)", () => {
  const out: Array<HarnessEvent> = [];
  const translator = translatorFor("/repo", (e) => out.push(e), SESSION);
  translator.beginLocalTurn({ id: TurnId.make("turn-1") });
  translator.handle(ev.started());

  for (const p of ev.toolCalled("call_0", "shell", { command: "sleep 10" })) translator.handle(p);
  translator.handle(ev.interrupted());

  assertItemLifecycle(out, "opencode-open-tool");
});

test("opencode-replayed-tool-after-end-reopens-item (ENG-1472)", () => {
  const out: Array<HarnessEvent> = [];
  const translator = translatorFor("/repo", (e) => out.push(e), SESSION);
  translator.beginLocalTurn({ id: TurnId.make("turn-1") });
  translator.handle(ev.started());

  for (const p of ev.toolCalled("call_0", "read", { path: "/repo/a.ts" })) translator.handle(p);
  translator.handle(ev.toolSuccess("call_0", "ok"));

  for (const p of ev.toolCalled("call_0", "read", { path: "/repo/a.ts" })) translator.handle(p);
  translator.handle(ev.succeeded());

  assertItemLifecycle(out, "opencode-replay-tool");
});
