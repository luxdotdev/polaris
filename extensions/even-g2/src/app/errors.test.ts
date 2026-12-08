import { expect, test } from "bun:test";
import { type GrantKind, NotGranted } from "@polaris/sdk";
import { describeError } from "./errors.ts";

test.each([
  ["read", "read"],
  ["comment", "comment"],
  ["approve", "approve"],
  ["turn", "send turns"],
  ["start", "start agent sessions"],
  ["voice", "voice"],
  ["settings", "change settings"],
] satisfies ReadonlyArray<readonly [GrantKind, string]>)(
  "maps NotGranted(%p) to human grant label %p",
  (needed, label) => {
    expect(describeError(new NotGranted({ what: "dispatch:test", needed }), "Mac Studio")).toBe(
      `Not allowed: pair again with the ${label} grant`
    );
  }
);

test("NotGranted with null needed tells the user extensions cannot perform the action", () => {
  expect(describeError(new NotGranted({ what: "files.read", needed: null }), "Mac Studio")).toBe(
    "Extensions can't do that"
  );
});
