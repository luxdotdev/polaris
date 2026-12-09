import { type RunSummary, summaryText } from "./gitClauses.ts";
import { describe, expect, test } from "bun:test";
import { SessionId, Subagent, SubagentId, TurnId, TurnItem } from "@polaris/protocol";
import { turnWith } from "../../../store/fixtures.testing.ts";
import type { SubagentView, TurnView } from "../../../store/sessionModel.ts";
import { completedItemView, type ItemView, type PlanStep } from "./items.ts";
import { callLine, feedWell, type LiveWellView, stepKicker, withLiveWell } from "./liveWell.ts";
import { type Entry, groupItems } from "./runs.ts";
import { partRows } from "./turnRows.ts";
import { subagentCard } from "./subagents.ts";

const command = (id: string, live = false): ItemView => ({
  kind: "command",
  id,
  live,
  command: `bun test ${id}`,
  output: live ? "1\n2\n3\n4\n" : "",
  exitCode: live ? null : 0,
  status: live ? "running" : "completed",
});

const failed = (id: string): ItemView => ({
  kind: "command",
  id,
  live: false,
  command: "bun test",
  output: "",
  exitCode: 1,
  status: "failed",
});

const message = (id: string, live = false): ItemView => ({
  kind: "message",
  id,
  live,
  text: "Now writing.",
});

const thinking = (id: string, live: boolean): ItemView => ({
  kind: "reasoning",
  id,
  live,
  text: "",
  startedAt: null,
  endedAt: null,
});

const step = (text: string, status: PlanStep["status"]): PlanStep => ({
  text,
  status,
  detail: null,
});

const plan = (id: string, steps: ReadonlyArray<PlanStep>): ItemView => ({
  kind: "plan",
  id,
  live: false,
  steps,
  explanation: null,
});

const fail = (): never => {
  throw new Error("no plan");
};

const read = (id: string): ItemView =>
  completedItemView(
    TurnItem.cases.ToolCall.make({
      id,
      name: "Read",
      kind: "read",
      input: { file_path: `${id}.md` },
      output: null,
      status: "completed",
    })
  );

const rowsOf = (entries: ReadonlyArray<Entry>) =>
  entries.map((entry) => {
    switch (entry.kind) {
      case "item":
        return entry.item.id;
      case "run":
        return `run:${summaryText(entry.summary)}`;
      case "well":
        return `well:${entry.well.summary === null ? "-" : summaryText(entry.well.summary)}:${entry.well.finished.length}+${entry.well.current.map((i) => i.id).join(",")}`;
      default:
        return entry.kind;
    }
  });

const commands = (n: number) => Array.from({ length: n }, (_, i) => command(`c${i}`));

const live = (items: ReadonlyArray<ItemView>, working = true) =>
  rowsOf(withLiveWell(groupItems(items), working));

/** The well a working stretch makes. */
const wellOf = (items: ReadonlyArray<ItemView>): LiveWellView => {
  const entry = withLiveWell(groupItems(items), true).findLast((e) => e.kind === "well");

  if (entry?.kind !== "well") throw new Error("no well");

  return entry.well;
};

const textOf = (summary: RunSummary | null) => (summary === null ? null : summaryText(summary));

describe("the live Turn well", () => {
  // ENG-1139: "Ran 51 commands ✓" showed while the Turn was still running.
  test("a working Turn's calls since it last spoke gather into one well, the running one raised", () => {
    expect(live([message("m0"), ...commands(51), command("now", true)])).toEqual([
      "m0",
      "well:Ran 51 commands:51+now",
    ]);
  });

  test("at the Turn's end the same calls fold to the Tool Run line", () => {
    expect(live([message("m0"), ...commands(51)], false)).toEqual(["m0", "run:Ran 51 commands"]);
  });

  test("calls before the agent spoke stay a Tool Run; only those after it are live", () => {
    expect(live([...commands(2), message("m0"), command("c9"), command("now", true)])).toEqual([
      "run:Ran 2 commands",
      "m0",
      "well:Ran 1 command:1+now",
    ]);
  });

  test("a failed call stays in the well, and the thinking under way follows it", () => {
    expect(live([...commands(2), failed("f"), thinking("r", true)])).toEqual([
      "well:Ran 2 commands, 1 call failed:3+",
      "r",
    ]);
  });

  test("while the agent speaks there is no well", () => {
    expect(live([...commands(2), message("m1", true)])).toEqual(["run:Ran 2 commands", "m1"]);
  });

  test("a plan in the stretch moves into the well, which counts its step", () => {
    const steps = [
      step("Move the ticket", "completed"),
      step("Read the notes", "completed"),
      step("Write index.html", "in-progress"),
      step("Publish", "pending"),
    ];

    const items = [message("m0"), plan("p", steps), command("c1"), command("now", true)];

    expect(live(items)).toEqual(["m0", "well:Ran 1 command:1+now"]);
    expect(stepKicker(wellOf(items).plan ?? fail())).toBe("STEP 3 · OF 4");
  });

  test("a plan rewritten mid-Turn moves the kicker on, and each done step counts its own calls", () => {
    const items = [
      message("m0"),
      plan("p1", [step("Read the notes", "in-progress"), step("Write", "pending")]),
      read("r1"),
      read("r2"),
      plan("p2", [step("Read the notes", "completed"), step("Write", "in-progress")]),
      command("c1"),
      command("now", true),
    ];

    const shown = wellOf(items).plan ?? fail();

    expect(live(items)).toEqual(["m0", "well:Read 2 files, ran 1 command:3+now"]);
    expect(stepKicker(shown)).toBe("STEP 2 · OF 2");
    expect(shown.meta).toEqual(["2 files", null]);
  });

  test("with only failed calls the summary still names them", () => {
    expect(textOf(wellOf([failed("f1"), failed("f2"), failed("f3"), failed("f4")]).summary)).toBe(
      "4 calls failed"
    );
  });

  test.each([
    [[step("a", "completed"), step("b", "pending")], "STEP 2 · OF 2"],
    [[step("a", "completed"), step("b", "completed")], "STEP 2 · OF 2"],
    [[step("a", "pending"), step("b", "pending")], "STEP 1 · OF 2"],
  ])("with no step in progress the kicker names the next one", (steps, kicker) => {
    expect(stepKicker(wellOf([plan("p", steps), command("c1")]).plan ?? fail())).toBe(kicker);
  });

  test("a call reads as its verb and subject", () => {
    expect(
      callLine({
        kind: "files",
        id: "e",
        live: true,
        changes: [{ path: "src/index.html", kind: "modify" }],
        status: "running",
        writing: true,
      })
    ).toEqual({ verb: "Writing", subject: "index.html", mono: true });
    expect(callLine(command("x"))).toEqual({ verb: null, subject: "$ bun test x", mono: true });
  });
});

