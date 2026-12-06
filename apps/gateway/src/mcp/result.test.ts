import { expect, test } from "bun:test";
import { REMOTE_TOOL_TEXT_MAX } from "@polaris/protocol";
import { timeoutFix } from "./hostCalls.ts";
import { failed, finding, success } from "./result.ts";

const textOf = (result: ReturnType<typeof success>) => result.content[0]!.text;

test("text over the cap ends in a line that says how much was cut and how to read less", () => {
  const text = textOf(
    success("x".repeat(REMOTE_TOOL_TEXT_MAX + 500), {
      host: "studio",
      session: null,
      pending: false,
    })
  );

  expect(text.length).toBeLessThanOrEqual(REMOTE_TOOL_TEXT_MAX);
  const cut = REMOTE_TOOL_TEXT_MAX + 500 - text.indexOf("\n…");

  expect(text).toEndWith(
    `\n… ${cut} more characters cut to fit ${REMOTE_TOOL_TEXT_MAX}. Call session for one session, or session with file for one file.`
  );
});

test.each([
  ["agent", "Next: apply the fix, then call again."],
  ["user", "Next: tell the user; call again after they have."],
] as const)("an error the %s must fix ends in its Next line", (by, next) => {
  const result = failed({ finding: finding("E-X", "Something", "Do it."), by });

  expect(textOf(result)).toBe(`E-X: Something\nFix: Do it.\n${next}`);
});

test.each([
  [
    "delegate",
    { workspace: "polaris", prompt: "Go" },
    "Call hosts: a session it started is listed under Your sessions. If none is, retry with the same requestId.",
  ],
  [
    "delegate",
    { session: "a1b2c3d4", prompt: "Go" },
    'Call session {session: "a1b2c3d4"} to see whether the new turn arrived; if not, retry with the same requestId.',
  ],
  ["session", { session: "a1b2c3d4", wait: 45 }, "Call again."],
])("a %s that timed out says how to check before a retry", (tool, input, fix) => {
  expect(timeoutFix(tool, input)).toBe(fix);
});
