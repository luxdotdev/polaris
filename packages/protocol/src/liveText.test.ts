import { expect, test } from "bun:test";
import { applyLiveDelta } from "./liveText.ts";

test("a piece at its offset replaces from there on; resent from 0 it replaces the whole text", () => {
  const held = applyLiveDelta("Hello ", 6, "wor");

  expect(held).toBe("Hello wor");
  expect(applyLiveDelta(held, 0, "Hello wor")).toBe("Hello wor");
});

test("a piece with no offset, or past the end after a lost one, is appended", () => {
  expect(applyLiveDelta("Hello", null, " there")).toBe("Hello there");
  expect(applyLiveDelta("Hello", 9, "!")).toBe("Hello!");
});
