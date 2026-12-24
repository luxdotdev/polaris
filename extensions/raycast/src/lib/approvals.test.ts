import { describe, expect, test } from "bun:test";
import { ApprovalRequest } from "@polaris/protocol";
import { Schema } from "effect";
import { approvalAnswers, approvalMarkdown } from "./approvals.ts";
import { approval } from "./fixtures.testing.ts";

const request = (changes: Partial<typeof ApprovalRequest.Encoded>) =>
  Schema.decodeUnknownSync(ApprovalRequest)({
    ...Schema.encodeSync(ApprovalRequest)(approval("s1", "r1", "2026-10-02T00:00:00.000Z")),
    title: "Run the tests",
    detail: "Checks the build",
    commandText: "bun test",
    textExact: true,
    ...changes,
  });

test("a command shows exactly what runs, before the agent's words for it", () => {
  expect(approvalMarkdown(request({}))).toBe("```text\nbun test\n```\n\nRun the tests");
});

test("a short, whole command can be approved once its details show it", () => {
  expect(approvalAnswers(request({}), true)).toEqual(["approve", "deny", "always"]);
  expect(approvalAnswers(request({}), false)).toEqual(["show", "deny"]);
});

describe("a request that isn't shown whole says so, and offers only Deny (V-564)", () => {
  test.each([
    {
      case: "a hidden secret",
      changes: { commandText: "curl -H [redacted]", textExact: false },
      note: "Part of this command is hidden because it holds a secret",
    },
    {
      case: "a command the agent didn't state",
      changes: { commandText: undefined },
      note: "The agent didn't say exactly what it runs",
    },
    {
      case: "a long command",
      changes: { commandText: `echo ${"x".repeat(400)}; rm -rf /srv` },
      note: "This request is too long to approve here",
    },
    {
      case: "characters nobody can see",
      changes: { commandText: "rm -rf ./a\u202Eb" },
      note: "This request holds characters you can't see",
    },
    {
      case: "a newline posing as a wrapped line",
      changes: { commandText: "echo ok ↩\nrm -rf /srv" },
      note: "This request holds the mark for a wrapped line",
    },
    {
      case: "a tool whose text leaves some of it out",
      changes: { kind: "tool", commandText: undefined, textExact: undefined },
      note: "Some of this request isn't shown",
    },
  ] as const)("$case", ({ changes, note }) => {
    const asked = request(changes);

    expect(approvalMarkdown(asked)).toContain(`⚠ ${note}\\. Open it in Polaris to approve\\.`);
    expect(approvalAnswers(asked, true)).toEqual(["deny"]);
    expect(approvalAnswers(asked, false)).toEqual(["show", "deny"]);
  });
});

test("a question is answered, never approved", () => {
  const question = request({ kind: "question", commandText: undefined, options: ["Yes", "No"] });

  expect(approvalAnswers(question, true)).toEqual(["answer"]);
  expect(approvalMarkdown(question)).toEndWith("- Yes\n- No");
});

describe("Always Approve isn't offered where the request can't be remembered from here", () => {
  test.each([
    {
      case: "an attach (P9-10)",
      changes: { profileAttach: { pid: 42, command: "node app", runtime: "node", seconds: 5 } },
    },
    {
      case: "a Data Source's approval, which its own card remembers (ENG-1793)",
      changes: {
        dataSource: {
          sourceId: "app",
          sourceName: "app",
          engine: "postgres",
          host: "db.example.com",
          port: 5432,
          database: "app",
          user: "reader",
        },
      },
    },
  ] as const)("$case", ({ changes }) => {
    expect(approvalAnswers(request(changes), true)).toEqual(["approve", "deny"]);
  });
});
