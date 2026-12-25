import { expect, test } from "bun:test";
import { RequestInputs, SubscriptionInputs } from "../../shared/contract.ts";
import { bindWindow, limitOf, mayRequest, maySubscribe } from "./limit.ts";
import { sid } from "./screen.testing.ts";

const MINE = { hostKey: "mac", sessionId: sid("s1") };

const inputs = {
  mine: MINE,
  "another session": { hostKey: "mac", sessionId: "s2" },
  "another Host": { hostKey: "pi", sessionId: "s1" },
  nothing: {},
};

test("a popped-out window may ask for its own Browser's controls and no other method of the app", () => {
  const allowed = Object.keys(RequestInputs).filter((method) =>
    mayRequest(MINE, { method, input: MINE })
  );

  expect(allowed.toSorted()).toEqual([
    "browser.activateTab",
    "browser.back",
    "browser.bringBack",
    "browser.cancelPick",
    "browser.closeTab",
    "browser.devtools",
    "browser.forward",
    "browser.hide",
    "browser.navigate",
    "browser.openTab",
    "browser.pick",
    "browser.reload",
    "browser.show",
  ]);
});

test("it hears its own tabs and its own description, and no other feed of the app", () => {
  const allowed = Object.keys(SubscriptionInputs).filter((kind) =>
    maySubscribe(MINE, { kind, input: MINE })
  );

  expect(allowed.toSorted()).toEqual(["browser.tabs", "browser.window"]);
});

test.each(["another session", "another Host", "nothing"] as const)(
  "naming %s is refused",
  (which) => {
    const input = inputs[which];

    expect(mayRequest(MINE, { method: "browser.navigate", input })).toBe(false);
    expect(maySubscribe(MINE, { kind: "browser.tabs", input })).toBe(false);
  }
);

test("the limit follows the sender, and a sender never bound has none", () => {
  const popout = { id: 2 };

  bindWindow(popout, MINE);
  expect(limitOf(popout)).toEqual(MINE);
  expect(limitOf({ id: 2 })).toBeNull();
});
