import { describe, expect, test } from "bun:test";
import {
  ApprovalDecision,
  ApprovalRequest,
  OriginApproval,
  RequestId,
  SessionId,
} from "@polaris/protocol";
import { Schema } from "effect";
import { alwaysAllowable, approvalCommand, approvalDisplay } from "./approvals.ts";
import { helloCapabilities } from "./connection.ts";

describe("alwaysAllowable", () => {
  test.each([
    ["command", true],
    ["file-change", true],
    ["tool", true],
    ["question", false],
    ["secret", false],
    ["app", false],
    ["headed-input", false],
    ["computer-use", false],
    ["grant", false],
  ] as const)("%s → %p", (kind, expected) => {
    expect(alwaysAllowable({ kind })).toBe(expected);
  });

  test("a Grant is the user's alone, even one they may remember (ENG-1793)", () => {
    const grant = {
      kind: "start",
      action: "dispatch:StartSession",
      targetSessionId: null,
      rememberable: true,
    } as const;

    expect(alwaysAllowable({ kind: "grant", grant })).toBe(false);
  });
});

describe("helloCapabilities", () => {
  test("announces computer-use only for an Extension that opted in", () => {
    expect(helloCapabilities(false)).not.toContain("computer-use");
    expect(helloCapabilities(true)).toContain("computer-use");
  });
});

describe("answering an Origin Approval (ENG-1628)", () => {
  const approval = (method: "GET" | "POST") => ({
    id: RequestId.make("r1"),
    origin: Schema.decodeUnknownSync(OriginApproval)({
      origin: "https://api.example.com",
      method,
      path: "/v1/items",
      write: method === "POST",
    }),
  });

  const { Allow } = ApprovalDecision.cases;

  test.each([
    ["a write", approval("POST"), Allow.make({ remember: false, originScope: "reads-and-writes" })],
    ["a read", approval("GET"), Allow.make({ remember: false, originScope: "reads" })],
    ["only an id", "r1", Allow.make({ remember: false })],
  ] as const)("allowing %s names no more than the approval asked", (_case, given, decision) => {
    expect(approvalCommand(SessionId.make("s1"), given, { kind: "allow" })).toMatchObject({
      sessionId: "s1",
      requestId: "r1",
      decision,
    });
  });
});

describe("approvalDisplay (V-564)", () => {
  const request = (changes: Partial<typeof ApprovalRequest.Encoded>) =>
    Schema.decodeUnknownSync(ApprovalRequest)({
      id: "r1",
      sessionId: "s1",
      turnId: "t1",
      kind: "command",
      title: "Run the tests",
      detail: "Checks the build",
      commandText: "bun test",
      textExact: true,
      options: [],
      openedAt: "2026-10-02T00:00:00.000Z",
      ...changes,
    });

  test.each([
    ["a command", {}, "bun test", "Run the tests"],
    ["a title that is the command", { title: "bun test" }, "bun test", null],
    [
      "a tool that says it shows all",
      { kind: "tool", commandText: undefined },
      "Checks the build",
      "Run the tests",
    ],
  ] as const)("%s shows whole, and may be approved", (_case, changes, text, title) => {
    expect(approvalDisplay(request(changes))).toEqual({ text, title, note: null });
  });

  test.each([
    ["a hidden secret", { textExact: false }, "Part of this command is hidden"],
    ["an unstated command", { commandText: undefined }, "The agent didn't say exactly"],
    ["an older Daemon", { textExact: undefined }, "Some of this request isn't shown."],
    ["a file change", { kind: "file-change", commandText: undefined }, "Some of this request"],
    ["seven lines", { commandText: "a\nb\nc\nd\ne\nf\ng" }, "This request is too long"],
    ["a long line", { commandText: "x".repeat(301) }, "This request is too long"],
    ["a reordering character", { commandText: "rm a\u202Eb" }, "This request holds characters"],
    ["one in the title", { title: "Run\u200B tests" }, "This request holds characters"],
  ] as const)("%s says why it can't be approved", (_case, changes, note) => {
    expect(approvalDisplay(request(changes)).note).toStartWith(note);
  });
});
