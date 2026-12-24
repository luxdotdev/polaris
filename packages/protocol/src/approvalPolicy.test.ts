import { describe, expect, test } from "bun:test";
import { Predicate, Schema } from "effect";
import { allowOnce, approveLabel, plainAlwaysAllowed } from "./approvalPolicy.ts";
import { type ApprovalDecision, ApprovalRequest } from "./domain.ts";

const TARGET = {
  sourceId: "app",
  sourceName: "app",
  engine: "postgres",
  host: "db.example.com",
  port: 5432,
  database: "app",
  user: "reader",
} as const;

const of = (kind: string, extra: Partial<typeof ApprovalRequest.Encoded> = {}) =>
  Schema.decodeUnknownSync(ApprovalRequest)({
    id: "r1",
    sessionId: "s1",
    turnId: "t1",
    kind,
    title: "Ask",
    detail: null,
    options: [],
    openedAt: "2026-11-20T00:00:00.000Z",
    ...extra,
  });

const grant = (rememberable: boolean): Partial<typeof ApprovalRequest.Encoded> => ({
  grant: { kind: "schedule", action: "schedules.cancel", targetSessionId: null, rememberable },
});

describe("a plain always is offered only where the Daemon takes it (ENG-1793)", () => {
  test.each([
    ["a command", of("command"), true],
    ["a file change", of("file-change"), true],
    ["an app", of("app"), true],
    ["headed input", of("headed-input"), false],
    ["a computer use request", of("computer-use"), false],
    ["a question", of("question"), false],
    ["a secret", of("secret"), false],
    ["a Grant asked each time", of("grant", grant(false)), false],
    ["a Grant that can be remembered", of("grant", grant(true)), true],
    ["a Data Source, whose card picks the scope", of("tool", { dataSource: TARGET }), false],
    [
      "an origin, whose card picks the scope",
      of("tool", {
        origin: {
          origin: "https://api.example.com",
          method: "POST",
          path: "/v1/items",
          write: true,
        },
      }),
      false,
    ],
  ] as const)("%s", (_case, request, expected) => {
    expect(plainAlwaysAllowed(request)).toBe(expected);
  });
});

const send = (method: "GET" | "POST") =>
  of("tool", {
    origin: {
      origin: "https://api.example.com",
      method,
      path: "/v1/items",
      write: method === "POST",
    },
  });

/** The scope a Daemon at 86c8a92f9 records for a decision: an absent one is reads only. */
const olderScope = (decision: ApprovalDecision) =>
  Predicate.isTagged(decision, "Allow") ? (decision.originScope ?? "reads") : null;

describe("allowing once (ENG-1628)", () => {
  test("an older Daemon lets an approved write go, and a read gets no more than reads", () => {
    expect(olderScope(allowOnce(send("POST")))).toBe("reads-and-writes");
    expect(olderScope(allowOnce(send("GET")))).toBe("reads");
  });

  test.each([
    ["a write to an origin", send("POST")],
    ["a read from an origin", send("GET")],
    ["a Data Source", of("tool", { dataSource: TARGET })],
    ["a command", of("command")],
  ])("%s is never remembered, and only an origin gets a scope", (_case, request) => {
    const decision = allowOnce(request);

    expect(Predicate.isTagged(decision, "Allow") && !decision.remember).toBe(true);
    // The Daemon refuses an origin scope on any other request.
    expect("originScope" in decision).toBe(request.origin !== undefined);
  });

  test("the button says so where the request's own card would remember more", () => {
    const labels = [send("POST"), of("tool", { dataSource: TARGET }), of("command")];

    expect(labels.map(approveLabel)).toEqual(["Allow once", "Allow once", "Approve"]);
  });
});
