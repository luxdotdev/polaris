import { expect, test } from "bun:test";
import { callWithLastError } from "./lastError.ts";

/** A call that gives `results` in turn, leaving `errors` in turn for `GetLastError`. */
const win32 = (results: Array<number>, errors: Array<number>) =>
  callWithLastError(
    () => results.shift() ?? -1,
    (result) => result === 0,
    () => errors.shift() ?? -1
  );

test("a failure whose error was cleared runs again until the error is read", () => {
  expect(win32([0, 0, 0], [0, 0, 183])).toEqual({ result: 0, error: 183 });
});

test("a failure whose error was cleared can succeed when it runs again", () => {
  expect(win32([0, 7], [0])).toEqual({ result: 7, error: 0 });
});

test("a call that never says why it failed is given up on", () => {
  const cleared = callWithLastError(
    () => 0,
    (result) => result === 0,
    () => 0
  );

  expect(cleared).toEqual({ result: 0, error: 0 });
});
