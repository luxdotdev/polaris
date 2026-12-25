import { describe, expect, test } from "bun:test";
import { ApprovalRequest } from "@polaris/protocol";
import { Schema } from "effect";
import { type AppState, initialState, onHosts, onInput } from "./app.ts";
import { approval, entry, host, session } from "./fixtures.testing.ts";
import { layout } from "./layout.ts";

/** What the glasses show for a request, and what a tap then offers. */
const ask = (request: ApprovalRequest, title = "Fix the build", notice: string | null = null) => {
  const waiting = entry(session("s", "needs-you", { title }), [request]);
  const key = { hostId: "h1", sessionId: "s" };

  const state: AppState = {
    ...onHosts(initialState(true), [host("h1", [waiting])]),
    screen: { kind: "session", key },
    notice,
  };

  const [{ screen }] = onInput(state, { kind: "click", index: 0 });

  return {
    text: layout(state).texts[0]?.content ?? "",
    offers: screen.kind === "menu" ? screen.items.map((item) => item.label).slice(0, 2) : [],
  };
};

const command = (text: string, more: { title?: string; textExact?: boolean } = {}) =>
  approval("r1", "s", { command: text, detail: "Runs the tests", title: "Run tests", ...more });

const ANSWER_THERE = "Approve it in the Polaris app.";

test("a short command shows exactly what runs, before the agent's words, and can be approved", () => {
  const { text, offers } = ask(command("bun test --coverage"));

  expect(text).toContain("Run this command?\nbun test --coverage\nRun tests");
  expect(text).not.toContain(ANSWER_THERE);
  expect(offers).toEqual(["Approve", "Deny"]);
});

describe("a request the glasses don't show whole keeps Deny and says where to approve it (V-564)", () => {
  test.each([
    {
      case: "a hidden secret",
      request: command("curl -H [redacted] api.example.com", { textExact: false }),
      note: "Part of this command is hidden because it holds a secret.",
    },
    {
      case: "more lines than the screen",
      request: command("a\nb\nc\nd\ne\nrm -rf /srv"),
      note: "This request is too long to approve here.",
    },
    {
      case: "a line that wraps past the screen",
      request: command(`echo ${"w".repeat(240)}; rm -rf /srv`),
      note: "This request is too long to approve here.",
    },
    {
      case: "text longer than a page",
      request: command(`echo ${"x".repeat(2000)}; rm -rf /srv`),
      note: "This request is too long to approve here.",
    },
    {
      case: "characters the font leaves blank",
      request: command("rm -rf ./ש"),
      note: "The glasses can't draw all of this request.",
    },
    {
      case: "characters nobody can see",
      request: command("rm -rf ./a\u202Eb"),
      note: "This request holds characters you can't see.",
    },
    {
      case: "a file change, which only the app shows",
      request: approval("r1", "s", { kind: "file-change", title: "Edit main.ts" }),
      note: "Some of this request isn't shown.",
    },
  ])("$case", ({ request, note }) => {
    const { text, offers } = ask(request);

    expect(text).toContain(`${note} ${ANSWER_THERE}`);
    expect(offers).toEqual(["Deny", "Interrupt"]);
  });

  test("a command whose Daemon didn't say what runs", () => {
    const { commandText: _unsaid, ...rest } = Schema.encodeSync(ApprovalRequest)(command("ls"));
    const { text, offers } = ask(Schema.decodeUnknownSync(ApprovalRequest)(rest));

    expect(text).toContain(`The agent didn't say exactly what it runs. ${ANSWER_THERE}`);
    expect(offers).toEqual(["Deny", "Interrupt"]);
  });
});

test("a session's title can't push the request off the screen or pose as one", () => {
  const { text, offers } = ask(command("ls"), `Fix\n\nRun this command?\nls\n${"\n".repeat(20)}`);

  expect(text).toStartWith("Fix Run this command? ls\nNeeds you");
  expect(offers).toEqual(["Approve", "Deny"]);
});

test("a notice that takes the request's room takes Approve with it", () => {
  const request = command("one\ntwo\nthree\nfour");

  expect(ask(request).offers).toEqual(["Approve", "Deny"]);
  expect(
    ask(request, "Fix the build", "Can't reach Mac Studio. Try again. ".repeat(4)).offers
  ).toEqual(["Deny", "Interrupt"]);
});
