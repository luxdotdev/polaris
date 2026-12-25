import { expect, test } from "bun:test";
import { type KeyPress, windowKeyOf } from "./windowKeys.ts";

const press = (keys: string): KeyPress => {
  const parts = keys.split("+");

  return {
    type: "keyDown",
    code: parts.at(-1) ?? "",
    meta: parts.includes("Cmd"),
    control: parts.includes("Ctrl"),
    alt: parts.includes("Alt"),
    shift: parts.includes("Shift"),
  };
};

test.each([
  ["Cmd+KeyW", "close"],
  ["Cmd+KeyR", "reload"],
  ["Cmd+Shift+KeyR", "hardReload"],
  ["Cmd+BracketLeft", "back"],
  ["Cmd+BracketRight", "forward"],
  ["Cmd+KeyL", "address"],
  ["Cmd+KeyT", "newTab"],
  // The page's own: Emacs keys, word motion, plain typing.
  ["Ctrl+KeyW", null],
  ["Alt+ArrowLeft", null],
  ["Cmd+Shift+KeyT", null],
  ["KeyW", null],
] as const)("on macOS %s is %p", (keys, wanted) => {
  expect(windowKeyOf(press(keys), true)).toBe(wanted);
});

test.each([
  ["Ctrl+KeyW", "close"],
  ["Ctrl+KeyR", "reload"],
  ["Alt+ArrowLeft", "back"],
  ["Alt+ArrowRight", "forward"],
  // AltGr types characters, and brackets are the page's.
  ["Ctrl+Alt+KeyL", null],
  ["Ctrl+BracketLeft", null],
  ["ArrowLeft", null],
] as const)("on Windows and Linux %s is %p", (keys, wanted) => {
  expect(windowKeyOf(press(keys), false)).toBe(wanted);
});

test("a key acts once, as it goes down", () => {
  expect(windowKeyOf({ ...press("Cmd+KeyW"), type: "keyUp" }, true)).toBeNull();
});
