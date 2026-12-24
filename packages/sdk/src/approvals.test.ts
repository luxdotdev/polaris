import { describe, expect, test } from "bun:test";
import { ApprovalDecision, OriginApproval, RequestId, SessionId } from "@polaris/protocol";
import { Schema } from "effect";
import { alwaysAllowable, approvalCommand } from "./approvals.ts";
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
