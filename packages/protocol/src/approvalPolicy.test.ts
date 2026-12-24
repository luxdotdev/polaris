import { describe, expect, test } from "bun:test";
import { Predicate, Schema } from "effect";
import {
  allowOnce,
  approveLabel,
  askedText,
  commandDetail,
  hiddenNote,
  plainAlwaysAllowed,
} from "./approvalPolicy.ts";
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

describe("what an approval shows and what it leaves out (V-542, V-547, V-556)", () => {
  type Write = NonNullable<(typeof ApprovalRequest.Encoded)["dataWrite"]>;

  const write = (extra: Pick<Write, "statement">) =>
    of("tool", {
      textExact: true,
      dataWrite: {
        target: TARGET,
        fingerprint: "f",
        queryId: "q",
        sql: "DELETE FROM t",
        reason: "Clean up",
        affected: 1,
        columns: [],
        before: [],
        after: [],
        note: "",
        ...extra,
      },
    });

  const statement = { text: "DELETE FROM t", hidden: [], hiddenParams: [] };

  test("a command's exact text comes before the agent's reason, then its title", () => {
    const reason = { title: "Push", detail: "Publish the branch" };

    expect(askedText(of("command", { ...reason, commandText: "git push" }))).toBe("git push");
    expect(askedText(of("command", reason))).toBe("Publish the branch");
    expect(askedText(of("command", { title: "Push" }))).toBe("Push");
  });

  const noted = "Runs with the sandbox off.\n\nRuns in the background.";

  test("a command's notes are its detail's first lines, never the agent's own reason (V-561)", () => {
    expect(commandDetail(of("command", { detail: noted }))).toEqual({
      notes: ["Runs with the sandbox off."],
      rest: "Runs in the background.",
    });
    expect(commandDetail(of("command", { detail: noted, textExact: true }))).toEqual({
      notes: [],
      rest: noted,
    });
    expect(commandDetail(of("command", { detail: "Runs in CI.\nPublish it" })).notes).toEqual([]);
    expect(askedText(of("command", { title: "Push", detail: "Runs in /tmp." }))).toBe("Push");
  });

  test.each([
    ["a whole command", of("command", { commandText: "ls", textExact: true }), null],
    [
      "a redacted command with the sandbox off",
      of("command", { commandText: "echo [secret]", detail: noted, textExact: false }),
      "Runs with the sandbox off. Part of this command is hidden because it holds a secret.",
    ],
    ["a command from an older Daemon", of("command", { detail: "ls" }), null],
    ["a whole tool", of("tool", { textExact: true }), null],
    ["a whole write", write({ statement }), null],
    [
      "a redacted command",
      of("command", { commandText: "echo [secret]", textExact: false }),
      "Part of this command is hidden because it holds a secret.",
    ],
    [
      "a command its Harness didn't give",
      of("command", { textExact: true }),
      "The agent didn't say exactly what it runs.",
    ],
    ["a whole grant", of("grant", { textExact: true }), null],
    ["a Data Source Approval", of("tool", { dataSource: TARGET }), null],
    ["a tool with input left out", of("tool"), "Some of this request isn't shown."],
    ["a grant with a setting left out", of("grant"), "Some of this request isn't shown."],
    [
      "a redacted tool",
      of("tool", { textExact: false }),
      "Part of this request is hidden because it holds a secret.",
    ],
    // V-547: a cut attach command says neither, so only its own card offers Approve.
    [
      "a profile attach that leaves arguments out",
      of("tool", {
        profileAttach: { pid: 42, command: "node app …", runtime: "node", seconds: 5 },
      }),
      "Some of this request isn't shown.",
    ],
    [
      "a write with a hidden literal",
      write({ statement: { ...statement, hidden: [{ start: 0, end: 1 }] } }),
      "Part of this statement is hidden because it may hold a credential.",
    ],
    [
      "a write with a hidden param",
      write({ statement: { ...statement, hiddenParams: [0] } }),
      "Part of this statement is hidden because it may hold a credential.",
    ],
    [
      "a write from an older Daemon",
      write({}),
      "Part of this statement may be hidden. Update Polaris on its host.",
    ],
  ])("%s", (_case, request, note) => {
    expect(hiddenNote(request)).toBe(note);
  });
});
