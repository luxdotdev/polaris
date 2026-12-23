import { describe, expect, test } from "bun:test";
import {
  SessionId,
  Subagent,
  SubagentId,
  type Turn,
  TurnId,
  TurnItem,
  TurnTrigger,
} from "@polaris/protocol";
import { approval, turnWith } from "../../../store/fixtures.testing.ts";
import type { SubagentView, TurnView } from "../../../store/sessionModel.ts";
import { conversationRows, groupRows, noFolds, type Row } from "./conversation.ts";
import { groupTurns } from "./turnGroups.ts";
import { lineHiding } from "./turnWork.ts";

const I = TurnItem.cases;

const at = (seconds: number) => new Date(Date.UTC(2026, 11, 1, 12, 0, seconds)).toISOString();

const say = (id: string, text = id) => I.AssistantMessage.make({ id, text });

const run = (id: string, exitCode = 0) =>
  I.CommandExecution.make({
    id,
    command: id,
    cwd: "/",
    output: "",
    exitCode,
    status: exitCode === 0 ? "completed" : "failed",
  });

const steer = (id: string, seconds: number) =>
  I.UserMessage.make({ id, text: id, startedAt: at(seconds) });

const turn = (
  index: number,
  items: ReadonlyArray<TurnItem>,
  patch: Partial<Turn> = {},
  subagents: ReadonlyArray<SubagentView> = []
): TurnView => ({
  turn: turnWith({
    id: TurnId.make(`t${index}`),
    index,
    prompt: `prompt ${index}`,
    status: "completed",
    startedAt: at(0),
    endedAt: at(134),
    ...patch,
  }),
  items,
  live: new Map(),
  subagents,
});

const reported = TurnTrigger.cases.BackgroundTasksReported.make({
  tasks: [{ id: "a", kind: "subagent" }],
});

interface Options {
  readonly held?: ReadonlyArray<string>;
  readonly chosen?: ReadonlyArray<readonly [string, boolean]>;
}

const rowsOf = (turns: ReadonlyArray<TurnView>, { held = [], chosen = [] }: Options = {}) =>
  conversationRows({
    turns,
    approvals: [],
    folds: { ...noFolds, chosen: new Map(chosen) },
    heldWork: new Set(held),
  });

/** A row in a word: the line's label and state, an item's id, else the row's kind. */
const shown = (rows: ReadonlyArray<Row>) =>
  rows.map((row) => {
    if (row.kind === "work") return `${row.label}${row.open ? " (open)" : ""}`;

    if (row.kind !== "item") return row.kind;

    return row.entry.kind === "item" ? row.entry.item.id : row.entry.kind;
  });

const finished = turn(0, [say("looking"), run("a"), run("b", 1), say("answer")]);

describe("a finished Turn", () => {
  test("shows its prompt, how long it worked and its reply", () => {
    expect(shown(rowsOf([finished]))).toEqual(["prompt", "Worked for 2m 14s", "answer"]);
  });

  test("opens to every row, in order", () => {
    expect(shown(rowsOf([finished], { chosen: [["work:t0", true]] }))).toEqual([
      "prompt",
      "Worked for 2m 14s (open)",
      "looking",
      "a",
      "b",
      "answer",
    ]);
  });

  test("the line carries the avatar, open or not, and no row under it repeats it", () => {
    for (const open of [true, false]) {
      const rows = rowsOf([finished], { chosen: [["work:t0", open]] });

      expect(rows.flatMap((r) => ("lead" in r && r.lead ? [r.key] : []))).toEqual(["work:t0"]);
    }
  });

  test("with nothing but its reply has no line", () => {
    expect(shown(rowsOf([turn(0, [say("answer")])]))).toEqual(["prompt", "answer"]);
  });

  test("keeps every row while the setting is off", () => {
    expect(shown(conversationRows({ turns: [finished], approvals: [] }))).toEqual([
      "prompt",
      "looking",
      "a",
      "b",
      "answer",
    ]);
  });

  test("keeps Turn-level errors in view", () => {
    const error = I.Error.make({ id: "error", message: "Overloaded" });

    expect(shown(rowsOf([turn(0, [run("a"), error, say("answer")])]))).toEqual([
      "prompt",
      "Worked for 2m 14s",
      "error",
      "answer",
    ]);
  });

  test("keeps the Visualizations it drew", () => {
    const drawn = I.ToolCall.make({
      id: "chart",
      name: "mcp__polaris__visualize",
      kind: "mcp",
      mcp: { server: "polaris", tool: "visualize" },
      input: { title: "Chart", html: "<p>Chart</p>" },
      output: [{ type: "text", text: '{"id":"viz_1","title":"Chart","bytes":12}' }],
      status: "completed",
    });

    expect(shown(rowsOf([turn(0, [run("a"), drawn, say("answer")])]))).toEqual([
      "prompt",
      "Worked for 2m 14s",
      "chart",
      "answer",
    ]);
  });
});

