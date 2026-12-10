import { expect, test } from "bun:test";
import { TurnId, TurnItem } from "@polaris/protocol";
import { HarnessEvent } from "../HarnessDriver.ts";
import type * as P from "./protocol.ts";
import { newTranslator, type Translator } from "./translate.ts";

const run = (script: (translator: Translator) => void) => {
  const events: Array<HarnessEvent> = [];

  const translator = newTranslator(
    "/repo",
    { emit: (e) => events.push(e), onModeChanged: () => {}, onConfigOptions: () => {} },
    () => "2026-01-01T00:00:00.000Z"
  );

  script(translator);

  return events;
};

const steps = (
  id: string,
  title: string,
  status: "in_progress" | "completed"
): P.SessionUpdate => ({
  sessionUpdate: status === "in_progress" ? "tool_call" : "tool_call_update",
  toolCallId: id,
  name: "update_steps",
  kind: "other",
  status,
  rawInput: { steps: [{ title, status: "in_progress" }] },
});

const subagent = (status: "in_progress" | "completed"): P.SessionUpdate => ({
  sessionUpdate: status === "in_progress" ? "tool_call" : "tool_call_update",
  toolCallId: "sub-1",
  kind: "think",
  title: "Subagent: review the diff",
  status,
});

const text = (t: string): P.SessionUpdate => ({
  sessionUpdate: "agent_message_chunk",
  messageId: "m1",
  content: { type: "text", text: t },
});

const plans = (events: ReadonlyArray<HarnessEvent>) =>
  events.flatMap((e) =>
    (HarnessEvent.$is("ItemUpdated")(e) || HarnessEvent.$is("ItemCompleted")(e)) &&
    TurnItem.guards.Plan(e.item)
      ? [e.item.steps.map((s) => s.text)]
      : []
  );

test("a replayed ended update_steps keeps the newer Plan and the open text whole (ENG-1472)", () => {
  const turn = TurnId.make("t-1");

  const events = (replay: boolean) =>
    run((translator) => {
      translator.update(turn, steps("steps-0", "old", "in_progress"));
      translator.update(turn, steps("steps-0", "old", "completed"));
      translator.update(turn, steps("steps-1", "new", "in_progress"));
      translator.update(turn, steps("steps-1", "new", "completed"));
      translator.update(turn, text("one "));

      if (replay) translator.update(turn, steps("steps-0", "old", "completed"));
      translator.update(turn, text("message"));
      translator.endTurn(turn);
    });

  expect(events(true), "replay-changes-nothing").toEqual(events(false));
  expect(plans(events(true)).at(-1), "newer-plan-stands").toEqual(["new"]);
});

test("an ended Turn's Subagent and update_steps replayed in a later Turn change nothing (ENG-1472)", () => {
  const first = TurnId.make("t-1");
  const second = TurnId.make("t-2");

  const events = (replay: boolean) =>
    run((translator) => {
      translator.update(first, subagent("in_progress"));
      translator.update(first, subagent("completed"));
      translator.update(first, steps("steps-0", "old", "in_progress"));
      translator.update(first, steps("steps-0", "old", "completed"));
      translator.endTurn(first);
      translator.update(second, steps("steps-1", "new", "in_progress"));
      translator.update(second, text("one "));

      if (replay) {
        translator.update(second, subagent("completed"));
        translator.update(second, steps("steps-0", "old", "completed"));
      }

      translator.update(second, text("message"));
      translator.endTurn(second);
    });

  expect(events(true), "replay-changes-nothing").toEqual(events(false));
});
