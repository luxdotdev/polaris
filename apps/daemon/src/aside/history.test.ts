import { describe, expect, test } from "bun:test";
import { TurnId, TurnItem } from "@polaris/protocol";
import { turn } from "../suggestedReply/testing.ts";
import { asideHistory, asideMark } from "./history.ts";

const said = (id: string, text: string) => TurnItem.cases.AssistantMessage.make({ id, text });

const tool = (id: string, name: string, input: Record<string, string | number>, output: string) =>
  TurnItem.cases.ToolCall.make({ id, name, input, output, status: "completed" });

const ran = (id: string, command: string, output: string, exitCode: number) =>
  TurnItem.cases.CommandExecution.make({
    id,
    command,
    cwd: "/repo",
    output,
    exitCode,
    status: exitCode === 0 ? "completed" : "failed",
  });

const done = [turn(0, "completed", "Fix the login bug"), turn(1, "completed", "Now add a test")];

const working = turn(2, "working", "Ship it");

const items = new Map<TurnId, ReadonlyArray<TurnItem>>([
  [done[0]!.id, [said("a", "Thinking about it"), said("b", "Fixed the token refresh.")]],
  [done[1]!.id, [said("c", "Added login.test.ts.")]],
  [
    working.id,
    [
      said("d", "Running the suite first."),
      tool("e", "Read", { file_path: "src/login.ts", limit: 40 }, "line one\nline two"),
      ran("f", "bun test", "\n1 fail\nexpected 200, got 401", 1),
    ],
  ],
]);

describe("asideHistory", () => {
  test("the Turn in flight comes first, with its text and a line per Tool Call", () => {
    const text = asideHistory({ turns: [...done, working], items });

    expect(text).toStartWith(
      [
        "<session-history>",
        "",
        "Turn 3 (in progress)",
        "User: Ship it",
        "Assistant: Running the suite first.",
        "- Tool Read: src/login.ts → line one",
        "- Ran `bun test` (exit 1) → failed: 1 fail",
      ].join("\n")
    );
    expect(text.indexOf("Turn 2\n")).toBeGreaterThan(text.indexOf("Turn 3 (in progress)"));
    expect(text.indexOf("Turn 1\n")).toBeGreaterThan(text.indexOf("Turn 2\n"));
    expect(text).toContain("Turn 1\nUser: Fix the login bug\nAssistant: Fixed the token refresh.");
    expect(text).not.toContain("Thinking about it");
  });

  test("over budget, the oldest Turns drop out first and the in-flight one stays", () => {
    const long = "x".repeat(1_500);
    const turns = Array.from({ length: 20 }, (_, i) => turn(i, "completed", `ask ${i} ${long}`));
    const inFlight = turn(20, "working", "and now?");
    const many = new Map([[inFlight.id, [said("w", "working on it")]]]);
    const text = asideHistory({ turns: [...turns, inFlight], items: many, budget: 10_000 });

    expect(text).toContain("Turn 21 (in progress)\nUser: and now?\nAssistant: working on it");
    expect(text).toContain("Turn 20\n");
    expect(text).not.toContain("Turn 1\n");
    expect(text).toMatch(/\(\d+ earlier Turns omitted\)/);
    expect(text.length).toBeLessThan(10_000 + 2_000);
  });

  test("a mark sets apart only what happened after the previous question", () => {
    const before = new Map([...items, [working.id, items.get(working.id)!.slice(0, 1)]]);
    const since = asideMark([...done, working], before);
    const text = asideHistory({ turns: [...done, working], items, since });

    const [fresh, earlier] = text.split("<before-last-question>");

    expect(fresh).toContain("Turn 3 (in progress), continued\n- Tool Read: src/login.ts");
    expect(fresh).toContain("- Ran `bun test`");
    expect(fresh).not.toContain("Running the suite first.");
    expect(fresh).not.toContain("Turn 2");
    expect(earlier).toContain(
      "Turn 3 (in progress)\nUser: Ship it\nAssistant: Running the suite first."
    );
    expect(earlier).not.toContain("bun test");
    expect(earlier).toContain("Turn 2\n");
  });

  test("a mark with nothing after it says so", () => {
    const since = asideMark([...done, working], items);
    const text = asideHistory({ turns: [...done, working], items, since });

    expect(text).toStartWith("<since-last-question>\n\n(nothing new)\n\n</since-last-question>");
  });

  test("a Turn started after the mark is new in full", () => {
    const since = asideMark(done, items);
    const text = asideHistory({ turns: [...done, working], items, since });
    const [fresh] = text.split("<before-last-question>");

    expect(fresh).toContain(
      "Turn 3 (in progress)\nUser: Ship it\nAssistant: Running the suite first."
    );
    expect(fresh).not.toContain("Turn 2");
  });
});