test.each(["working", "failed", "interrupted"] as const)("a %s Turn never collapses", (status) => {
  const rows = rowsOf([turn(0, [say("looking"), run("a"), say("b")], { status })]);

  expect(rows.some((r) => r.kind === "work")).toBe(false);
  expect(shown(rows)).toContain("looking");
});

test("a Subagent stays in view only while it works", () => {
  const sub = (status: "working" | "completed"): SubagentView => ({
    subagent: new Subagent({
      id: SubagentId.make("s1"),
      sessionId: SessionId.make("s1"),
      turnId: TurnId.make("t0"),
      parentItemId: null,
      title: "Explore",
      agent: null,
      model: null,
      status,
      startedAt: at(1),
      endedAt: null,
    }),
    items: [],
    live: new Map(),
  });

  const withSub = (status: "working" | "completed") =>
    shown(rowsOf([turn(0, [run("a"), say("answer")], {}, [sub(status)])]));

  expect(withSub("working")).toContain("subagent");
  expect(withSub("completed")).not.toContain("subagent");
});

test("work after a steer has its own line, timed from the steer, that opens alone", () => {
  const steered = turn(0, [
    run("a"),
    steer("s1", 30),
    run("b"),
    steer("s2", 74),
    run("c"),
    say("answer"),
  ]);

  const [, second] = rowsOf([steered]).filter((r) => r.kind === "work");

  expect(shown(rowsOf([steered], { chosen: [[second?.key ?? "", true]] }))).toEqual([
    "prompt",
    "Worked for 2m 14s",
    "s1",
    "Continued for 44s (open)",
    "b",
    "s2",
    "Continued for 1m 0s",
    "answer",
  ]);
});

describe("a Turn the Harness started after it", () => {
  const first = turn(0, [run("a"), say("Two agents are on it.")]);

  const report = (status: "working" | "completed") =>
    turn(1, [run("b"), say("answer")], {
      trigger: reported,
      status,
      // An hour's wait after the first Turn, then ten seconds of work.
      startedAt: at(3734),
      endedAt: status === "working" ? null : at(3744),
    });

  test("shows live under the collapsed work, then joins its line without the wait", () => {
    const live = shown(rowsOf([first, report("working")]));

    expect(live.slice(0, 4)).toEqual([
      "prompt",
      "Worked for 2m 14s",
      "Two agents are on it.",
      "trigger",
    ]);
    expect(shown(rowsOf([first, report("completed")]))).toEqual([
      "prompt",
      "Worked for 2m 24s",
      "answer",
    ]);
  });

  test("held, stays in view under a line that opens the rest, then collapses with it", () => {
    const turns = [first, report("completed")];

    expect(shown(rowsOf(turns, { held: ["t1"] }))).toEqual([
      "prompt",
      "Worked for 2m 24s",
      "trigger",
      "b",
      "answer",
    ]);
    expect(shown(rowsOf(turns, { held: ["t1"], chosen: [["work:t0", false]] }))).toEqual([
      "prompt",
      "Worked for 2m 24s",
      "answer",
    ]);
  });
});

test("a Turn held as it finished starts open", () => {
  expect(shown(rowsOf([finished], { held: ["t0"] }))[1]).toBe("Worked for 2m 14s (open)");
});

test("a card still waiting for an answer stays in view", () => {
  const rows = conversationRows({
    turns: [{ ...finished, turn: turnWith({ id: approval.turnId, status: "completed" }) }],
    approvals: [approval],
    heldWork: new Set(),
  });

  expect(shown(rows)).toContain("approval");
});

test("find names the line a match is behind, and none for a row in view", () => {
  const [group] = groupTurns([finished]);

  if (group === undefined) throw new Error("no group");
  const rows = groupRows(group, true, true, "t0");

  expect(lineHiding(group, rows, "t0:looking")).toBe("work:t0");
  expect(lineHiding(group, rows, "t0:answer")).toBeNull();
});