const I = TurnItem.cases;

const subagentView = (status: "working" | "completed"): SubagentView => ({
  subagent: new Subagent({
    id: SubagentId.make("sa"),
    sessionId: SessionId.make("s1"),
    turnId: TurnId.make("t1"),
    parentItemId: "toolu_agent",
    title: "Run the tests",
    agent: "Explore",
    model: null,
    status,
    startedAt: "2026-10-01T00:00:00.000Z",
    endedAt: status === "working" ? null : "2026-10-01T00:00:12.000Z",
    report: null,
  }),
  items: ["a", "b"].map((id) =>
    I.CommandExecution.make({
      id,
      command: `ls ${id}`,
      cwd: "/r",
      output: "",
      exitCode: 0,
      status: "completed",
    })
  ),
  live: new Map(),
});

describe("a Subagent's live well", () => {
  test("a working Subagent's transcript and feed show the well; a finished one its Tool Run", () => {
    expect(rowsOf(subagentCard(subagentView("working"), undefined).entries)).toEqual([
      "well:Ran 2 commands:2+",
    ]);
    expect(textOf(feedWell(subagentView("working"))?.summary ?? null)).toBe("Ran 2 commands");
    expect(rowsOf(subagentCard(subagentView("completed"), undefined).entries)).toEqual([
      "run:Ran 2 commands",
    ]);
    expect(feedWell(subagentView("completed"))).toBeNull();
  });
});

describe("the well while a Turn streams", () => {
  const ran = (id: string) =>
    I.CommandExecution.make({
      id,
      command: `ls ${id}`,
      cwd: "/r",
      output: "",
      exitCode: 0,
      status: "completed",
    });

  const running = I.CommandExecution.make({
    id: "now",
    command: "bun test",
    cwd: "/r",
    output: "",
    exitCode: null,
    status: "running",
  });

  const steps = I.Plan.make({
    id: "p",
    steps: [
      { text: "List", status: "completed", detail: null },
      { text: "Test", status: "in-progress", detail: null },
    ],
    explanation: null,
  });

  const items = [steps, ...Array.from({ length: 200 }, (_, n) => ran(`c${n}`))];

  const view = (status: "working" | "interrupted", output: string): TurnView => ({
    turn: turnWith({ id: TurnId.make("t1"), status }),
    items,
    live: new Map([["now", { item: running, text: "", output }]]),
    subagents: [],
  });

  const part = { turnId: TurnId.make("t1"), number: 1, opens: true, latest: true, isLast: true };

  const wellIn = (turn: TurnView) => {
    const row = partRows(turn, part).findLast((r) => r.kind === "item" && r.entry.kind === "well");

    if (row?.kind !== "item" || row.entry.kind !== "well") throw new Error("no well");

    return row.entry.well;
  };

  test("a delta of output keeps the finished part the same objects; only the running call changes", () => {
    const before = wellIn(view("working", "1\n"));
    const after = wellIn(view("working", "1\n2\n"));

    expect(after.finished).toBe(before.finished);
    expect(after.summary).toBe(before.summary);
    expect(after.plan).toBe(before.plan);
    expect(after.current).not.toBe(before.current);
  });

  test("Stop ends the Turn and the well folds to the Tool Run line", () => {
    const kinds = partRows(view("interrupted", "1\n"), part).flatMap((r) =>
      r.kind === "item" ? [r.entry.kind] : []
    );

    expect(kinds).toContain("run");
    expect(kinds).not.toContain("well");
  });
});
