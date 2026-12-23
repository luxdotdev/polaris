import { expect, test } from "bun:test";
import { EVAL_MARKER } from "../harness/browser/allowlist.ts";
import { ReplEvaluate } from "./replEvaluate.ts";

const evaluate = (
  id: number,
  params: { readonly replMode?: boolean; readonly objectGroup?: string } = {}
) => ({
  id,
  method: "Runtime.evaluate",
  sessionId: "tab",
  params: {
    expression: `${EVAL_MARKER}Promise.resolve(42)`,
    awaitPromise: true,
    returnByValue: true,
    ...params,
  },
});

test("a script ending in a promise is finished with the agent's awaitPromise and returnByValue", () => {
  const repl = new ReplEvaluate();

  expect(repl.outgoing(evaluate(5)).params).toEqual({
    expression: "Promise.resolve(42)",
    replMode: true,
    awaitPromise: true,
    returnByValue: false,
    objectGroup: "polaris-repl-5",
  });

  const handle = repl.incoming({
    id: 5,
    sessionId: "tab",
    result: { result: { type: "object", subtype: "promise", objectId: "p1" } },
  });

  expect(handle.toAgent).toBeNull();
  expect(handle.toDesktop).toEqual([
    {
      id: -1,
      sessionId: "tab",
      method: "Runtime.callFunctionOn",
      params: {
        objectId: "p1",
        functionDeclaration: "function () { return this; }",
        objectGroup: "",
        awaitPromise: true,
        returnByValue: true,
      },
    },
  ]);

  const value = { result: { type: "number", value: 42 } };
  const done = repl.incoming({ id: -1, sessionId: "tab", result: value });
  expect(done.toAgent).toEqual({ id: 5, sessionId: "tab", result: value });
  expect(done.toDesktop).toEqual([
    {
      id: -2,
      sessionId: "tab",
      method: "Runtime.releaseObjectGroup",
      params: { objectGroup: "polaris-repl-5" },
    },
  ]);
  expect(repl.incoming({ id: -2, sessionId: "tab", result: {} })).toEqual({
    toAgent: null,
    toDesktop: [],
  });
});

test("a handle the agent keeps outlives the relay's group: in the agent's group, or in none", () => {
  const repl = new ReplEvaluate();
  repl.outgoing(evaluate(1, { objectGroup: "mine" }));
  const followUp = repl.incoming({ id: 1, result: { result: { objectId: "o" } } }).toDesktop[0];
  expect(followUp?.params).toMatchObject({ objectGroup: "mine" });
});

test("a thrown script reaches the agent as is and its handles are released", () => {
  const repl = new ReplEvaluate();
  repl.outgoing(evaluate(1));

  const thrown = {
    id: 1,
    result: {
      result: { type: "object", subtype: "error", objectId: "e1" },
      exceptionDetails: { text: "Uncaught", exception: { objectId: "e1" } },
    },
  };

  const routed = repl.incoming(thrown);
  expect(routed.toAgent).toEqual(thrown);
  expect(routed.toDesktop.map((m) => m.method)).toEqual(["Runtime.releaseObjectGroup"]);
});

test("a primitive answer needs no follow-up; other commands and agent-set replMode pass untouched", () => {
  const repl = new ReplEvaluate();
  repl.outgoing(evaluate(1));
  const primitive = { id: 1, result: { result: { type: "number", value: 2 } } };
  expect(repl.incoming(primitive)).toEqual({ toAgent: primitive, toDesktop: [] });

  const own = evaluate(2, { replMode: false });
  expect(repl.outgoing(own)).toBe(own);
  const navigate = { id: 3, method: "Page.navigate", params: { url: "http://localhost/" } };
  expect(repl.outgoing(navigate)).toBe(navigate);
  const reply = { id: 2, result: { result: { objectId: "o" } } };
  expect(repl.incoming(reply)).toEqual({ toAgent: reply, toDesktop: [] });
});

test("an evaluate the eval tool didn't send is left as it is, and so is its answer", () => {
  const repl = new ReplEvaluate();
  const internal = evaluate(4, {});
  const unmarked = { ...internal, params: { ...internal.params, expression: "document.title" } };
  expect(repl.outgoing(unmarked)).toBe(unmarked);

  const reply = { id: 4, sessionId: "tab", result: { result: { objectId: "o" } } };
  expect(repl.incoming(reply)).toEqual({ toAgent: reply, toDesktop: [] });
});
