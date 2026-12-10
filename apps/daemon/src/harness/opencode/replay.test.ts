import { expect, test } from "bun:test";
import { TurnId } from "@polaris/protocol";
import type { HarnessEvent } from "../HarnessDriver.ts";
import { events as eventsFor } from "./testing/events.ts";
import { type Translator, translatorFor } from "./translate.ts";

const SESSION = "ses_replay";

const CHILD = "ses_child";

const ev = eventsFor(SESSION);

const child = eventsFor(CHILD);

const TODOS = { todos: [{ id: "td_0", content: "old step", status: "in_progress" }] };

const session = () => {
  const out: Array<HarnessEvent> = [];
  const translator = translatorFor("/repo", (e) => out.push(e), SESSION);

  return { out, translator };
};

const runTurn = (translator: Translator, id: string, body: () => void = () => {}) => {
  translator.beginLocalTurn({ id: TurnId.make(id) });
  translator.handle(ev.started());
  body();
  translator.handle(ev.succeeded());
};

const handleAll = (translator: Translator, payloads: ReadonlyArray<object>) => {
  for (const p of payloads) translator.handle(p);
};

test("a redelivered completed todowrite after the Turn ends starts no Turn (ENG-1472)", () => {
  const { out, translator } = session();
  runTurn(translator, "turn-1", () => {
    handleAll(translator, ev.toolCalled("call_0", "todowrite", TODOS));
    translator.handle(ev.toolSuccess("call_0", "ok"));
  });
  const atEnd = out.length;

  handleAll(translator, ev.toolCalled("call_0", "todowrite", TODOS));
  translator.handle(ev.toolSuccess("call_0", "ok"));

  expect(out.slice(atEnd), "nothing-after-end").toEqual([]);
});

test("content of a Turn several Turns back replays as nothing (ENG-1472)", () => {
  const { out, translator } = session();
  runTurn(translator, "turn-1", () => {
    translator.handle(ev.text("msg_0", "hi", 0));
    handleAll(translator, ev.toolCalled("call_0", "read", { path: "/repo/a.ts" }));
    translator.handle(ev.toolSuccess("call_0", "ok"));
  });
  runTurn(translator, "turn-2");
  runTurn(translator, "turn-3");
  const atEnd = out.length;

  translator.handle(ev.textDelta("msg_0", "hi", 0));
  translator.handle(ev.text("msg_0", "hi", 0));
  handleAll(translator, ev.toolCalled("call_0", "read", { path: "/repo/a.ts" }));
  translator.handle(ev.toolSuccess("call_0", "ok"));

  expect(out.slice(atEnd), "nothing-after-end").toEqual([]);
});

test("an ended Subagent's reply and Plan replay as nothing Turns later (ENG-1472)", () => {
  const { out, translator } = session();
  runTurn(translator, "turn-1", () => {
    handleAll(translator, ev.toolCalled("call_sub", "subagent", { description: "job" }));
    translator.handle(ev.created(CHILD));
    translator.handle(child.text("msg_c", "from child", 0));
    handleAll(translator, child.toolCalled("call_td", "todowrite", TODOS));
    translator.handle(child.toolSuccess("call_td", "ok"));
    translator.handle(child.succeeded());
    translator.handle(ev.toolSuccess("call_sub", "done"));
  });
  runTurn(translator, "turn-2");
  runTurn(translator, "turn-3");
  const atEnd = out.length;

  translator.handle(child.text("msg_c", "from child", 0));
  handleAll(translator, child.toolCalled("call_td", "todowrite", TODOS));
  translator.handle(child.toolSuccess("call_td", "ok"));
  translator.handle(child.succeeded());

  expect(out.slice(atEnd), "nothing-after-end").toEqual([]);
});
