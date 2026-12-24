import { describe, expect, test } from "bun:test";
import { Schema } from "effect";
import { plainAlwaysAllowed } from "./approvalPolicy.ts";
import { ApprovalRequest } from "./domain.ts";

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
